// Step 10: the updates projection (app only - see lib/updates.ts's own
// header for scope and why packages/models/sidecars aren't here).
import { createRoute, z } from "@hono/zod-openapi";
import { apiRouter, errorResponses, respond } from "@/lib/openapi";
import { requireAuth, requireRole, requireRoleOrGrant } from "@/middleware/auth";
import { requestSelfUpdate, selfUpdateState } from "@/lib/homeSelfUpdate";
import { enginePrevious, rememberEnginePrevious, forgetEnginePrevious } from "@/lib/enginePrevious";
import { appUpdateAvailable, installedTag, previousTag, releaseNoteFor, cachedUpdateProjection, cachedRobotUpdates, checkForUpdates, type RobotUpdates } from "@/lib/updates";
import { isStackConfigured } from "@/lib/stackEngine";
import { getStackUpdatesState, checkStackUpdates, applyStackEngineUpdate, rollbackStackEngine, sweepStackStorage } from "@/lib/stackUpdates";
import { runReadinessWithProof } from "@/lib/engineReadiness";
import { readStackSelfUpdate, checkStackSelfUpdate, stackReleaseNotes } from "@/lib/stackSelfUpdate";
import { getReferenceUpdates, type ReferenceUpdates } from "@/lib/referenceLibrary";

export const updatesRoutes = apiRouter();

const UpdateAssetSchema = z.object({ name: z.string(), url: z.string(), digest: z.string().nullable() });
const UpdateProjectionSchema = z.object({
  installed: z.string(),
  latest: z.string().nullable(),
  summary: z.string().nullable(),
  url: z.string().nullable(),
  assets: z.array(UpdateAssetSchema),
  channel: z.literal("stable"),
  progress: z.null(),
  needs: z.array(z.string()),
  blockedBy: z.string().nullable(),
  checkedAt: z.string().nullable(),
  error: z.string().nullable(),
});

// HOME-STACK-05: the Stack's own engine/model rows, read through when
// engines.stack.url is configured - null otherwise (the flag this
// whole item is gated on, org-wide "nothing changes when it's empty").
const StackEngineUpdateSchema = z.object({ name: z.string(), installed: z.string().nullable(), available: z.string().nullable(), availableKnown: z.boolean(), lastChecked: z.string().nullable(), notes: z.string().nullable(), previous: z.string().nullable().openapi({ description: "The build this engine ran before its last applied update (what Go back returns to); null when none is recorded." }) });
const StackModelUpdateSchema = z.object({ id: z.string(), installed: z.string(), available: z.string().nullable() });
const StackUpdatesSchema = z.object({
  checksEnabled: z.boolean(),
  engines: z.array(StackEngineUpdateSchema),
  models: z.object({ lastChecked: z.string().nullable(), entries: z.array(StackModelUpdateSchema) }),
});
const ReferenceUpdateSchema = z.object({ id: z.string(), name: z.string(), installed: z.string().nullable(), available: z.string().nullable(), lastChecked: z.string(), notes: z.string().nullable() });
const ReferenceUpdatesSchema = z.object({ lastChecked: z.string(), entries: z.array(ReferenceUpdateSchema).min(1) });
// Additive to the existing flat UpdateProjectionSchema shape (org
// CLAUDE.md > Compatibility: never repurpose a field a client relies
// on) - every pre-existing field stays exactly where it was; `stack` is
// new and null for every household without one, which is every
// household today.
// stackError is additive too: null whenever stack itself is non-null,
// or when there's simply no Stack configured; set only when a Stack IS
// configured but the read failed, so the page can say why the section
// is missing instead of looking like there was never a Stack at all.
// ROBOT-UPDATES-01: robots/robotsError are additive too. `robots` is one
// entry per paired robot ([] when none is paired, and then the Bot's
// releases were never requested); robotsError is set only when the last
// Bot release check failed.
const RobotUpdateSchema = z.object({
  id: z.string(),
  name: z.string(),
  installed: z.string().nullable().openapi({ description: "The MaiPai version the robot reports (app_version); null when it never has." }),
  latest: z.string().nullable().openapi({ description: "The latest MaiPai Bot release tag; null before a good check." }),
  daemonVersion: z.string().nullable().openapi({ description: "The body's own software version, shown as detail only." }),
  updateAvailable: z.boolean().openapi({ description: "Never true while installed is null." }),
  blockedBy: z.string().nullable().openapi({ description: "Set while an update is available: Home cannot install robot updates yet." }),
  lastChecked: z.string().nullable(),
});
// STACK-SELFUPDATE-HOME-01: the Stack program's own version (not an engine or model), additive and null when there is no Stack or it predates the route.
const StackSelfUpdateSchema = z.object({
  managed: z.boolean(), managed_reason: z.string().nullable(), checks_enabled: z.boolean(),
  installed: z.string(), available: z.string().nullable(), available_since: z.string().nullable(), last_checked: z.string().nullable(), previous: z.string().nullable(),
  run: z.object({ state: z.string(), action: z.string().nullable(), from: z.string().nullable(), to: z.string().nullable(), started_at: z.string().nullable(), message: z.string().nullable() }),
  notes: z.string().nullable().openapi({ description: "The available release's notes from GitHub; null when there is no newer release or GitHub did not answer." }),
  notesUrl: z.string().nullable(),
});
// OPS-03: updating and rolling back Home itself; additive, and null for anyone who is not an owner or admin.
const SelfUpdateSchema = z.object({
  available: z.boolean().openapi({ description: "Whether this install can update itself from this page." }),
  reason: z.string().nullable().openapi({ description: "Why it cannot, in plain words." }),
  can_rollback: z.boolean(),
  pending: z.object({ action: z.enum(["update", "rollback"]), tag: z.string() }).nullable(),
  last: z.object({ action: z.enum(["update", "rollback"]), from: z.string().nullable(), to: z.string(), result: z.enum(["running", "ok", "failed_unchanged", "rolled_back", "rollback_failed", "refused", "busy", "interrupted"]), at: z.number() }).nullable(),
});
const UpdatesResponseSchema = UpdateProjectionSchema.extend({
  self_update: SelfUpdateSchema.nullable(),
  previous_version: z.string().nullable().openapi({ description: "The build that was live before the installed one; null when none is recorded." }),
  installed_version: z.string().optional().openapi({ description: "The installed build's label read from the install record; absent when it cannot be read." }),
  release_note: z.string().nullable().openapi({ description: "Plain-words note (markdown) for the newest known release, or for the installed one when the newest has none; null when no note was written." }),
  updateAvailable: z.boolean().openapi({ description: "True only when the latest release is really newer than the running build (a shipped sha-label build compares by commit)." }),
  stack: StackUpdatesSchema.nullable(),
  stackSelf: StackSelfUpdateSchema.nullable(),
  stackError: z.string().nullable(),
  reference: ReferenceUpdatesSchema.nullable(),
  referenceError: z.string().nullable(),
  robots: z.array(RobotUpdateSchema),
  robotsError: z.string().nullable(),
});

// Every signed-in person can see whether an update is available -
// informational, the same reach GET /api/health already has.
const getRoute = createRoute({
  method: "get",
  path: "/",
  tags: ["Updates"],
  summary: "The last known update check result (app, plus the Stack's when configured)",
  middleware: [requireAuth] as const,
  responses: {
    200: { content: { "application/json": { schema: UpdatesResponseSchema } }, description: "app is cached (does not itself call GitHub); stack is a live read, null when no Stack is configured." },
    ...errorResponses({ 401: "Not signed in" }),
  },
});
updatesRoutes.openapi(getRoute, async (c) => {
  const cached = cachedUpdateProjection();
  const { role } = c.get("person");
  const tag = installedTag();
  const app = {
    ...cached,
    self_update: role === "owner" || role === "admin" ? selfUpdateState() : null,
    updateAvailable: await appUpdateAvailable(cached),
    ...(tag ? { installed_version: tag } : {}),
    previous_version: previousTag(),
    release_note: releaseNoteFor(cached.latest) ?? releaseNoteFor(tag),
  };
  let reference: ReferenceUpdates | null = null;
  let referenceError: string | null = null;
  try {
    reference = await getReferenceUpdates();
  } catch (err) {
    referenceError = err instanceof Error ? err.message : String(err);
  }
  let robotUpdates: RobotUpdates = { robots: [], robotsError: null };
  try {
    robotUpdates = cachedRobotUpdates();
  } catch (err) {
    robotUpdates = { robots: [], robotsError: err instanceof Error ? err.message : String(err) };
  }
  const { robots, robotsError } = robotUpdates;
  if (!isStackConfigured()) return c.json({ ...app, stack: null, stackSelf: null, stackError: null, reference, referenceError, robots, robotsError }, 200);
  const rawSelf = await readStackSelfUpdate();
  const pending = rawSelf?.available && rawSelf.available !== rawSelf.installed ? await stackReleaseNotes(rawSelf.available) : null;
  const stackSelf = rawSelf ? { ...rawSelf, notes: pending?.notes ?? null, notesUrl: pending?.url ?? null } : null;
  const stack = await getStackUpdatesState();
  if (!stack.ok) return c.json({ ...app, stack: null, stackSelf, stackError: stack.error, reference, referenceError, robots, robotsError }, 200);
  return c.json({ ...app, stack: { checksEnabled: stack.value.checksEnabled, engines: stack.value.engines.map((engine) => ({ ...engine, previous: enginePrevious(engine.name, engine.installed) })), models: stack.value.models }, stackSelf, stackError: null, reference, referenceError, robots, robotsError }, 200);
});

// Owner/admin (or a backups.run grant, the closest existing action to
// "routine maintenance click") may force a fresh check rather than
// waiting for the daily job - a real network call, so narrower than the
// read above.
const checkRoute = createRoute({
  method: "post",
  path: "/check",
  tags: ["Updates"],
  summary: "Check GitHub for a new release right now",
  middleware: [requireRoleOrGrant(["owner", "admin"], "backups.run")] as const,
  responses: {
    200: { content: { "application/json": { schema: UpdateProjectionSchema } }, description: "The fresh result." },
    ...errorResponses({ 403: "Not owner/admin" }),
  },
});
updatesRoutes.openapi(checkRoute, async (c) => c.json(await checkForUpdates(), 200));

// OPS-03: owner or admin only, no grant: this replaces the whole app.
const appTagBody = { body: { content: { "application/json": { schema: z.object({ tag: z.string().openapi({ description: "The version the person confirmed." }) }) } } } };
const appActionResponses = {
  202: { content: { "application/json": { schema: z.object({ ok: z.literal(true), tag: z.string() }) } }, description: "Asked for. Home restarts within a minute or so." },
  ...errorResponses({ 401: "Not signed in", 403: "Not owner/admin", 409: "That version cannot be asked for now", 503: "This install cannot update itself" }),
};
for (const [action, path, summary] of [
  ["update", "/app/apply", "Update Home to the newest release"],
  ["rollback", "/app/rollback", "Put the previous version of Home back"],
] as const) {
  const route = createRoute({ method: "post", path, tags: ["Updates"], summary, middleware: [requireRole("owner", "admin")] as const, request: appTagBody, responses: appActionResponses });
  updatesRoutes.openapi(route, async (c) => {
    const { tag } = c.req.valid("json");
    const result = await requestSelfUpdate(action, tag);
    if (!result.ok) return respond(c, result);
    return c.json({ ok: true as const, tag }, 202);
  });
}

const nameParamSchema = z.object({ name: z.string().openapi({ param: { name: "name", in: "path" }, example: "llama-server" }) });

const stackCheckRoute = createRoute({
  method: "post",
  path: "/stack/check",
  tags: ["Updates"],
  summary: "Ask the Stack to read the Catalog index now",
  middleware: [requireRoleOrGrant(["owner", "admin"], "backups.run")] as const,
  responses: {
    200: { content: { "application/json": { schema: StackUpdatesSchema } }, description: "The state after the check." },
    ...errorResponses({ 403: "Not owner/admin", 503: "The Stack did not answer" }),
  },
});
updatesRoutes.openapi(stackCheckRoute, async (c) => {
  const result = await checkStackUpdates();
  if (!result.ok) return respond(c, result);
  await checkStackSelfUpdate();
  return c.json({ checksEnabled: result.value.checksEnabled, engines: result.value.engines.map((engine) => ({ ...engine, previous: enginePrevious(engine.name, engine.installed) })), models: result.value.models }, 200);
});

const stackApplyRoute = createRoute({
  method: "post",
  path: "/stack/engines/{name}/apply",
  tags: ["Updates"],
  summary: "Stage, drain, swap and check the Stack's available engine build",
  middleware: [requireRoleOrGrant(["owner", "admin"], "backups.run")] as const,
  request: { params: nameParamSchema },
  responses: {
    200: { content: { "application/json": { schema: z.object({ applied: z.boolean(), tag: z.string().nullable(), previous: z.string().nullable() }) } }, description: "What changed." },
    ...errorResponses({ 403: "Not owner/admin", 503: "The Stack did not answer, or the swap failed and was rolled back" }),
  },
});
updatesRoutes.openapi(stackApplyRoute, async (c) => {
  const name = c.req.valid("param").name;
  const result = await applyStackEngineUpdate(name);
  if (!result.ok) return respond(c, result);
  if (result.value.applied && result.value.previous) rememberEnginePrevious(name, result.value.previous);
  return c.json(result.value, 200);
});

const stackRollbackRoute = createRoute({
  method: "post",
  path: "/stack/engines/{name}/rollback",
  tags: ["Updates"],
  summary: "Go back to an installed engine build",
  middleware: [requireRoleOrGrant(["owner", "admin"], "backups.run")] as const,
  request: { params: nameParamSchema, body: { content: { "application/json": { schema: z.object({ tag: z.string() }) } } } },
  responses: {
    200: { content: { "application/json": { schema: z.object({ ok: z.literal(true), tag: z.string() }) } }, description: "Rolled back." },
    ...errorResponses({ 403: "Not owner/admin", 503: "The Stack did not answer, or the tag is not installed" }),
  },
});
updatesRoutes.openapi(stackRollbackRoute, async (c) => {
  const { name } = c.req.valid("param");
  const { tag } = c.req.valid("json");
  const result = await rollbackStackEngine(name, tag);
  if (!result.ok) return respond(c, result);
  forgetEnginePrevious(name);
  return c.json(result.value, 200);
});

const stackSweepRoute = createRoute({
  method: "post",
  path: "/stack/sweep",
  tags: ["Updates"],
  summary: "Prune the Stack's orphaned blobs past their grace period",
  middleware: [requireRoleOrGrant(["owner", "admin"], "backups.run")] as const,
  responses: {
    200: { content: { "application/json": { schema: z.object({ removed: z.array(z.string()) }) } }, description: "The digests removed." },
    ...errorResponses({ 403: "Not owner/admin", 503: "The Stack did not answer" }),
  },
});
updatesRoutes.openapi(stackSweepRoute, async (c) => {
  const result = await sweepStackStorage();
  if (!result.ok) return respond(c, result);
  return c.json(result.value, 200);
});

const stackReadinessCheckRoute = createRoute({
  method: "post",
  path: "/stack/readiness-check",
  tags: ["Updates"],
  summary: "Run the Stack's readiness check now",
  middleware: [requireRoleOrGrant(["owner", "admin"], "backups.run")] as const,
  responses: {
    200: { content: { "application/json": { schema: z.object({ at: z.string(), ok: z.boolean(), reason: z.string().nullable(), structured_output: z.enum(["ready", "not_structured", "unproven"]), structured_reason: z.string().nullable(), port_notes: z.array(z.string()) }) } }, description: "The run's headline result, whether the engine proved it can answer a JSON schema, and who holds any engine port this install recorded." },
    ...errorResponses({ 403: "Not owner/admin", 503: "The Stack did not answer" }),
  },
});
updatesRoutes.openapi(stackReadinessCheckRoute, async (c) => {
  const result = await runReadinessWithProof();
  if (!result.ok) return respond(c, result);
  return c.json({ at: result.run.at, ok: result.run.ok, reason: result.run.reason, structured_output: result.structured, structured_reason: result.structuredReason, port_notes: result.portNotes }, 200);
});
