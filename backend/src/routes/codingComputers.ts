// /api/code/computers: pair, list and revoke a computer, and the channel its helper dials (docs/plans/other-computers-threat-review-2026-12-16.md).
// The channel takes a `helper` key and nothing else, reads it again on every message, and accepts only the helper's five frame types.
import { createRoute, z } from "@hono/zod-openapi";
import { upgradeWebSocket } from "hono/bun";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { people } from "@/db/schema";
import { apiRouter, errorResponses } from "@/lib/openapi";
import { requireAuth } from "@/middleware/auth";
import { resolveApiKeyOutcome } from "@/lib/apiKeys";
import { isTailnetAddress, transportRefusal } from "@/lib/codeGate";
import { getHouseholdSettingValue } from "@/lib/settings";
import { tailnetServeAllows } from "@/lib/tailnetNode";
import { tryConsume } from "@/lib/rateLimiter";
import { getClientIp } from "@maipai/core/src/secretThrottle";
import { isOwnerOrAdmin } from "@/lib/access";
import { isOutsideAgentAudience } from "@/lib/audience";
import {
  canPair, computerById, computerByKey, createPairingCode, dropChannel, isFolderName, listAllComputers, listOwnComputers, openChannel, pairComputer, PAIRING_REFUSAL,
  renameComputer, revokeComputer, SHUT_REASON, reportComputer, type Channel, type ShutCode,
} from "@/lib/codingComputers";
import { endRunsWithoutAccess } from "@/lib/codingComputerAgent";
import { folderResult, historyAsksOpen } from "@/lib/codingComputerHistory";
import { adminComputerView, listOwnAudit } from "@/lib/computerAudit";
import { AccessError, accessRecord, grantAccess, LEVELS, liveGrants, mayUseComputers, revokeAccess } from "@/lib/computerAccess";
import { codingSessions } from "@/db/schema";
import { and, isNull } from "drizzle-orm";
import { getSessionRow } from "@/lib/codingSessions";
import { codingKilled, stopCodingSession } from "@/lib/codingTurns";
import type { PersonRow } from "@/types";
import type { Context } from "hono";
import { networkInterfaces } from "node:os";
import { plainRuleDecision, type PlainRule } from "@/lib/plainRuleDecision";
import { getPersonSettingValue } from "@/lib/settings";

export const codingComputersRoutes = apiRouter();
/** How often an idle channel reads its key again, so an expired or revoked key closes it within P5's five seconds. */
export const CHANNEL_RECHECK_MS = 4_000;
const MAX_FRAME_CHARS = 2_000_000;
/** A file the hub asked to see comes back in base64: the one frame that may be larger, and only while an ask is waiting (the preview cap, plus a third). */
const MAX_LOOK_FRAME_CHARS = 14_500_000;

async function transport(c: Context) {
  const refusal = transportRefusal(c);
  return refusal?.code === "public_address" && await tailnetServeAllows(c) ? null : refusal;
}

const Computer = z.object({ id: z.string(), name: z.string(), platform: z.string(), person_id: z.string(), created_at: z.string(), last_seen_at: z.string().nullable(), online: z.boolean(), folders: z.array(z.string()), set_up_by: z.string().nullable(), level: z.enum(LEVELS).nullable(), ceiling: z.enum(LEVELS), hub_host: z.boolean() });

const pairingR = createRoute({
  method: "post", path: "/pairing", tags: ["Code"], summary: "Make a one-time code to pair a computer (admins; 10 minutes, one live code)", middleware: [requireAuth] as const,
  responses: { 201: { content: { "application/json": { schema: z.object({ code: z.string(), expires_at: z.string() }) } }, description: "The code, shown once." }, ...errorResponses({ 401: "Not signed in", 403: "You may not pair a computer" }) },
});
codingComputersRoutes.openapi(pairingR, (c) => {
  const person = c.get("person");
  if (!canPair(person)) return c.json({ error: "Only an owner or admin who may use Coding with keys can pair a computer. Ask one of them." }, 403);
  return c.json(createPairingCode(person), 201);
});

const pairR = createRoute({
  method: "post", path: "/pair", tags: ["Code"], summary: "A computer redeems a pairing code for its helper key (no session; home network only)",
  request: { body: { content: { "application/json": { schema: z.object({ code: z.string().min(1).max(32), name: z.string().trim().min(1).max(60), platform: z.enum(["macos", "linux"]) }).strict() } } } },
  responses: { 201: { content: { "application/json": { schema: z.object({ computer_id: z.string(), key: z.string() }) } }, description: "The helper key, returned once." }, ...errorResponses({ 400: "Not valid", 403: "Refused", 429: "Too many tries" }) },
});
codingComputersRoutes.openapi(pairR, async (c) => {
  const refused = await transport(c);
  if (refused) return c.json({ error: refused.message }, 403);
  if (!tryConsume(`code:pair:${getClientIp(c, { trustProxy: false }) ?? "unknown"}`, { capacity: 10, refillPerSecond: 10 / 60 })) return c.json({ error: "Too many tries. Wait a minute, then type the code again." }, 429);
  const paired = pairComputer(c.req.valid("json"));
  c.header("cache-control", "no-store");
  return paired ? c.json(paired, 201) : c.json({ error: PAIRING_REFUSAL }, 403);
});

const listR = createRoute({
  method: "get", path: "/", tags: ["Code"], summary: "The computers I may work on (an admin sees all)", middleware: [requireAuth] as const,
  responses: { 200: { content: { "application/json": { schema: z.array(Computer) } }, description: "Paired computers." }, ...errorResponses({ 401: "Not signed in" }) },
});
codingComputersRoutes.openapi(listR, (c) => {
  const person = c.get("person");
  return c.json(isOwnerOrAdmin(person) ? listAllComputers(person.id) : listOwnComputers(person.id), 200);
});

const renameR = createRoute({
  method: "patch", path: "/{id}", tags: ["Code"], summary: "Rename a computer (whoever paired it, or an admin)", middleware: [requireAuth] as const,
  request: { params: z.object({ id: z.string().regex(/^pc[a-z0-9]{6,}$/) }), body: { content: { "application/json": { schema: z.object({ name: z.string().trim().min(1).max(60) }).strict() } } } },
  responses: { 200: { content: { "application/json": { schema: z.object({ ok: z.literal(true) }) } }, description: "Renamed." }, ...errorResponses({ 400: "Not valid", 401: "Not signed in", 404: "Not found" }) },
});
codingComputersRoutes.openapi(renameR, (c) => {
  const person = c.get("person"); const { id } = c.req.valid("param");
  const row = computerById(id);
  if (!row || (row.pairedByPersonId !== person.id && !isOwnerOrAdmin(person)) || !renameComputer(id, c.req.valid("json").name)) return c.json({ error: "That computer is not paired. Reload the page to see the current list." }, 404);
  return c.json({ ok: true as const }, 200);
});

const revokeR = createRoute({
  method: "delete", path: "/{id}", tags: ["Code"], summary: "Unpair a computer: its key ends and its channel closes at once", middleware: [requireAuth] as const,
  request: { params: z.object({ id: z.string().regex(/^pc[a-z0-9]{6,}$/) }) },
  responses: { 200: { content: { "application/json": { schema: z.object({ ok: z.literal(true) }) } }, description: "Unpaired." }, ...errorResponses({ 401: "Not signed in", 404: "Not found" }) },
});
codingComputersRoutes.openapi(revokeR, (c) => {
  const person = c.get("person"); const { id } = c.req.valid("param");
  const row = computerById(id);
  if (!row || (row.pairedByPersonId !== person.id && !isOwnerOrAdmin(person)) || !revokeComputer(id)) return c.json({ error: "That computer is not paired. Reload the page to see the current list." }, 404);
  return c.json({ ok: true as const }, 200);
});

// ---- Access (PC-GRANTS-01): admins only. ----
const Access = z.object({ id: z.string(), person_id: z.string(), computer_id: z.string(), level: z.enum(LEVELS), folders: z.array(z.string()), approval: z.enum(["ask_each", "no_ask"]), hub_data: z.boolean(), granted_by_person_id: z.string(), valid_from: z.string(), valid_to: z.string().nullish(), revoked_at: z.string().nullish(), provenance: z.string(), hlc: z.string() });
const computerId = z.string().regex(/^pc[a-z0-9]{6,}$/);
const NOT_ADMIN = "Only an owner or admin can manage access to computers. Ask one of them.";
const NOT_PAIRED = "That computer is not paired. Reload the page to see the current list.";
const accessErrors = errorResponses({ 400: "Not valid", 401: "Not signed in", 403: "Admins only", 404: "Not found" });

const accessListR = createRoute({
  method: "get", path: "/{id}/access", tags: ["Code"], summary: "Who may work on this computer (admins)", middleware: [requireAuth] as const,
  request: { params: z.object({ id: computerId }) },
  responses: { 200: { content: { "application/json": { schema: z.array(Access) } }, description: "Live grants." }, ...accessErrors },
});
codingComputersRoutes.openapi(accessListR, (c) => {
  if (!isOwnerOrAdmin(c.get("person"))) return c.json({ error: NOT_ADMIN }, 403);
  const row = computerById(c.req.valid("param").id);
  if (!row || row.revokedAt) return c.json({ error: NOT_PAIRED }, 404);
  return c.json(liveGrants(row.id).map(accessRecord), 200);
});

const grantR = createRoute({
  method: "post", path: "/{id}/access", tags: ["Code"], summary: "Give a person a level on this computer (admins); clipped to what the computer offers", middleware: [requireAuth] as const,
  request: { params: z.object({ id: computerId }), body: { content: { "application/json": { schema: z.object({ person_id: z.string().min(1).max(60), level: z.enum(LEVELS), folders: z.array(z.string().min(1).max(100)).max(50).optional(), approval: z.enum(["ask_each", "no_ask"]).optional(), hub_data: z.boolean().optional(), valid_to: z.string().datetime().nullable().optional() }).strict() } } } },
  responses: { 201: { content: { "application/json": { schema: Access } }, description: "The grant as stored." }, ...accessErrors },
});
codingComputersRoutes.openapi(grantR, (c) => {
  const by = c.get("person");
  if (!isOwnerOrAdmin(by)) return c.json({ error: NOT_ADMIN }, 403);
  let writtenRules: PlainRule[] = [];
  try {
    const stored = getPersonSettingValue(by, "approvals.plain_rules");
    const parsed: unknown = JSON.parse(String(stored ?? "[]"));
    if (Array.isArray(parsed)) writtenRules = parsed as PlainRule[];
  } catch { /* unreadable settings do not grant an allow */ }
  if (plainRuleDecision(writtenRules, "computer_grant") === "block") return c.json({ error: "Your written approval rules block computer grants." }, 403);
  const row = computerById(c.req.valid("param").id);
  if (!row) return c.json({ error: NOT_PAIRED }, 404);
  try {
    const granted = grantAccess(by, row, c.req.valid("json"));
    // A narrower grant takes effect on work that is already running.
    stopOn(row.id, granted.personId);
    return c.json(accessRecord(granted), 201);
  } catch (e) {
    if (e instanceof AccessError) return c.json({ error: e.message }, e.status);
    throw e;
  }
});

const ungrantR = createRoute({
  method: "delete", path: "/{id}/access/{accessId}", tags: ["Code"], summary: "Take a person's access to this computer away and stop their sessions there (admins)", middleware: [requireAuth] as const,
  request: { params: z.object({ id: computerId, accessId: z.string().regex(/^cacc-[a-z0-9]{6,}$/) }) },
  responses: { 200: { content: { "application/json": { schema: z.object({ ok: z.literal(true) }) } }, description: "Taken away." }, ...accessErrors },
});
codingComputersRoutes.openapi(ungrantR, (c) => {
  const by = c.get("person"); const { id, accessId } = c.req.valid("param");
  if (!isOwnerOrAdmin(by)) return c.json({ error: NOT_ADMIN }, 403);
  try {
    const gone = revokeAccess(by, id, accessId);
    stopOn(id, gone.personId);
    return c.json({ ok: true as const }, 200);
  } catch (e) {
    if (e instanceof AccessError) return c.json({ error: e.message }, e.status);
    throw e;
  }
});

const AuditRow = z.object({ id: z.string(), computer_id: z.string(), computer: z.string(), kind: z.string(), level: z.enum(LEVELS).nullable(), command: z.string().nullable(), at: z.string(), reported_by_computer: z.boolean() });
const ownAuditR = createRoute({
  method: "get", path: "/audit", tags: ["Code"], summary: "What was asked and run for me on other computers", middleware: [requireAuth] as const,
  responses: { 200: { content: { "application/json": { schema: z.array(AuditRow) } }, description: "My own rows, newest first." }, ...errorResponses({ 401: "Not signed in" }) },
});
codingComputersRoutes.openapi(ownAuditR, (c) => c.json(listOwnAudit(c.get("person").id), 200));

const adminAuditR = createRoute({
  method: "get", path: "/audit/all", tags: ["Code"], summary: "Who is running what on other computers, and the command audit (admins; RULES 6a exception)", middleware: [requireAuth] as const,
  responses: { 200: { content: { "application/json": { schema: z.object({ running: z.array(z.object({ person_id: z.string(), person: z.string(), computer_id: z.string(), computer: z.string(), level: z.enum(LEVELS).nullable() })), audit: z.array(AuditRow.extend({ person_id: z.string(), person: z.string() })) }) } }, description: "Person, level and commands. No title, folder or file of a session." }, ...errorResponses({ 401: "Not signed in", 403: "Admins only" }) },
});
codingComputersRoutes.openapi(adminAuditR, (c) => (isOwnerOrAdmin(c.get("person")) ? c.json(adminComputerView(), 200) : c.json({ error: NOT_ADMIN }, 403)));

const stopAllR = createRoute({
  method: "post", path: "/{id}/stop", tags: ["Code"], summary: "Stop every session running on this computer, whoever's it is (admins; RULES 6a exception)", middleware: [requireAuth] as const,
  request: { params: z.object({ id: computerId }) },
  responses: { 200: { content: { "application/json": { schema: z.object({ stopped: z.number() }) } }, description: "How many sessions were stopped." }, ...accessErrors },
});
codingComputersRoutes.openapi(stopAllR, (c) => {
  if (!isOwnerOrAdmin(c.get("person"))) return c.json({ error: NOT_ADMIN }, 403);
  const row = computerById(c.req.valid("param").id);
  if (!row || row.revokedAt) return c.json({ error: NOT_PAIRED }, 404);
  return c.json({ stopped: stopOn(row.id) }, 200);
});

/** Stops the running sessions on this computer: one person's, or with no person everyone's. Returns how many. */
function stopOn(computer: string, personId?: string): number {
  const rows = db.select().from(codingSessions).where(and(eq(codingSessions.environmentId, `cenv-${computer}`), isNull(codingSessions.deletedAt), ...(personId ? [eq(codingSessions.personId, personId)] : []))).all();
  return rows.filter((row) => ["queued", "starting", "working", "needs_you", "paused"].includes(row.state) && stopCodingSession({ id: row.personId }, row.id, { keepQueue: false })).length;
}

/** Whether a caller is this very computer: loopback or one of its own addresses, with nothing in between. */
function fromThisComputer(c: Context): boolean {
  if (c.req.header("x-forwarded-for")) return false;
  const address = (getClientIp(c, { trustProxy: false }) ?? "").replace(/^::ffff:/, "");
  return address === "::1" || address.startsWith("127.") || Object.values(networkInterfaces()).some((list) => list?.some((i) => i.address === address));
}

/** The one admission for the channel: the header is a live `helper` key of a paired computer. */
function helperOf(secret: string | undefined): { personId: string; computerId: string } | null {
  if (!secret) return null;
  const outcome = resolveApiKeyOutcome(secret, "helper");
  const computer = outcome.ok ? computerByKey(outcome.key.id) : null;
  return outcome.ok && computer && computer.pairedByPersonId === outcome.person.id ? { personId: computer.pairedByPersonId, computerId: computer.id } : null;
}

// Whether the person who owns this computer may use desktop control on it now (RULES D1). The helper asks before each step. Adults only: a
// child, teen or guest is refused whatever grant let them pair, and no override opens it.
codingComputersRoutes.get("/desktop", async (c) => {
  const refused = await transport(c);
  if (refused) return c.json({ error: refused.message }, 403);
  const who = helperOf(c.req.header("x-api-key"));
  if (!who) return c.json({ error: "Unpaired. Pair this computer again from Code settings." }, 401);
  const person = db.select().from(people).where(eq(people.id, who.personId)).get() as PersonRow | undefined;
  const away = isTailnetAddress(getClientIp(c, { trustProxy: false }) ?? "");
  // And nobody who is not an adult has been given this computer: the pairer is an admin, who may not be the one sitting at it.
  const adultsOnly = liveGrants(who.computerId).every((g) => { const p = db.select().from(people).where(eq(people.id, g.personId)).get() as PersonRow | undefined; return isOutsideAgentAudience(p); });
  const may = !!person && isOutsideAgentAudience(person) && mayUseComputers(person) && adultsOnly && !codingKilled() && (!away || getHouseholdSettingValue("coding.api.away") === true);
  return may ? c.json({ ok: true }) : c.json({ error: "Desktop control is not available. Ask an admin." }, 403);
});

codingComputersRoutes.get("/channel",
  async (c, next) => {
    const refused = await transport(c);
    if (refused) return c.json({ error: refused.message }, 403);
    if (!helperOf(c.req.header("x-api-key"))) return c.json({ error: "Unpaired. Pair this computer again from Code settings." }, 401);
    // 403, never 401: the computer stays paired and tries again.
    return codingKilled() ? c.json({ error: "Coding is off or paused on this home. The computer connects again when an admin turns it on." }, 403) : next();
  },
  upgradeWebSocket((c) => {
    const secret = c.req.header("x-api-key")!;
    const who = helperOf(secret);
    const host = c.req.header("host") ?? new URL(c.req.url).host;
    const gatewayUrl = `${new URL(c.req.url).protocol === "https:" ? "https" : "http"}://${host}/code/v1`;
    let channel: Channel | null = null;
    let recheck: ReturnType<typeof setInterval> | null = null;
    // Read at the upgrade: the request's peer cannot be asked for again later. A proxied caller got here only through Tailscale Serve.
    const away = isTailnetAddress(getClientIp(c, { trustProxy: false }) ?? "") || transportRefusal(c)?.code === "public_address";
    const shut = (): ShutCode | null => {
      if (helperOf(secret)?.computerId !== who?.computerId) return 4401;
      return codingKilled() || (away && getHouseholdSettingValue("coding.api.away") !== true) ? 4403 : null;
    };
    const local = fromThisComputer(c);
    const check = (): boolean => { const code = shut(); if (code !== null) channel?.close(code, SHUT_REASON[code]); else if (channel) endRunsWithoutAccess(channel); return code === null; };
    const end = (): void => { if (recheck) clearInterval(recheck); if (channel) dropChannel(channel); channel = null; };
    return {
      onOpen(_event, ws) {
        const code = who ? shut() : 4401;
        if (!who || code !== null) { ws.close(code ?? 4401, SHUT_REASON[code ?? 4401]); return; }
        channel = { computerId: who.computerId, folders: [], protocol: 1, gatewayUrl, shut, runs: new Map(),
          send: (frame) => ws.send(JSON.stringify(frame)),
          close: (code, reason) => { end(); ws.close(code, reason); } };
        openChannel(channel);
        recheck = setInterval(check, CHANNEL_RECHECK_MS);
      },
      onMessage(event) {
        if (!channel || !who) return;
        if (!check()) return;
        if (typeof event.data !== "string" || event.data.length > (historyAsksOpen() ? MAX_LOOK_FRAME_CHARS : MAX_FRAME_CHARS)) return;
        let frame: Record<string, unknown>;
        try { frame = JSON.parse(event.data) as Record<string, unknown>; } catch { return; }
        if (!frame || typeof frame !== "object") return;
        if (event.data.length > MAX_FRAME_CHARS && frame.t !== "folder_result") return;
        if (frame.t === "hello" && Array.isArray(frame.folders)) { channel.protocol = typeof frame.protocol === "number" && Number.isInteger(frame.protocol) && frame.protocol > 0 && frame.protocol < 100 ? frame.protocol : 1; channel.folders = [...new Set(frame.folders.filter(isFolderName))].slice(0, 50); reportComputer(who.computerId, { folders: channel.folders, ceiling: frame.ceiling, hubHost: local || frame.hub_host === true }); return; }
        const sessionId = typeof frame.session_id === "string" ? frame.session_id : "";
        // Only a session that runs on this computer, whoever's it is: a frame for any other session is ignored.
        const owner = db.select({ personId: codingSessions.personId, environmentId: codingSessions.environmentId }).from(codingSessions).where(eq(codingSessions.id, sessionId)).get();
        if (owner?.environmentId !== `cenv-${who.computerId}` || !getSessionRow(owner.personId, sessionId)) return;
        if (frame.t === "folder_result") return folderResult(who.computerId, frame);
        const reply = channel.runs.get(sessionId);
        if (frame.t === "event" && typeof frame.line === "string") reply?.({ t: "event", line: frame.line });
        else if (frame.t === "done" && typeof frame.exit === "number") reply?.({ t: "done", exit: frame.exit });
        else if (frame.t === "refused" && typeof frame.reason === "string" && frame.reason !== "stopped") reply?.({ t: "refused", reason: frame.reason });
        else if (frame.t === "stopped" || (frame.t === "refused" && frame.reason === "stopped")) {
          // The person pressed stop on the computer (possibly while it was offline).
          const person = db.select().from(people).where(eq(people.id, owner.personId)).get() as PersonRow | undefined;
          if (person) stopCodingSession(person, sessionId, { keepQueue: false });
        }
      },
      onClose() { end(); },
    };
  }),
);
