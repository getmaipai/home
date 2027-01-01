// D3: the Claude API worker (plan decision 17): Pi in the sandbox, paying per use with the person's own Anthropic key. The key stays on the hub.
// Pi's model file points at Home's own door (routes/codeAnthropic.ts) with the session's key; Home checks the session and adds the person's key there.
// Nothing here logs or returns a key. The model list is what Anthropic reports for that key; Home names no model.
import { apiKeyForRun, recordUsage } from "@/lib/codingAccounts";
import { workerChoiceOf } from "@/lib/codingSessions";
import { createPiAgent, type CodingPiDeps } from "@/lib/codingPi";
import type { CodingAgent, CodingTurnError } from "@/lib/codingTurns";
import type { PersonRow } from "@/types";

const ANTHROPIC = "https://api.anthropic.com";
let base = ANTHROPIC;
/** Tests and the dev preview point the worker at a stand-in Anthropic. Nothing else can move where a person's key is sent. */
export function __setAnthropicBaseForTests(url: string | null): void { base = url ?? ANTHROPIC; offers.clear(); }

export const ANTHROPIC_VERSION = "2023-06-01";
const OFFER_MS = 5 * 60_000;
const CONTEXT_TOKENS = 200_000;
const MAX_OUTPUT_TOKENS = 32_000;

export function anthropicRequest(key: string, path: string, init: RequestInit & { headers?: Record<string, string> } = {}): Promise<Response> {
  return fetch(`${base}${path}`, { ...init, redirect: "error", headers: { "anthropic-version": ANTHROPIC_VERSION, ...init.headers, "x-api-key": key } });
}

export type ClaudeModel = { id: string; name: string; efforts: string[]; maxTokens: number | null };
export type ClaudeOffer = { state: "ready" | "not_signed_in" | "not_responding"; line: string | null; models: ClaudeModel[] };
const NO_KEY = "No Anthropic API key is saved. Add one in Settings, Account, Agent accounts.";
const BAD_KEY = "Anthropic did not accept your API key. Copy it again from the Anthropic console and save it in Settings, Account, Agent accounts.";
const NO_ANSWER = "Anthropic did not answer. Check this home's internet connection, then try again.";
const offers = new Map<string, { at: number; hint: string; offer: ClaudeOffer }>();

const EFFORTS = ["low", "medium", "high", "xhigh", "max"] as const;
const effortsOf = (capabilities: unknown): string[] => {
  const effort = (capabilities as { effort?: Record<string, { supported?: unknown }> } | null | undefined)?.effort;
  return effort ? EFFORTS.filter((level) => effort[level]?.supported === true) : [];
};

/** The models this person's key can use, newest first as Anthropic lists them. A good answer is kept five minutes; a failure is asked again. */
export async function claudeOffer(person: PersonRow, fresh = false): Promise<ClaudeOffer> {
  const key = apiKeyForRun(person, "anthropic");
  if (!key) return { state: "not_signed_in", line: NO_KEY, models: [] };
  const hint = new Bun.CryptoHasher("sha256").update(key).digest("hex"); // tells a changed key apart without keeping it
  const held = offers.get(person.id);
  if (!fresh && held && held.hint === hint && Date.now() - held.at < OFFER_MS) return held.offer;
  let offer: ClaudeOffer;
  try {
    const res = await anthropicRequest(key, "/v1/models?limit=100", { signal: AbortSignal.timeout(10_000) });
    if (res.status === 401 || res.status === 403) offer = { state: "not_signed_in", line: BAD_KEY, models: [] };
    else if (!res.ok) offer = { state: "not_responding", line: NO_ANSWER, models: [] };
    else {
      const body = await res.json() as { data?: { id?: unknown; display_name?: unknown; capabilities?: unknown; max_tokens?: unknown }[] };
      const models = (body.data ?? []).flatMap((m): ClaudeModel[] => (typeof m.id === "string" && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,199}$/.test(m.id)
        ? [{ id: m.id, name: typeof m.display_name === "string" ? m.display_name.slice(0, 80) : m.id, efforts: effortsOf(m.capabilities), maxTokens: typeof m.max_tokens === "number" && m.max_tokens > 0 ? m.max_tokens : null }] : []));
      offer = models.length ? { state: "ready", line: null, models } : { state: "not_responding", line: NO_ANSWER, models: [] };
    }
  } catch { offer = { state: "not_responding", line: NO_ANSWER, models: [] }; }
  if (offer.state === "ready") offers.set(person.id, { at: Date.now(), hint, offer }); else offers.delete(person.id);
  return offer;
}

/** The model and effort a session's next request uses: the person's pick when Anthropic still lists it, else the first listed. */
export async function claudeChoiceFor(person: PersonRow, sessionId: string): Promise<{ model: string; effort: string | null; maxTokens: number | null } | { line: string; status: 401 | 502 }> {
  const offer = await claudeOffer(person);
  if (offer.state !== "ready") return { line: offer.line!, status: offer.state === "not_signed_in" ? 401 : 502 };
  const choice = workerChoiceOf(sessionId);
  const model = offer.models.find((m) => m.id === choice.model_id) ?? offer.models[0]!;
  return { model: model.id, effort: choice.effort && model.efforts.includes(choice.effort) ? choice.effort : null, maxTokens: model.maxTokens };
}

// Why the last request of a session was refused, so the turn says the true thing instead of "the agent stopped".
const trouble = new Map<string, CodingTurnError["reason"]>();
export function noteClaudeApiCall(sessionId: string, status: number): void {
  if (status < 400) trouble.delete(sessionId);
  else trouble.set(sessionId, status === 401 || status === 403 ? "api_key_refused" : status === 429 ? "api_limit" : "model_failed");
}
export const claudeApiTrouble = (sessionId: string): CodingTurnError["reason"] | null => trouble.get(sessionId) ?? null;
export const clearClaudeApiTrouble = (sessionId: string): void => { trouble.delete(sessionId); };

/** One request's tokens for the person's usage meter. No price is known to Home, so no cost is invented. */
export function recordClaudeUsage(person: PersonRow, sessionId: string, parentSessionId: string | null, used: { model: string; input: number; output: number; cached: number }): void {
  if (used.input + used.output + used.cached <= 0) return;
  recordUsage(person, { agent: "claude_api", worker: "claude-api", model: used.model, inputTokens: used.input, outputTokens: used.output, cachedTokens: used.cached, sessionId, parentSessionId });
}

export function createClaudeApiAgent(deps: CodingPiDeps): CodingAgent {
  return createPiAgent({ ...deps, outside: { contextTokens: CONTEXT_TOKENS, maxTokens: MAX_OUTPUT_TOKENS, trouble: claudeApiTrouble, clearTrouble: clearClaudeApiTrouble } });
}
