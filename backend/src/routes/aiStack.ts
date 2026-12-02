// STACK-MODELS-HOME-01 (owner decision, 2026-11-21): `/api/ai/stack/*`, Home's forwarder for the shared "AI and models" page. The Stack holds every
// model choice; this stores nothing. Each route checks who is asking with Home's own rules (an owner or admin, on the adult lane, signed in),
// forwards the call to the matching `/stack/v1/*` route unchanged, passes the Stack's sentence and status back as they are, and writes one audit
// line for a change. What stays Home's: the per-person "who may use each level" (settings `engines.<role>.tier.<tier>`, no model in it that matters),
// the chat lease and the disk and backup links. The paths mirror the Stack's: `/api/ai/stack/choices...` is `/stack/v1/choices...`.
import { refreshFeatureLevels } from "@/lib/featureLevels";
import { createRoute, z } from "@hono/zod-openapi";
import type { Context } from "hono";
import { apiRouter, errorResponses } from "@/lib/openapi";
import { requireAuth, requireRole } from "@/middleware/auth";
import { laneOfPerson } from "@/lib/pictures/laneGate";
import { forwardToStack, refusalStatus, StackChoicesError, type Forwarded } from "@/lib/stackChoicesForward";
import { dismissMigrationNotice, ensureChoicesMigrated, HOME_FEATURE_SWITCHES, readMigrationRecord } from "@/lib/stackChoicesMigration";
import { readAdminLink, turnOnRemoteAdmin } from "@/lib/stackAdminLink";
import { readStackGeneral } from "@/lib/stackGeneral";
import { refreshStackChoiceSnapshot } from "@/lib/stackChoiceSnapshot";
import { setHouseholdSettingValue } from "@/lib/settings";
import { resetInstallStatusCache } from "@/lib/installStatus";
import { dropPictureStatusCache } from "@/lib/pictures/ready";
import { dropVideoStatusCache } from "@/lib/videos/ready";
import { dropMusicStatusCache } from "@/lib/music/ready";
import type { PersonRow } from "@/types";

export const aiStackRoutes = apiRouter();

const refusals = errorResponses({ 400: "The Stack refused the value (its sentence says why)", 401: "Not signed in", 403: "Admins only", 404: "Not found", 409: "Not possible right now (the sentence says why)", 503: "The engine is not answering" });
const Any = z.record(z.string(), z.unknown());
const ok = (description: string) => ({ 200: { content: { "application/json": { schema: Any } }, description }, ...refusals });
const categoryParam = z.object({ category: z.string().min(1).max(40) });
const pickParams = z.object({ category: z.string().min(1).max(40), tier: z.string().min(1).max(20) });
const idParam = z.object({ id: z.string().min(1).max(200) });
const featureParam = z.object({ feature: z.string().min(1).max(40) });
const body = (required = true) => ({ required, content: { "application/json": { schema: z.unknown() } } });

const NOT_ADULT = "Only an adult admin can change the AI and models.";
const gate = (c: Context): Response | null => (laneOfPerson(c.get("person") as PersonRow) === "adult" ? null : c.json({ error: NOT_ADULT, code: "adult_only" }, 403));
const readBody = async (c: Context): Promise<unknown> => { try { return await c.req.json(); } catch { return {}; } };
const audit = (c: Context, what: string, status: number) => console.log(`[ai-stack] ${what} person=${(c.get("person") as PersonRow).id} status=${status}`);

/** Runs one forwarded call: the adult gate, the Stack's answer as it is, the Stack's refusal sentence and status, one audit line for a change. */
async function pass(c: Context, what: string, call: () => Promise<Forwarded>, after?: () => Promise<void> | void): Promise<never> {
  const denied = gate(c);
  if (denied) return denied as never;
  try {
    const answer = await call();
    if (what !== "read") audit(c, what, answer.status);
    await after?.();
    return c.json(answer.body as never, answer.status as never) as never;
  } catch (error) {
    if (error instanceof StackChoicesError) { if (what !== "read") audit(c, `${what} refused code=${error.code}`, refusalStatus(error)); return c.json({ error: error.message, code: error.code }, refusalStatus(error) as never) as never; }
    throw error;
  }
}
const choicesChanged = async () => { dropPictureStatusCache(); dropVideoStatusCache(); dropMusicStatusCache(); resetInstallStatusCache(); await refreshStackChoiceSnapshot(); };

aiStackRoutes.openapi(createRoute({ method: "get", path: "/choices", tags: ["AI"], summary: "Everything the AI and models page shows (the Stack's GET /stack/v1/choices)", middleware: [requireRole("owner", "admin")] as const, responses: ok("The Stack's answer, unchanged.") }),
  (c) => pass(c, "read", async () => { await ensureChoicesMigrated(); return forwardToStack("GET", "/stack/v1/choices"); }));

aiStackRoutes.openapi(createRoute({ method: "get", path: "/choices/unused", tags: ["AI"], summary: "Installed models nothing uses (the Stack's GET /stack/v1/choices/unused)", middleware: [requireRole("owner", "admin")] as const, responses: ok("The Stack's answer, unchanged.") }),
  (c) => pass(c, "read", () => forwardToStack("GET", "/stack/v1/choices/unused")));

aiStackRoutes.openapi(createRoute({ method: "post", path: "/choices/unused/remove", tags: ["AI"], summary: "Remove the chosen unused models (the Stack's POST /stack/v1/choices/unused/remove)", middleware: [requireRole("owner", "admin")] as const, request: { body: body() }, responses: ok("The Stack's answer, unchanged.") }),
  async (c) => pass(c, "choices.unused.remove", async () => forwardToStack("POST", "/stack/v1/choices/unused/remove", await readBody(c)), choicesChanged));

aiStackRoutes.openapi(createRoute({ method: "post", path: "/choices/recommended", tags: ["AI"], summary: "Preview or apply the recommended setup (the Stack's POST /stack/v1/choices/recommended)", middleware: [requireRole("owner", "admin")] as const, request: { body: body(false) }, responses: ok("The Stack's answer, unchanged.") }),
  async (c) => { const sent = (await readBody(c)) as { dry_run?: unknown }; return pass(c, sent.dry_run === true ? "read" : "choices.recommended", () => forwardToStack("POST", "/stack/v1/choices/recommended", sent), sent.dry_run === true ? undefined : choicesChanged); });

aiStackRoutes.openapi(createRoute({ method: "post", path: "/choices/add-model", tags: ["AI"], summary: "Add a chat model from a Hugging Face link (the Stack's POST /stack/v1/choices/add-model)", middleware: [requireRole("owner", "admin")] as const, request: { body: body() }, responses: ok("The Stack's answer, unchanged.") }),
  async (c) => pass(c, "choices.add-model", async () => forwardToStack("POST", "/stack/v1/choices/add-model", await readBody(c)), choicesChanged));

aiStackRoutes.openapi(createRoute({ method: "put", path: "/choices/{category}/order", tags: ["AI"], summary: "A category's model order and off list (the Stack's PUT /stack/v1/choices/{category}/order)", middleware: [requireRole("owner", "admin")] as const, request: { params: categoryParam, body: body() }, responses: ok("The Stack's answer, unchanged.") }),
  async (c) => pass(c, `choices.order ${c.req.valid("param").category}`, async () => forwardToStack("PUT", `/stack/v1/choices/${encodeURIComponent(c.req.valid("param").category)}/order`, await readBody(c)), choicesChanged));

aiStackRoutes.openapi(createRoute({ method: "put", path: "/choices/{category}/{tier}", tags: ["AI"], summary: "The model for a category and level (the Stack's PUT /stack/v1/choices/{category}/{tier})", middleware: [requireRole("owner", "admin")] as const, request: { params: pickParams, body: body() }, responses: ok("The Stack's answer, unchanged.") }),
  async (c) => { const { category, tier } = c.req.valid("param"); return pass(c, `choices.pick ${category}.${tier}`, async () => forwardToStack("PUT", `/stack/v1/choices/${encodeURIComponent(category)}/${encodeURIComponent(tier)}`, await readBody(c)), choicesChanged); });

// Feature switch and priority: the Stack's role settings, and only those keys. A switch Home also has a setting for (Chat paused, Videos on, ...) is written
// to that setting in the same call, because Home's own screens and tools read it; the Stack's value is the one the page shows.
const ROLE_KEY = /^stack\.roles\.(chat|coding|judge|router|embed|rerank|vision|stt|tts|wakeword|image|video|music|helper)\.(enabled|priority)$/;
aiStackRoutes.openapi(createRoute({ method: "put", path: "/settings", tags: ["AI"], summary: "Switch a feature on or off, or set its priority (the Stack's PUT /stack/v1/settings, role keys only)", middleware: [requireRole("owner", "admin")] as const, request: { body: body() }, responses: ok("The Stack's answer, unchanged.") }),
  async (c) => {
    const sent = await readBody(c);
    const entries = typeof sent === "object" && sent !== null && !Array.isArray(sent) ? Object.entries(sent as Record<string, unknown>) : [];
    if (entries.length === 0 || entries.some(([key, value]) => !ROLE_KEY.test(key) || (key.endsWith(".enabled") ? typeof value !== "boolean" : typeof value !== "number"))) return c.json({ error: "This page can only switch a feature on or off or set its priority.", code: "invalid_input" }, 400) as never;
    return pass(c, `settings ${entries.map(([key]) => key.replace(/^stack\.roles\./, "")).join(",")}`, () => forwardToStack("PUT", "/stack/v1/settings", sent), async () => {
      for (const [key, value] of entries) {
        const role = ROLE_KEY.exec(key)![1]; const home = HOME_FEATURE_SWITCHES.find((entry) => entry.role === role);
        if (home && key.endsWith(".enabled")) setHouseholdSettingValue(home.key, home.invert ? !value : value);
      }
      await choicesChanged();
    });
  });

aiStackRoutes.openapi(createRoute({ method: "post", path: "/parts/{id}/install", tags: ["AI"], summary: "Download a model (the Stack's POST /stack/v1/parts/{id}/install)", middleware: [requireRole("owner", "admin")] as const, request: { params: idParam, body: body(false) }, responses: { 202: { content: { "application/json": { schema: Any } }, description: "Started or joined." }, ...ok("Already installed.") } }),
  async (c) => {
    const { id } = c.req.valid("param");
    return pass(c, `parts.install ${id}`, () => forwardToStack("POST", `/stack/v1/parts/${encodeURIComponent(id)}/install`, {}), choicesChanged);
  });

const licenceResponse = { 200: { content: { "application/json": { schema: Any } }, description: "The Stack's global licence acceptance and licence list." }, ...refusals };
aiStackRoutes.openapi(createRoute({ method: "get", path: "/licences", tags: ["AI"], summary: "The Stack's global licence acceptance", middleware: [requireAuth] as const, responses: licenceResponse }),
  (c) => pass(c, "read", () => forwardToStack("GET", "/stack/v1/licences")));
aiStackRoutes.openapi(createRoute({ method: "post", path: "/licences", tags: ["AI"], summary: "Accept the Stack's global licences", middleware: [requireRole("owner", "admin")] as const, request: { body: { content: { "application/json": { schema: z.object({}).strict() } } } }, responses: licenceResponse }),
  async (c) => { const person = c.get("person") as PersonRow; return pass(c, "licences.accept", () => forwardToStack("POST", "/stack/v1/licences", { by: person.id })); });

aiStackRoutes.openapi(createRoute({ method: "delete", path: "/parts/{id}", tags: ["AI"], summary: "Remove a model (the Stack's DELETE /stack/v1/parts/{id})", middleware: [requireRole("owner", "admin")] as const, request: { params: idParam }, responses: ok("The Stack's answer, unchanged.") }),
  (c) => pass(c, `parts.remove ${c.req.valid("param").id}`, () => forwardToStack("DELETE", `/stack/v1/parts/${encodeURIComponent(c.req.valid("param").id)}`), choicesChanged));

// The one-time move of Home's old values (lib/stackChoicesMigration.ts) and the notice for any value the Stack refused.
const migrationView = () => { const record = readMigrationRecord(); return { done: record !== null, done_at: record?.done_at ?? null, accepted: record?.accepted ?? 0, refused: record?.refused ?? [], dismissed: record?.dismissed ?? false }; };
aiStackRoutes.openapi(createRoute({ method: "get", path: "/migration", tags: ["AI"], summary: "Whether Home's old model values reached the Stack, and the ones the Stack refused", middleware: [requireRole("owner", "admin")] as const, responses: ok("The recorded result of the one-time move.") }),
  async (c) => { await ensureChoicesMigrated().catch(() => null); return c.json(migrationView(), 200) as never; });
aiStackRoutes.openapi(createRoute({ method: "post", path: "/migration/dismiss", tags: ["AI"], summary: "The admin has read the notice about refused values (they stay in Home)", middleware: [requireRole("owner", "admin")] as const, responses: ok("The recorded result.") }),
  (c) => { dismissMigrationNotice(); return c.json(migrationView(), 200) as never; });

// Where the Stack's own admin page is (its address on this computer, and over Tailscale when the Stack allows it), for the "Open Stack admin" link.
aiStackRoutes.openapi(createRoute({ method: "get", path: "/admin-link", tags: ["AI"], summary: "Where the Stack's own admin page is", middleware: [requireRole("owner", "admin")] as const, responses: ok("The link and the plain reason.") }),
  async (c) => { const denied = gate(c); if (denied) return denied as never; return c.json(await readAdminLink(), 200) as never; });

// One click on the General tab: turn on the Stack's "Admin page over Tailscale" setting. The Stack keeps it as pending until its next start and says so.
aiStackRoutes.openapi(createRoute({ method: "post", path: "/admin-link/turn-on", tags: ["AI"], summary: "Turn on the Stack's admin page over Tailscale (takes effect at the Stack's next start)", middleware: [requireRole("owner", "admin")] as const, responses: ok("The new link state: restart pending until the Stack restarts.") }),
  async (c) => pass(c, "admin.tailscale.on", async () => ({ status: 200, body: await turnOnRemoteAdmin() })));

// Settings, Stack, General (STACK-MENU-SYNC-01): where the Stack runs, whether it answers, its version and its problem count, read from the Stack on every call.
aiStackRoutes.openapi(createRoute({ method: "get", path: "/general", tags: ["AI"], summary: "Where the Stack runs, whether it answers, its version and problem count", middleware: [requireRole("owner", "admin")] as const, responses: ok("The Stack's state; a Stack that does not answer is reachable false with a plain reason.") }),
  async (c) => { const denied = gate(c); if (denied) return denied as never; return c.json(await readStackGeneral(), 200) as never; });

// Live use of the Stack's computer for Settings, Stack, General: the Stack's own status (memory share, what is running, jobs) and its memory ledger
// (what is loaded and how much each part holds), passed through unchanged. Home draws them and keeps no copy.
aiStackRoutes.openapi(createRoute({ method: "get", path: "/status", tags: ["AI"], summary: "The Stack's live status (the Stack's GET /stack/v1/status)", middleware: [requireRole("owner", "admin")] as const, responses: ok("Memory, what is in use, the busy count and the jobs.") }),
  (c) => pass(c, "read", () => forwardToStack("GET", "/stack/v1/status")));
aiStackRoutes.openapi(createRoute({ method: "get", path: "/memory", tags: ["AI"], summary: "The Stack's memory ledger (the Stack's GET /stack/v1/memory)", middleware: [requireRole("owner", "admin")] as const, responses: ok("What is loaded and how much each part holds.") }),
  (c) => pass(c, "read", () => forwardToStack("GET", "/stack/v1/memory")));

// The colored memory breakdown on General (the same shared component the Stack's admin draws): the Stack's own resource readings, passed through unchanged.
aiStackRoutes.openapi(createRoute({ method: "get", path: "/resources/summary", tags: ["AI"], summary: "The Stack's latest memory reading (the Stack's GET /stack/v1/resources/summary)", middleware: [requireRole("owner", "admin")] as const, responses: ok("The current reading of the computer and the last hour.") }),
  (c) => pass(c, "read", () => forwardToStack("GET", "/stack/v1/resources/summary")));
aiStackRoutes.openapi(createRoute({ method: "get", path: "/resources/engines", tags: ["AI"], summary: "What each of the Stack's engines holds (the Stack's GET /stack/v1/resources/engines)", middleware: [requireRole("owner", "admin")] as const, responses: ok("Every engine with its memory, and the memory budget.") }),
  (c) => pass(c, "read", () => forwardToStack("GET", "/stack/v1/resources/engines")));
aiStackRoutes.openapi(createRoute({ method: "get", path: "/components", tags: ["AI"], summary: "The Stack's parts with plain names (the Stack's GET /stack/v1/components)", middleware: [requireRole("owner", "admin")] as const, responses: ok("Each component with its label.") }),
  (c) => pass(c, "read", () => forwardToStack("GET", "/stack/v1/components")));

// Per-feature modes (MODES-HOME-01): the Stack's level records (reduced, standard, boost or max; a pin holds one until released) for the Settings page. Home stores nothing; it only
// names who asked when setting one, whatever the page sent.
aiStackRoutes.openapi(createRoute({ method: "get", path: "/modes", tags: ["AI"], summary: "The Stack's per-feature mode records (the Stack's GET /stack/v1/modes)", middleware: [requireRole("owner", "admin")] as const, responses: ok("The Stack's answer, unchanged.") }),
  (c) => pass(c, "read", () => forwardToStack("GET", "/stack/v1/modes")));
aiStackRoutes.openapi(createRoute({ method: "put", path: "/modes/{feature}", tags: ["AI"], summary: "Pin a feature to a level (the Stack's PUT /stack/v1/modes/{feature})", middleware: [requireRole("owner", "admin")] as const, request: { params: featureParam, body: body() }, responses: ok("The Stack's answer, unchanged.") }),
  async (c) => {
    const { feature } = c.req.valid("param");
    const sent = (await readBody(c)) as { mode?: unknown; level?: unknown; pinned?: unknown; grace_ms?: unknown };
    const heldBy = (c.get("person") as PersonRow).id;
    const answered = await pass(c, `modes.set ${feature}`, () => forwardToStack("PUT", `/stack/v1/modes/${encodeURIComponent(feature)}`, { level: sent.level, mode: sent.mode, pinned: sent.pinned, grace_ms: sent.grace_ms, held_by: heldBy }));
    void refreshFeatureLevels().catch(() => undefined);
    return answered;
  });
aiStackRoutes.openapi(createRoute({ method: "delete", path: "/modes/{feature}", tags: ["AI"], summary: "Release a feature's mode back to normal (the Stack's DELETE /stack/v1/modes/{feature})", middleware: [requireRole("owner", "admin")] as const, request: { params: featureParam }, responses: ok("The Stack's answer, unchanged.") }),
  async (c) => { const { feature } = c.req.valid("param"); const answered = await pass(c, `modes.release ${feature}`, () => forwardToStack("DELETE", `/stack/v1/modes/${encodeURIComponent(feature)}`)); void refreshFeatureLevels().catch(() => undefined); return answered; });

// Drives (multi-disk, 2026-11-25): which drives hold the models, where each feature's files are, and the Move button. The Stack does the work;
// these pass the calls through unchanged (`/api/ai/stack/disks...` is `/stack/v1/disks...`).
const driveRoute = (method: "get" | "post", path: string, summary: string) => createRoute({ method, path, tags: ["AI"], summary, middleware: [requireRole("owner", "admin")] as const, ...(method === "post" ? { request: { body: body(false) } } : {}), responses: ok(summary) });
aiStackRoutes.openapi(driveRoute("get", "/disks", "The drives that hold models (the Stack's GET /stack/v1/disks)"), (c) => pass(c, "read", () => forwardToStack("GET", "/stack/v1/disks")));
aiStackRoutes.openapi(driveRoute("get", "/disks/features", "Which drive each feature's files are on (the Stack's GET /stack/v1/disks/features)"), (c) => pass(c, "read", () => forwardToStack("GET", "/stack/v1/disks/features")));
aiStackRoutes.openapi(driveRoute("get", "/disks/moves", "Recent moves with progress (the Stack's GET /stack/v1/disks/moves)"), (c) => pass(c, "read", () => forwardToStack("GET", "/stack/v1/disks/moves")));
aiStackRoutes.openapi(driveRoute("post", "/disks/moves", "Plan or start moving a feature's files to another drive (the Stack's POST /stack/v1/disks/moves)"),
  async (c) => { const sent = (await readBody(c)) as { dry_run?: unknown }; return pass(c, sent.dry_run === true ? "read" : "disks.move", () => forwardToStack("POST", "/stack/v1/disks/moves", sent), sent.dry_run === true ? undefined : choicesChanged); });
aiStackRoutes.openapi(driveRoute("post", "/disks/moves/cancel", "Cancel the running move (the Stack's POST /stack/v1/disks/moves/cancel)"), (c) => pass(c, "disks.move.cancel", () => forwardToStack("POST", "/stack/v1/disks/moves/cancel", {})));
aiStackRoutes.openapi(driveRoute("post", "/disks", "Add a drive that can hold models (the Stack's POST /stack/v1/disks)"),
  async (c) => pass(c, "disks.add", async () => forwardToStack("POST", "/stack/v1/disks", await readBody(c)), choicesChanged));
aiStackRoutes.openapi(createRoute({ method: "delete", path: "/disks/{id}", tags: ["AI"], summary: "Forget a drive (the Stack's DELETE /stack/v1/disks/{id}; refused while models are on it)", middleware: [requireRole("owner", "admin")] as const, request: { params: idParam }, responses: ok("Removed.") }),
  (c) => pass(c, `disks.remove ${c.req.valid("param").id}`, () => forwardToStack("DELETE", `/stack/v1/disks/${encodeURIComponent(c.req.valid("param").id)}`), choicesChanged));
