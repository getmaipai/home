// The store host's own thin HTTP surface (session-d-packages-and-
// store.md step 6): install/rollback/uninstall/channel over
// lib/store.ts, the two-call permission-prompt flow's UI-facing half
// (E's store page consumes `requiresConfirmation` to render the
// diff and re-POST with `confirmed: true`). Owner/admin only
// throughout, the same gate routes/repairs.ts uses: installing or
// removing a package is a household-operational action, not any one
// person's own data.
//
// `source`/`trust` are request fields, not a baked-in default, because
// there is no real pinned production catalog URL or maintainer root key
// yet (lib/storeIndex.ts's own TrustConfig doc comment, catalog's
// index-builder.ts buildRoot() carries the identical note) - an admin
// points the hub at an index (a local directory during development, or
// a URL once one is published) and says which root key(s) to trust.
// Once a real pinned default exists (a settings key, most likely), a
// route can fall back to it when the request omits these; nothing here
// forecloses that.
import { createRoute, z } from "@hono/zod-openapi";
import { apiRouter, emptyJsonBodyAsObject, errorResponses, idParamSchema, refuseWith } from "@/lib/openapi";
import { requireAuth, requireRole } from "@/middleware/auth";
import { install, rollback, uninstall, setChannel, fetchVerifiedIndex, type StoreResult } from "@/lib/store";
import { voicePackRows } from "@/lib/voicePack";
import { getActiveInstall } from "@/lib/packageResolve";
import { isOwnerOrAdminRole } from "@/wire";

export const storeRoutes = apiRouter();
export const UNINSTALL_CONFIRMATION = "The following will be uninstalled and users will lose access. Your pictures stay in Library.";

const IdParamSchema = idParamSchema("id", "weather");

const IndexSourceSchema = z.union([
  z.object({ kind: z.literal("dir"), dir: z.string() }).openapi({ description: "A local directory holding root.json/targets.json/timestamp.json plus tarballs - dev and testing." }),
  z.object({ kind: z.literal("url"), baseUrl: z.string() }).openapi({ description: "The base URL a published index's files sit under." }),
]);

const TrustConfigSchema = z.object({
  rootPublicKeysPem: z.array(z.string()).min(1),
  rootThreshold: z.number().int().positive().optional(),
});

const InstalledPackageSchema = z.object({
  id: z.string(),
  version: z.string(),
  previousVersion: z.string().nullable(),
  channel: z.enum(["stable", "beta"]),
  sourceCommit: z.string(),
  permissions: z.array(z.string()),
  installedAt: z.string(),
});

const listRoute = createRoute({
  method: "get",
  path: "/installs/{id}",
  tags: ["Store"],
  summary: "The active store install for a package, if any",
  middleware: [requireRole("owner", "admin")] as const,
  request: { params: IdParamSchema },
  responses: {
    200: { content: { "application/json": { schema: InstalledPackageSchema.nullable() } }, description: "null if the package has no active store install (bundled-only, or never installed)." },
    ...errorResponses({ 403: "Not owner/admin" }),
  },
});
storeRoutes.openapi(listRoute, (c) => {
  const id = c.req.valid("param").id;
  const active = getActiveInstall(id);
  return c.json(active ? { id, ...active } : null, 200);
});

const InstallBodySchema = z.object({
  targetPath: z.string().openapi({ example: "plugins/utilities/weather/0.1.0" }),
  source: IndexSourceSchema,
  trust: TrustConfigSchema,
  confirmed: z.boolean().optional().openapi({ description: "Required to proceed when the update adds permissions beyond what's already installed." }),
});

const InstallOutcomeSchema = z.object({
  version: z.string(),
  previousVersion: z.string().nullable(),
  smokeOk: z.boolean(),
  smokeMessage: z.string(),
});

const installRoute = createRoute({
  method: "post",
  path: "/installs/{id}",
  tags: ["Store"],
  summary: "Install or update a package from a signed index",
  description: "Verifies the index and the package's own tarball hash, unpacks it, and runs its smoke test. An update that adds permissions beyond what's already installed is refused with requiresConfirmation until re-sent with confirmed: true.",
  middleware: [emptyJsonBodyAsObject, requireRole("owner", "admin")] as const,
  request: { params: IdParamSchema, body: { required: true, content: { "application/json": { schema: InstallBodySchema } } } },
  responses: {
    200: { content: { "application/json": { schema: InstallOutcomeSchema } }, description: "Installed (or updated); smokeOk says whether it's actually enabled." },
    409: {
      content: { "application/json": { schema: z.object({ error: z.string(), requiresConfirmation: z.object({ newPermissions: z.array(z.string()) }) }) } },
      description: "This update adds permissions - re-send with confirmed: true to proceed.",
    },
    ...errorResponses({ 400: "Verification failed (bad hash, unknown signer, expired or rolled-back index, manifest identity mismatch)", 403: "Not owner/admin" }),
  },
});
storeRoutes.openapi(installRoute, async (c) => {
  const id = c.req.valid("param").id;
  const body = c.req.valid("json");
  const result = await install({ id, ...body });
  if (!result.ok) {
    if (result.requiresConfirmation) return c.json({ error: result.error, requiresConfirmation: result.requiresConfirmation }, 409);
    return c.json({ error: result.error }, 400);
  }
  return c.json(result.value, 200);
});

const rollbackRoute = createRoute({
  method: "post",
  path: "/installs/{id}/rollback",
  tags: ["Store"],
  summary: "Roll a store-installed package back to its previous version",
  description: "Single-step: rolls back to the immediately previous version, never a full history stack. Never re-downloads - the previous version's files are already on disk.",
  middleware: [requireRole("owner", "admin")] as const,
  request: { params: IdParamSchema },
  responses: {
    200: { content: { "application/json": { schema: z.object({ version: z.string() }) } }, description: "Rolled back." },
    ...errorResponses({ 400: "No previous version recorded, or the previous version's files are gone", 404: "No such active install", 403: "Not owner/admin" }),
  },
});
storeRoutes.openapi(rollbackRoute, async (c) => {
  const result = await rollback(c.req.valid("param").id);
  if (!result.ok) return refuseWith(c, result);
  return c.json(result.value, 200);
});

const uninstallRoute = createRoute({
  method: "post",
  path: "/installs/{id}/uninstall",
  tags: ["Store"],
  summary: "Remove a package's store install",
  description: "Falls back to the bundled copy if one exists. Removes only the store's own version files, never a Tier 1 package's separate persistent state.",
  middleware: [requireAuth] as const,
  request: { params: IdParamSchema },
  responses: {
    200: { content: { "application/json": { schema: z.object({ ok: z.literal(true), confirmation: z.string() } ) } }, description: "Confirmation text for the uninstall step." },
    ...errorResponses({ 404: "No active store install to remove", 403: "Only a household owner or admin can uninstall packages. Ask one of them to do it." }),
  },
});

const uninstallPreviewRoute = createRoute({
  method: "get",
  path: "/installs/{id}/uninstall-preview",
  tags: ["Store"],
  summary: "Preview what stays when a store package is uninstalled",
  middleware: [requireRole("owner", "admin")] as const,
  request: { params: IdParamSchema },
  responses: {
    200: { content: { "application/json": { schema: z.object({ confirmation: z.string() }) } }, description: "Text to show before the person confirms uninstall." },
    ...errorResponses({ 404: "No active store install to remove", 403: "Not owner/admin" }),
  },
});
storeRoutes.openapi(uninstallPreviewRoute, (c) => {
  if (!getActiveInstall(c.req.valid("param").id)) return c.json({ error: "No active store install to remove." }, 404);
  return c.json({ confirmation: UNINSTALL_CONFIRMATION }, 200);
});
storeRoutes.openapi(uninstallRoute, async (c) => {
  const role = c.get("person").role;
  if (!isOwnerOrAdminRole(role)) return c.json({ error: "Only a household owner or admin can uninstall packages. Ask one of them to do it." }, 403);
  const result = await uninstall(c.req.valid("param").id);
  // lib/store.ts's uninstall() only ever fails with 404 ("no active
  // install") - the cast narrows fail()'s general 400|404 (rollback's
  // own wider case) to what this route actually declares.
  if (!result.ok) return c.json({ error: result.error }, 404);
  return c.json({ ok: true as const, confirmation: UNINSTALL_CONFIRMATION }, 200);
});

const ChannelBodySchema = z.object({ channel: z.enum(["stable", "beta"]) });

const channelRoute = createRoute({
  method: "post",
  path: "/installs/{id}/channel",
  tags: ["Store"],
  summary: "Set a store-installed package's update channel",
  middleware: [emptyJsonBodyAsObject, requireRole("owner", "admin")] as const,
  request: { params: IdParamSchema, body: { required: true, content: { "application/json": { schema: ChannelBodySchema } } } },
  responses: {
    200: { content: { "application/json": { schema: z.object({ ok: z.literal(true) } ) } }, description: "Set." },
    ...errorResponses({ 404: "No active store install to set a channel on", 403: "Not owner/admin" }),
  },
});
storeRoutes.openapi(channelRoute, (c) => {
  const { id } = c.req.valid("param");
  const { channel } = c.req.valid("json");
  const result = setChannel(id, channel);
  // lib/store.ts's setChannel() only ever fails with 404, same reason
  // as uninstallRoute above.
  if (!result.ok) return c.json({ error: result.error }, 404);
  return c.json({ ok: true as const }, 200);
});

// VOICES-05: the owner and admin Install list of voice packs. Same `source` and `trust` fields as install; lists only
// the `voices/` targets of the verified index, with whether each is installed here.
const voicePackListRoute = createRoute({
  method: "post",
  path: "/voice-packs",
  tags: ["Store"],
  summary: "The voice packs a signed catalog index offers",
  middleware: [emptyJsonBodyAsObject, requireRole("owner", "admin")] as const,
  request: { body: { required: true, content: { "application/json": { schema: z.object({ source: IndexSourceSchema, trust: TrustConfigSchema }) } } } },
  responses: {
    200: { content: { "application/json": { schema: z.object({ packs: z.array(z.object({ id: z.string(), version: z.string(), targetPath: z.string(), channel: z.enum(["stable", "beta"]), installed: z.boolean() })) }) } }, description: "Newest version of each voice pack." },
    ...errorResponses({ 400: "The index could not be verified", 403: "Not owner/admin" }),
  },
});
storeRoutes.openapi(voicePackListRoute, async (c) => {
  const body = c.req.valid("json");
  const result = await fetchVerifiedIndex(body.source, body.trust);
  if (!result.ok) return c.json({ error: result.error }, 400);
  return c.json({ packs: voicePackRows(result.value.targets.targets, (id) => getActiveInstall(id) !== null) }, 200);
});
