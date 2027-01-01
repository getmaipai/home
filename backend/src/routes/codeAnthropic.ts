// D3: the Claude API door at /code/v1/anthropic, for the Claude API worker's Pi in its sandbox and nothing else. Anthropic's Messages wire.
// A request passes only with the session's own key, for a claude-api session of that person with a turn running, while the person is still an adult
// the admin has turned the worker on for. Home adds the person's Anthropic key here, so it never enters the sandbox.
// The sandbox has no network of its own, so the body must not make Anthropic reach out for it: only tools the sandbox runs itself, no fetched URLs,
// no MCP servers, no containers. No log line or error carries a key or a word of the request.
import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import { requireApiKey, type ApiKeyDoor } from "@/middleware/auth";
import { API_KEY_REFUSAL } from "@/lib/apiKeys";
import { rateRefusal, transportRefusal } from "@/lib/codeGate";
import { apiKeyForRun } from "@/lib/codingAccounts";
import { anthropicRequest, claudeChoiceFor, noteClaudeApiCall, recordClaudeUsage } from "@/lib/codingClaudeApi";
import { outsidePolicyRefusal } from "@/lib/codingOutside";
import { getSessionRow } from "@/lib/codingSessions";
import { activeTurnOf } from "@/lib/codingTurns";
import { isOutsideAgentAudience } from "@/lib/audience";
import type { AppEnv } from "@/types";

export const codeAnthropicRoutes = new Hono<AppEnv>();

const MAX_BODY_BYTES = 8 * 1024 * 1024;
const MAX_TOKENS = 64_000;
const PASSED = ["messages", "system", "stop_sequences", "stream", "temperature", "top_p", "top_k", "thinking", "tool_choice", "tools", "max_tokens"] as const;

const refuse = (status: number, message: string): Response =>
  new Response(JSON.stringify({ type: "error", error: { type: status === 401 ? "authentication_error" : status === 429 ? "rate_limit_error" : status >= 500 ? "api_error" : "invalid_request_error", message } }),
    { status, headers: { "content-type": "application/json", "cache-control": "no-store" } });

const door: ApiKeyDoor = { xApiKey: true, refuse: (_c, reason) => refuse(reason === "invalid" ? 401 : 403, reason === "invalid" ? API_KEY_REFUSAL : "Coding is not available to you right now. Ask an admin to check your Coding access.") };

/** True when the value holds a block that Anthropic would fetch from somewhere: a `source` given by URL. */
function fetchesUrl(value: unknown, depth = 0): boolean {
  if (depth > 12 || !value || typeof value !== "object") return depth > 12;
  const source = (value as { source?: { type?: unknown } }).source;
  if (source && typeof source === "object" && source.type === "url") return true;
  // A tool call's `input` is the model's own free-form JSON, not a block Anthropic reads: it may nest deeply and stays in the history.
  const toolCall = (value as { type?: unknown }).type === "tool_use";
  return Object.entries(value as Record<string, unknown>).some(([k, v]) => !(toolCall && k === "input") && fetchesUrl(v, depth + 1));
}

/** The body Home sends on: known fields only, the session's model and effort. A string is the refusal. */
export function shapeClaudeBody(body: unknown, choice: { model: string; effort: string | null; maxTokens: number | null }, counting: boolean): Record<string, unknown> | string {
  if (!body || typeof body !== "object" || !Array.isArray((body as { messages?: unknown }).messages)) return "The request needs a messages list.";
  const given = body as Record<string, unknown>;
  const tools = given.tools;
  if (tools !== undefined && (!Array.isArray(tools) || tools.some((t) => !t || typeof t !== "object" || ((t as { type?: unknown }).type !== undefined && (t as { type?: unknown }).type !== "custom")))) return "Only the agent's own tools are allowed here. Tools that run at Anthropic are not.";
  if (fetchesUrl({ messages: given.messages, system: given.system })) return "Pictures and documents must be sent whole. Links for Anthropic to fetch are not allowed.";
  const out: Record<string, unknown> = { model: choice.model };
  for (const field of PASSED) if (given[field] !== undefined) out[field] = given[field];
  if (counting) { delete out.max_tokens; delete out.stream; delete out.temperature; delete out.top_p; delete out.top_k; delete out.stop_sequences; }
  else {
    const asked = typeof given.max_tokens === "number" && given.max_tokens > 0 ? given.max_tokens : 8_192;
    out.max_tokens = Math.floor(Math.min(asked, MAX_TOKENS, choice.maxTokens ?? MAX_TOKENS));
    if (choice.effort) out.output_config = { effort: choice.effort };
  }
  return out;
}

type Used = { model: string; input: number; output: number; cached: number };
const n = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) && v > 0 ? Math.floor(v) : 0);
function readUsage(used: Used, event: any): void {
  const message = event?.type === "message_start" ? event.message : event?.type === "message" ? event : null;
  if (message) {
    if (typeof message.model === "string") used.model = message.model;
    used.input = n(message.usage?.input_tokens) + n(message.usage?.cache_creation_input_tokens);
    used.cached = n(message.usage?.cache_read_input_tokens);
    used.output = n(message.usage?.output_tokens);
  } else if (event?.type === "message_delta" && event.usage) used.output = n(event.usage.output_tokens) || used.output;
}

/** Passes the answer through unchanged while reading its token counts, and reports them once, however the stream ends. */
function counted(source: ReadableStream<Uint8Array>, used: Used, done: () => void): ReadableStream<Uint8Array> {
  const reader = source.getReader(); const decoder = new TextDecoder(); let buffer = ""; let reported = false;
  const report = () => { if (!reported) { reported = true; done(); } };
  return new ReadableStream({
    async pull(controller) {
      try {
        const { value, done: ended } = await reader.read();
        if (ended) { report(); controller.close(); return; }
        buffer += decoder.decode(value, { stream: true });
        let at: number;
        while ((at = buffer.indexOf("\n")) >= 0) { const line = buffer.slice(0, at).trim(); buffer = buffer.slice(at + 1); if (line.startsWith("data:")) { try { readUsage(used, JSON.parse(line.slice(5))); } catch { /* a ping or a partial line */ } } }
        controller.enqueue(value);
      } catch (error) { report(); controller.error(error); }
    },
    cancel(reason) { report(); return reader.cancel(reason); },
  });
}

async function forward(c: Context<AppEnv>, counting: boolean): Promise<Response> {
  const person = c.get("person"); const key = c.get("apiKey");
  const limited = rateRefusal(key.id, key.requestsPerMinute);
  if (limited) return refuse(limited.status, limited.message);
  const row = key.sessionId ? getSessionRow(person.id, key.sessionId) : null;
  if (!row || row.deletedAt || row.worker !== "claude-api") return refuse(403, "This address serves a running Claude API session only.");
  if (!activeTurnOf(row.id)) return refuse(403, "That session has no message running, so nothing was sent to Anthropic.");
  if (!isOutsideAgentAudience(person)) return refuse(403, "Only adults can use an outside coding agent.");
  const policy = outsidePolicyRefusal(person.id, "claude-api", row.mode);
  if (policy) return refuse(403, policy);
  const choice = await claudeChoiceFor(person, row.id);
  if ("line" in choice) { noteClaudeApiCall(row.id, choice.status); return refuse(choice.status, choice.line); }
  const shaped = shapeClaudeBody(await c.req.json().catch(() => undefined), choice, counting);
  if (typeof shaped === "string") return refuse(400, shaped);
  const secret = apiKeyForRun(person, "anthropic");
  if (!secret) return refuse(401, "No Anthropic API key is saved. Add one in Settings, Account, Agent accounts.");
  const beta = c.req.header("anthropic-beta");
  let upstream: Response;
  try {
    upstream = await anthropicRequest(secret, counting ? "/v1/messages/count_tokens" : "/v1/messages",
      { method: "POST", body: JSON.stringify(shaped), signal: c.req.raw.signal, headers: { "content-type": "application/json", ...(beta && /^[A-Za-z0-9._,-]{1,300}$/.test(beta) ? { "anthropic-beta": beta } : {}) } });
  } catch {
    if (c.req.raw.signal.aborted) return new Response(null, { status: 499 });
    noteClaudeApiCall(row.id, 502);
    return refuse(502, "Anthropic did not answer. Check this home's internet connection, then try again.");
  }
  noteClaudeApiCall(row.id, upstream.status);
  const type = upstream.headers.get("content-type") ?? "application/json";
  const headers: Record<string, string> = { "content-type": type, "cache-control": "no-store" };
  const retry = upstream.headers.get("retry-after");
  if (retry) headers["retry-after"] = retry;
  if (!upstream.ok || !upstream.body) {
    await upstream.body?.cancel().catch(() => undefined);
    const message = upstream.status === 401 || upstream.status === 403 ? "Anthropic did not accept your API key." : upstream.status === 429 ? "Your Anthropic account is at its limit. Wait a little, then try again." : "Anthropic could not answer this request. Try again.";
    return refuse(upstream.status, message);
  }
  const used: Used = { model: choice.model, input: 0, output: 0, cached: 0 };
  const record = () => { if (!counting) recordClaudeUsage(person, row.id, row.parentSessionId, used); };
  if (type.includes("text/event-stream")) return new Response(counted(upstream.body, used, record), { status: 200, headers });
  const text = await upstream.text();
  try { readUsage(used, JSON.parse(text)); } catch { /* passed on as it came */ }
  record();
  return new Response(text, { status: 200, headers });
}

const gate = async (c: Context<AppEnv>, next: () => Promise<void>) => {
  const refusal = transportRefusal(c);
  if (refusal) return refuse(refusal.status, refusal.message);
  await next();
};
const limit = bodyLimit({ maxSize: MAX_BODY_BYTES, onError: () => refuse(413, "This conversation is too long to send. Start a new session.") });
codeAnthropicRoutes.post("/v1/messages", gate, requireApiKey("code", door), limit, (c) => forward(c, false));
codeAnthropicRoutes.post("/v1/messages/count_tokens", gate, requireApiKey("code", door), limit, (c) => forward(c, true));
codeAnthropicRoutes.all("/*", () => refuse(404, "Not found."));
