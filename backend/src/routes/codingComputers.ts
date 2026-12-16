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
import { audienceBand } from "@/lib/audience";
import {
  canPair, computerById, computerByKey, createPairingCode, dropChannel, isFolderName, listAllComputers, listOwnComputers, openChannel, pairComputer, PAIRING_REFUSAL,
  revokeComputer, SHUT_REASON, touchComputer, type Channel, type ShutCode,
} from "@/lib/codingComputers";
import { getSessionRow } from "@/lib/codingSessions";
import { codingKilled, stopCodingSession } from "@/lib/codingTurns";
import type { PersonRow } from "@/types";
import type { Context } from "hono";

export const codingComputersRoutes = apiRouter();
/** How often an idle channel reads its key again, so an expired or revoked key closes it within P5's five seconds. */
export const CHANNEL_RECHECK_MS = 4_000;
const MAX_FRAME_CHARS = 2_000_000;

async function transport(c: Context) {
  const refusal = transportRefusal(c);
  return refusal?.code === "public_address" && await tailnetServeAllows(c) ? null : refusal;
}

const Computer = z.object({ id: z.string(), name: z.string(), platform: z.string(), person_id: z.string(), created_at: z.string(), last_seen_at: z.string().nullable(), online: z.boolean(), folders: z.array(z.string()), set_up_by: z.string().nullable() });

const pairingR = createRoute({
  method: "post", path: "/pairing", tags: ["Code"], summary: "Make a one-time code to pair a computer to me (10 minutes, one live code)", middleware: [requireAuth] as const,
  responses: { 201: { content: { "application/json": { schema: z.object({ code: z.string(), expires_at: z.string() }) } }, description: "The code, shown once." }, ...errorResponses({ 401: "Not signed in", 403: "You may not pair a computer" }) },
});
codingComputersRoutes.openapi(pairingR, (c) => {
  const person = c.get("person");
  if (!canPair(person)) return c.json({ error: "You cannot pair a computer. Ask an admin to allow Coding with keys for you in Settings." }, 403);
  return c.json(createPairingCode(person), 201);
});

const pairR = createRoute({
  method: "post", path: "/pair", tags: ["Code"], summary: "A computer redeems a pairing code for its helper key (no session; home network only)",
  request: { body: { content: { "application/json": { schema: z.object({ code: z.string().min(1).max(32), name: z.string().trim().min(1).max(60), platform: z.literal("macos") }).strict() } } } },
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
  method: "get", path: "/", tags: ["Code"], summary: "My paired computers (an admin sees all)", middleware: [requireAuth] as const,
  responses: { 200: { content: { "application/json": { schema: z.array(Computer) } }, description: "Paired computers." }, ...errorResponses({ 401: "Not signed in" }) },
});
codingComputersRoutes.openapi(listR, (c) => {
  const person = c.get("person");
  return c.json(isOwnerOrAdmin(person) ? listAllComputers() : listOwnComputers(person.id), 200);
});

const revokeR = createRoute({
  method: "delete", path: "/{id}", tags: ["Code"], summary: "Unpair a computer: its key ends and its channel closes at once", middleware: [requireAuth] as const,
  request: { params: z.object({ id: z.string().regex(/^pc[a-z0-9]{6,}$/) }) },
  responses: { 200: { content: { "application/json": { schema: z.object({ ok: z.literal(true) }) } }, description: "Unpaired." }, ...errorResponses({ 401: "Not signed in", 404: "Not found" }) },
});
codingComputersRoutes.openapi(revokeR, (c) => {
  const person = c.get("person"); const { id } = c.req.valid("param");
  const row = computerById(id);
  if (!row || (row.personId !== person.id && !isOwnerOrAdmin(person)) || !revokeComputer(id)) return c.json({ error: "That computer is not paired. Reload the page to see the current list." }, 404);
  return c.json({ ok: true as const }, 200);
});

/** The one admission for the channel: the header is a live `helper` key of a paired computer. */
function helperOf(secret: string | undefined): { personId: string; computerId: string } | null {
  if (!secret) return null;
  const outcome = resolveApiKeyOutcome(secret, "helper");
  const computer = outcome.ok ? computerByKey(outcome.key.id) : null;
  return outcome.ok && computer && computer.personId === outcome.person.id ? { personId: computer.personId, computerId: computer.id } : null;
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
  const may = !!person && person.role !== "guest" && audienceBand(person) === "adult" && canPair(person) && !codingKilled() && (!away || getHouseholdSettingValue("coding.api.away") === true);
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
    const check = (): boolean => { const code = shut(); if (code !== null) channel?.close(code, SHUT_REASON[code]); return code === null; };
    const end = (): void => { if (recheck) clearInterval(recheck); if (channel) dropChannel(channel); channel = null; };
    return {
      onOpen(_event, ws) {
        const code = who ? shut() : 4401;
        if (!who || code !== null) { ws.close(code ?? 4401, SHUT_REASON[code ?? 4401]); return; }
        channel = { computerId: who.computerId, folders: [], gatewayUrl, shut, runs: new Map(),
          send: (frame) => ws.send(JSON.stringify(frame)),
          close: (code, reason) => { end(); ws.close(code, reason); } };
        openChannel(channel);
        recheck = setInterval(check, CHANNEL_RECHECK_MS);
      },
      onMessage(event) {
        if (!channel || !who) return;
        if (!check()) return;
        if (typeof event.data !== "string" || event.data.length > MAX_FRAME_CHARS) return;
        let frame: Record<string, unknown>;
        try { frame = JSON.parse(event.data) as Record<string, unknown>; } catch { return; }
        if (!frame || typeof frame !== "object") return;
        if (frame.t === "hello" && Array.isArray(frame.folders)) { channel.folders = [...new Set(frame.folders.filter(isFolderName))].slice(0, 50); touchComputer(who.computerId); return; }
        const sessionId = typeof frame.session_id === "string" ? frame.session_id : "";
        // Only a session of this person that runs on this computer: a frame for any other session is ignored.
        if (getSessionRow(who.personId, sessionId)?.environmentId !== `cenv-${who.computerId}`) return;
        const reply = channel.runs.get(sessionId);
        if (frame.t === "event" && typeof frame.line === "string") reply?.({ t: "event", line: frame.line });
        else if (frame.t === "done" && typeof frame.exit === "number") reply?.({ t: "done", exit: frame.exit });
        else if (frame.t === "refused" && typeof frame.reason === "string" && frame.reason !== "stopped") reply?.({ t: "refused", reason: frame.reason });
        else if (frame.t === "stopped" || (frame.t === "refused" && frame.reason === "stopped")) {
          // The person pressed stop on the computer (possibly while it was offline).
          const person = db.select().from(people).where(eq(people.id, who.personId)).get() as PersonRow | undefined;
          if (person) stopCodingSession(person, sessionId, { keepQueue: false });
        }
      },
      onClose() { end(); },
    };
  }),
);
