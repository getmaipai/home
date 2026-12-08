// CODE-API-01: the coding gateway at /code/v1 (design local-coding-2026-10-17 section 3.6). Anthropic Messages, OpenAI Responses and Chat
// Completions for the Stack's coding role, authenticated by a personal `code` key (lib/apiKeys.ts) and nothing else. Like routes/openai.ts it is a plain
// Hono router: the wires are Anthropic's and OpenAI's contracts, which a tool reads from their docs, not from ours.
//
// The gate chain, in order, on every request:
//   1. transport   HTTPS (plain http only from this machine); home-network source, or a tailnet source when coding.api.away is on; never a proxy or public URL
//   2. the key     bearer or x-api-key; valid, not expired or revoked, scope `code`            -> 401 (one refusal for every bad key)
//   3. the person  their controls read now: not a guest, Coding on, not paused, adult by default or a grant, a minor's grant allowing keys  -> 403 / 503
//   4. the door    coding.api.enabled                                                           -> 503
//   5. the rate    this key's requests a minute                                                 -> 429 + Retry-After
//   6. the body    a request this wire can use                                                  -> 400
//   7. the floor   the person's words, in                                                       -> 403 (crisis: offered, never blocked)
//   8. the day     tokens used today against the cap                                            -> 429 + Retry-After
//   9. streams     requests this person has running or waiting                                  -> 429 + Retry-After
//  10. the queue   a fair, per-person turn at the engine's slots                                -> waits, or 429 when full
//  11. the Stack   the coding role; sampling dropped, thinking clamped (a minor's off), a minor's topic block added
//  12. the floor   the engine's answer, out: text, reasoning and tool arguments; reasoning dropped for a minor; crisis resources added when due
// A failure at any step answers in the wire's own error shape with a sentence that says what went wrong and what to do. No log line or error body carries a
// key, a prompt, a name, a host or an address (rule 6a); the one event recorded is `coding.api_request` with a status class and a duration.
import { tailnetServeAllows } from "@/lib/tailnetNode";
import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import { requireApiKey, type ApiKeyDoor } from "@/middleware/auth";
import { API_KEY_REFUSAL, recheckCodeKey } from "@/lib/apiKeys";
import { getHouseholdSettingValue } from "@/lib/settings";
import { getStackClient } from "@/lib/stackEngine";
import { StackError } from "@/lib/stack/errors";
import { topicBlockFor } from "@/lib/topicPrompt";
import {
  codingQueue, dailyTokenRefusal, maxStreamsFor, rateRefusal, recordApiRequest, refreshCodingSlots, streamCounter, streamIdleMs, tokenLedger,
  transportRefusal, type GateRefusal, type Slot,
} from "@/lib/codeGate";
import { alertIfMinor, bandOf, codingFloor, crisisText, inputRefusalLine, outputRefusalLine } from "@/lib/codeSafety";
import {
  allRequestText, appendCrisis, CodeRequestError, errorBody, noteUsage, parseBody, personText, scanReply, shapeRequest, WIRE_PATH, wireOfPath,
  type CodeWire, type Usage,
} from "@/lib/codeWire";
import { gateStream } from "@/lib/codeStream";
import { sessionTierForKey } from "@/lib/codingSessions";
import { CODER_MODEL_BY_TIER, tierForPersonalKey } from "@/lib/codeGatewayTier";
import { getChatLease } from "@/lib/chatLeaseRuntime";
import { ensureSelfTest } from "@/lib/maxAutoSelfTest";
import { ensureCodingPiecesFresh, missingCodingPiece } from "@/lib/stackCodingPieces";
import type { AppEnv } from "@/types";

export const codeGatewayRoutes = new Hono<AppEnv>();

const PAUSED_RETRY_SECONDS = 300;
const MAX_BODY_BYTES = 8 * 1024 * 1024; // A long agent conversation is several hundred thousand tokens of text.

function refuse(c: Context, status: number, message: string, code: string, retryAfter?: number): Response {
  const headers: Record<string, string> = { "cache-control": "no-store" };
  if (retryAfter !== undefined) headers["retry-after"] = String(retryAfter);
  return new Response(JSON.stringify(errorBody(wireOfPath(c.req.path), status, message, code)), { status, headers: { ...headers, "content-type": "application/json" } });
}
const refusedBy = (c: Context, r: GateRefusal) => refuse(c, r.status, r.message, r.code, r.retryAfter);

const door: ApiKeyDoor = {
  xApiKey: true,
  refuse: (c, reason) => {
    switch (reason) {
      case "invalid": return refuse(c, 401, API_KEY_REFUSAL, "invalid_api_key");
      case "not_allowed": return refuse(c, 403, "Coding is not turned on for you. Ask an admin.", "coding_not_allowed");
      case "keys_off": return refuse(c, 403, "Your coding access does not include keys. Ask an admin to allow keys in your Coding access.", "keys_not_allowed");
      case "coding_off": return refuse(c, 503, "Coding is turned off in this home. Ask an admin to turn it on in Settings, Coding.", "coding_off", PAUSED_RETRY_SECONDS);
      case "piece_missing": return refuse(c, 503, missingCodingPiece() ?? "Coding is not fully installed. Ask an admin to install it in Settings, Coding.", "coding_piece_missing", PAUSED_RETRY_SECONDS);
      case "coding_paused": return refuse(c, 503, "Coding is paused by an admin. Try again later.", "coding_paused", PAUSED_RETRY_SECONDS);
    }
  },
};

const viaTransport = async (c: Context, next: () => Promise<void>) => {
  let refusal = transportRefusal(c);
  // Tailscale Serve (a proxy on this computer) is the one proxy that may carry a request, and only from a named device.
  if (refusal?.code === "public_address" && await tailnetServeAllows(c)) refusal = null;
  if (refusal) { recordApiRequest(refusal.status, Date.now()); return refusedBy(c, refusal); }
  await ensureCodingPiecesFresh();
  return next();
};
/** True when the Stack reports that a coding request is a lane of the chat engine (`shares_chat`); false when it reports none (an older Stack). A failed read is `null`: the request is refused as engine unavailable and never falls back to taking the Max lease, which during a Stack restart loaded the 177B (found 2026-12-08). Cached for 10 seconds. */
let sharesCache: { at: number; value: boolean } | null = null;
export function __resetCodingSharesChatForTests(): void { sharesCache = null; }
async function codingSharesChat(signal?: AbortSignal): Promise<boolean | null> {
  if (sharesCache && Date.now() - sharesCache.at < 10_000) return sharesCache.value;
  try {
    const client = getStackClient();
    if (!client.codingModels) return null;
    const served = (await client.codingModels({ signal })).data.find(m => m.role === undefined || m.role === "coding");
    const value = served?.shares_chat === true;
    sharesCache = { at: Date.now(), value };
    return value;
  } catch { return null; }
}
const leaseLine = (refusal: string): string => refusal === "max_window" ? "Max coding is not available in this time window. Use maipai-coder, or try again later."
  : refusal === "not_a_holder" ? "Your access does not include Max coding. Use the model name maipai-coder, or ask an admin."
  : refusal === "stack_busy" ? "Max coding is busy with someone else's work right now. Use maipai-coder, or try again in a minute."
  : refusal === "not_ready" ? "Max coding is not ready on this computer yet. An admin can finish its setup in Settings, Coding. Use maipai-coder meanwhile."
  : "Home could not switch to the big model just now. Use maipai-coder, or try again in a minute.";
const tooLarge = (c: Context) => refuse(c, 413, "This request is too large for the coding service. Start a new conversation or send less at once.", "request_too_large");

function apiDoorOff(c: Context): Response | null {
  return getHouseholdSettingValue("coding.api.enabled") === false
    ? refuse(c, 503, "The coding API is turned off in this home. Ask an admin to turn it on in Settings, Coding.", "api_off", PAUSED_RETRY_SECONDS) : null;
}

const UNEXPECTED = "Coding hit an unexpected problem. Try again; if it keeps happening, ask an admin to check the Status page.";
const ENGINE_DOWN = "Coding is starting or cannot start right now. Try again in a minute; if it keeps failing, ask an admin to check the Status page.";

function thinkingCeiling(): number {
  const v = getHouseholdSettingValue("coding.thinking_budget_ceiling");
  return typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : 2000;
}

/** The engine's non-2xx reply as the tool should see it. The Stack's 4xx (a bad request, an engine's context error) pass through as sent; its 5xx become one plain sentence. */
async function mapUpstreamFailure(c: Context, res: { status: number; body: ReadableStream<Uint8Array> | null }): Promise<Response> {
  const status = res.status;
  if (status >= 400 && status < 500 && status !== 404 && status !== 408 && status !== 429) {
    const text = res.body ? (await new Response(res.body).text().catch(() => "")).slice(0, 64 * 1024) : "";
    return new Response(text || JSON.stringify(errorBody(wireOfPath(c.req.path), status, "The coding engine could not use this request.", "engine_rejected")), { status, headers: { "content-type": "application/json", "cache-control": "no-store" } });
  }
  await res.body?.cancel().catch(() => {});
  if (status === 404 || status === 501) return refuse(c, 501, "The coding engine on this computer does not serve this endpoint. Use /code/v1/chat/completions instead, or ask an admin to update the coding engine.", "wire_not_served");
  if (status === 499) return new Response(null, { status: 499 });
  if (status === 429) return refuse(c, 429, "Coding is busy with other requests. Try again in a minute.", "engine_busy", 30);
  if (status === 503 || status === 504) return refuse(c, 503, ENGINE_DOWN, "engine_unavailable", 30);
  return refuse(c, 502, "The coding engine did not answer properly. Send the request again.", "engine_error");
}

async function proxy(c: Context<AppEnv>, wire: CodeWire): Promise<Response> {
  const started = Date.now();
  const person = c.get("person");
  const key = c.get("apiKey");
  const answer = (res: Response) => { recordApiRequest(res.status, started); return res; };
  let endStream: (() => void) | null = null;
  let slot: Slot | null = null;
  let endLease: (() => void) | null = null;
  const letGo = () => { slot?.release(); slot = null; endStream?.(); endStream = null; endLease?.(); endLease = null; };
  try {
    const off = apiDoorOff(c);
    if (off) return answer(off);
    const limited = rateRefusal(key.id, key.requestsPerMinute);
    if (limited) return answer(refusedBy(c, limited));

    // A per-session key (Code app): the session's stored, clamped tier picks the model slot. The tool's own words never raise it.
    let sessionTier: string | null = null;
    if (key.sessionId) {
      const resolved = sessionTierForKey(person.id, key.sessionId, key.keyTier ?? "standard");
      if (!resolved.ok) return answer(refuse(c, resolved.status, resolved.message, resolved.code));
      sessionTier = resolved.tier;
    }
    let body;
    try { body = parseBody(wire, await c.req.json().catch(() => undefined)); }
    catch (error) { if (error instanceof CodeRequestError) return answer(refuse(c, 400, error.message, "invalid_request")); throw error; }

    // A personal key (the tmux OpenCode, Claude Code, any tool) picks Standard, Boost or Max by the model name; a grant is required and Max takes the lease below.
    if (!key.sessionId && wire !== "count_tokens") {
      const asked = tierForPersonalKey(person, (body as { model?: unknown }).model);
      if (!asked.ok) return answer(refuse(c, asked.status, asked.message, asked.code));
      sessionTier = asked.tier === "standard" ? null : asked.tier;
    }

    const band = bandOf(person);
    const minor = band !== "adult";
    let crisis = false;
    const counts = wire !== "count_tokens";
    if (counts) {
      // A child or teen has every string of the request read (all messages, tool results, documents, the system field, an assistant prefill);
      // an adult's newest words are read, because their earlier turns were read when they were new.
      const text = minor ? allRequestText(wire, body) : personText(wire, body);
      if (text.trim()) {
        const verdict = codingFloor(text, band, "in");
        alertIfMinor(person, verdict.result);
        if (verdict.action === "refuse") return answer(refuse(c, 403, inputRefusalLine(band), "safety_refused"));
        crisis = verdict.crisis;
      }
    }
    let shaped;
    try { shaped = shapeRequest(wire, body, { ceiling: thinkingCeiling(), minor, topicBlock: minor ? topicBlockFor(band, person.id) : "" }); }
    catch (error) { if (error instanceof CodeRequestError) return answer(refuse(c, 400, error.message, "invalid_request")); throw error; }

    if (counts) {
      const day = dailyTokenRefusal(person);
      if (day) return answer(refusedBy(c, day));
      endStream = streamCounter.begin(person.id, maxStreamsFor(person));
      if (!endStream) return answer(refuse(c, 429, "You already have as many coding requests running as your access allows. Wait for one to finish, then try again.", "too_many_streams", 5));
      // CODER-ON-CHAT-01: when the Stack serves coding as one more lane of the resident chat engine (Qwen4), Max is just that lane: no lease, no swap to the big model.
      const shares = !key.sessionId && sessionTier === "max" ? await codingSharesChat(c.req.raw.signal) : false;
      if (shares === null) { letGo(); return answer(refuse(c, 503, ENGINE_DOWN, "engine_unavailable", 30)); }
      if (!key.sessionId && sessionTier === "max" && !shares) {
        const lease = getChatLease();
        let held = await lease.acquire(person, { category: "coding" });
        // The only missing step may be the quick Max self-test: Home runs it, as the Max chat switch does, then asks once more.
        if (!held.ok && held.refusal === "not_ready" && (await ensureSelfTest())) held = await lease.acquire(person, { category: "coding" });
        if (!held.ok) { letGo(); return answer(refuse(c, held.refusal === "not_a_holder" ? 403 : held.refusal === "stack_busy" || held.refusal === "max_window" ? 429 : 503, leaseLine(held.refusal), "max_unavailable", 30)); }
        lease.requestStarted(person.id);
        endLease = () => lease.requestEnded(person.id);
      }
      await refreshCodingSlots();
      const got = await codingQueue.acquire(person.id, c.req.raw.signal);
      if (got === "aborted") { letGo(); return answer(new Response(null, { status: 499 })); }
      if (got === "full" || got === "timeout") { letGo(); return answer(refuse(c, 429, "Coding is busy with other people's requests. Try again in a minute.", "queue_full", 30)); }
      slot = got;
      // The wait may have been long: a pause, a revoked key, a removed grant or a changed role now stops the request before it reaches the engine.
      const again = recheckCodeKey(key.id, person.role);
      if (again !== "ok") { letGo(); return answer(door.refuse!(c, again)); }
    }

    const client = getStackClient();
    if (!client.codingWire) { letGo(); return answer(refuse(c, 503, ENGINE_DOWN, "engine_unavailable", 30)); }
    let upstream;
    try { upstream = await client.codingWire(WIRE_PATH[wire], shaped, { signal: c.req.raw.signal, ...(sessionTier ? { headers: { "x-maipai-coding-tier": sessionTier } } : {}) }); }
    catch (error) {
      letGo();
      if (c.req.raw.signal.aborted) return answer(new Response(null, { status: 499 }));
      return answer(error instanceof StackError ? refuse(c, 503, ENGINE_DOWN, "engine_unavailable", 30) : refuse(c, 502, UNEXPECTED, "gateway_error"));
    }
    if (upstream.status < 200 || upstream.status >= 300 || !upstream.body) { letGo(); return answer(await mapUpstreamFailure(c, upstream)); }

    // The daily cap counts the engine's own usage; when it reports none, bytes divided by four stand in, and the input is counted even if the stream breaks.
    // A request is admitted by what was used before it, so the cap can be overshot by one request.
    const estimatedInput = Math.ceil(JSON.stringify(shaped).length / 4);
    const settle = (usage: Usage, outputChars: number) => { tokenLedger.add(person.id, (usage.input > 0 ? usage.input : estimatedInput) + (usage.output > 0 ? usage.output : Math.ceil(outputChars / 4))); letGo(); };
    const wantsStream = counts && body.stream === true && (upstream.headers.get("content-type") ?? "").includes("text/event-stream");
    if (wantsStream) {
      const stream = gateStream(upstream.body, {
        wire, band, crisis, idleMs: streamIdleMs(),
        onFinish: ({ usage, outcome, outputChars }) => { settle(usage, outputChars); recordApiRequest(outcome === "ok" ? 200 : outcome === "refused" ? 403 : outcome === "cancelled" ? 499 : 502, started); },
      });
      return new Response(stream, { status: 200, headers: { "content-type": "text/event-stream", "cache-control": "no-cache, no-store", "x-accel-buffering": "no" } });
    }

    let reply: Record<string, unknown>;
    try {
      const parsed: unknown = JSON.parse(await new Response(upstream.body).text());
      if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("not an object");
      reply = parsed as Record<string, unknown>;
    } catch { letGo(); return answer(refuse(c, 502, "The coding engine did not answer properly. Send the request again.", "engine_error")); }
    const usage: Usage = { input: 0, output: 0 };
    noteUsage(usage, reply);
    const replyScan = scanReply(wire, reply, minor);
    settle(usage, replyScan.scan.text.length + replyScan.scan.args.length);
    if (wire === "count_tokens") return answer(new Response(JSON.stringify(reply), { status: 200, headers: { "content-type": "application/json", "cache-control": "no-store" } }));
    const { scan, reply: scrubbed } = replyScan;
    const out = codingFloor([minor ? "" : scan.reasoning, scan.text, scan.args].filter(Boolean).join("\n"), band, "out");
    if (out.action === "refuse") return answer(refuse(c, 403, outputRefusalLine(band), "safety_refused"));
    const final = crisis || out.crisis ? appendCrisis(wire, scrubbed, crisisText()) : scrubbed;
    return answer(new Response(JSON.stringify(final), { status: 200, headers: { "content-type": "application/json", "cache-control": "no-store" } }));
  } catch {
    // Never echo or log the error: its text could carry part of the request.
    letGo();
    return answer(refuse(c, 500, UNEXPECTED, "gateway_error"));
  }
}

const limit = bodyLimit({ maxSize: MAX_BODY_BYTES, onError: tooLarge });
for (const [path, wire] of [["/messages", "messages"], ["/messages/count_tokens", "count_tokens"], ["/responses", "responses"], ["/chat/completions", "chat"]] as const) {
  codeGatewayRoutes.post(path, viaTransport, requireApiKey("code", door), limit, (c) => proxy(c, wire));
}

codeGatewayRoutes.get("/models", viaTransport, requireApiKey("code", door), async (c) => {
  const started = Date.now();
  const answer = (res: Response) => { recordApiRequest(res.status, started); return res; };
  const off = apiDoorOff(c);
  if (off) return answer(off);
  const limited = rateRefusal(c.get("apiKey").id, c.get("apiKey").requestsPerMinute);
  if (limited) return answer(refusedBy(c, limited));
  try {
    const client = getStackClient();
    if (!client.codingModels) return answer(refuse(c, 503, ENGINE_DOWN, "engine_unavailable", 30));
    const served = (await client.codingModels({ signal: c.req.raw.signal })).data.find(m => m.role === undefined || m.role === "coding");
    const entry = (id: string) => ({ id, object: "model", created: 0, owned_by: "maipai-home", ...(served?.context_length ? { context_length: served.context_length } : {}) });
    const data = served ? [entry(CODER_MODEL_BY_TIER.standard), entry(CODER_MODEL_BY_TIER.boost), entry(CODER_MODEL_BY_TIER.max), ...(served.id !== "maipai-coder" ? [entry(served.id)] : [])] : [];
    return answer(new Response(JSON.stringify({ object: "list", data }), { status: 200, headers: { "content-type": "application/json", "cache-control": "no-store" } }));
  } catch (error) {
    return answer(error instanceof StackError ? refuse(c, 503, ENGINE_DOWN, "engine_unavailable", 30) : refuse(c, 500, UNEXPECTED, "gateway_error"));
  }
});
