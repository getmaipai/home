// /api/code/admin/outside: the admin's per-person controls for outside coding agents and the audit trail of what was sent to them.
// Owner or admin only. Nothing here carries message text, a title, a path, a file name or usage: a yes or no per person and worker, the permission level,
// the numbers an admin set, and per-day counts of sends that name no person (RULES.md 6a). A person reads their own sends under /api/code/outside.
import { createRoute, z } from "@hono/zod-openapi";
import type { Context } from "hono";
import { db } from "@/db";
import { people } from "@/db/schema";
import { apiRouter, errorResponses } from "@/lib/openapi";
import { requireAuth } from "@/middleware/auth";
import { isOwnerOrAdmin } from "@/lib/access";
import { audienceBand, isAdultBand } from "@/lib/audience";
import { resetValue, setValue } from "@/lib/settings";
import { MODE_ORDER, OUTSIDE_WORKERS, outsideOverviewFor } from "@/lib/codingOutsideAdmin";
import { listOutsideSends, outsideSendCounts } from "@/lib/codingOutsideAudit";
import type { PersonRow } from "@/types";

export const codingOutsideAdminRoutes = apiRouter();
const NO = "Only the person who manages Home can see or change this.";
const refuse = (c: Context) => c.json({ error: NO }, 403);
const ok = (schema: z.ZodTypeAny, description: string) => ({ 200: { content: { "application/json": { schema } }, description } });

const Row = z.object({ person_id: z.string(), claude_code: z.boolean(), codex: z.boolean(), claude_api: z.boolean(), max_mode: z.enum(MODE_ORDER), max_external_sessions: z.number().nullable() });
const adults = (): PersonRow[] => (db.select().from(people).all() as PersonRow[]).filter((p) => isAdultBand(audienceBand(p)));

const overviewR = createRoute({ method: "get", path: "/", tags: ["Code"], summary: "Admin: which adults may use each outside coding agent (yes or no), their permission ceiling and session cap", middleware: [requireAuth] as const,
  responses: { ...ok(z.object({ people: z.array(Row) }), "Per person."), ...errorResponses({ 401: "Not signed in", 403: "Owner or admin only" }) } });
codingOutsideAdminRoutes.openapi(overviewR, (c) => {
  if (!isOwnerOrAdmin(c.get("person"))) return refuse(c) as never;
  return c.json({ people: outsideOverviewFor(adults().map((p) => p.id)) }, 200);
});

const Body = z.object({
  workers: z.array(z.enum(OUTSIDE_WORKERS as unknown as [string, ...string[]])).optional(),
  max_mode: z.enum(MODE_ORDER).optional(),
  max_external_sessions: z.number().int().min(1).max(64).nullable().optional(),
});
const putR = createRoute({ method: "put", path: "/{person_id}", tags: ["Code"], summary: "Admin: set which outside agents an adult may use, the highest permission mode and their session cap", middleware: [requireAuth] as const,
  request: { params: z.object({ person_id: z.string() }), body: { content: { "application/json": { schema: Body } } } },
  responses: { ...ok(Row, "The saved controls."), ...errorResponses({ 400: "Not valid, or not an adult", 401: "Not signed in", 403: "Owner or admin only", 404: "No such person" }) } });
codingOutsideAdminRoutes.openapi(putR, (c) => {
  const me = c.get("person");
  if (!isOwnerOrAdmin(me)) return refuse(c) as never;
  const target = adults().find((p) => p.id === c.req.valid("param").person_id);
  if (!target) {
    const exists = db.select({ id: people.id }).from(people).all().some((p) => p.id === c.req.valid("param").person_id);
    return c.json({ error: exists ? "Outside coding agents are for adults. Turn them on for an adult." : "That person was not found." }, exists ? 400 : 404) as never;
  }
  const body = c.req.valid("json");
  const writes: Array<[string, unknown]> = [];
  if (body.workers) writes.push(["coding.person.outside_workers", body.workers]);
  if (body.max_mode) writes.push(["coding.person.outside_max_mode", body.max_mode]);
  if (body.max_external_sessions !== undefined) writes.push(["coding.person.max_external_sessions", body.max_external_sessions]);
  for (const [key, value] of writes) {
    // A cleared number goes back to following the home cap: the person's own layer is removed, not set to null.
    const result = value === null ? resetValue(me, `person:${target.id}`, key) : setValue(me, `person:${target.id}`, key, value);
    if (!result.ok) return c.json({ error: "That setting could not be saved. Try again." }, result.status === 403 ? 403 : 400) as never;
  }
  return c.json(outsideOverviewFor([target.id])[0]!, 200);
});

const Send = z.object({ id: z.string(), person_id: z.string(), session_id: z.string(), worker: z.enum(["claude-code", "codex", "claude-api"]), provider: z.enum(["anthropic", "openai"]), bytes: z.number(), attachments: z.number(), at: z.string(), provenance: z.string(), hlc: z.string() });
const Count = z.object({ day: z.string(), provider: z.enum(["anthropic", "openai"]), sends: z.number(), bytes: z.number(), attachments: z.number() });
const range = z.object({ from: z.string().datetime({ offset: true }).optional(), to: z.string().datetime({ offset: true }).optional() });
// What an admin sees of the trail: counts per day and provider that name no person and no session. A person-by-person log would need an Owner-approved 6a exception.
const countsR = createRoute({ method: "get", path: "/counts", tags: ["Code"], summary: "Admin: how many messages went to each outside provider per day, and their total size (no person, no session, no content)", middleware: [requireAuth] as const,
  request: { query: range },
  responses: { ...ok(z.object({ totals: z.object({ sends: z.number(), bytes: z.number(), attachments: z.number() }), days: z.array(Count) }), "Counts."), ...errorResponses({ 400: "Not valid", 401: "Not signed in", 403: "Owner or admin only" }) } });
codingOutsideAdminRoutes.openapi(countsR, (c) => {
  if (!isOwnerOrAdmin(c.get("person"))) return refuse(c) as never;
  const q = c.req.valid("query");
  c.header("cache-control", "no-store");
  return c.json(outsideSendCounts({ from: q.from, to: q.to }), 200);
});

/** /api/code/outside: a person's own record of what they sent to outside agents. Own rows only, adults only. */
export const codingOutsideOwnRoutes = apiRouter();
const mineR = createRoute({ method: "get", path: "/sends", tags: ["Code"], summary: "My sends to outside coding agents: session, worker, provider, time and size (never the message)", middleware: [requireAuth] as const,
  request: { query: range.extend({ session_id: z.string().optional(), limit: z.coerce.number().int().min(1).max(500).optional() }) },
  responses: { ...ok(z.object({ sends: z.array(Send) }), "Newest first."), ...errorResponses({ 400: "Not valid", 401: "Not signed in", 403: "Adults only" }) } });
codingOutsideOwnRoutes.openapi(mineR, (c) => {
  const me = c.get("person");
  if (!isAdultBand(audienceBand(me))) return c.json({ error: "Outside coding agents are for adults." }, 403) as never;
  const q = c.req.valid("query");
  c.header("cache-control", "no-store");
  return c.json({ sends: listOutsideSends({ personId: me.id, sessionId: q.session_id, from: q.from, to: q.to, limit: q.limit }) }, 200);
});
