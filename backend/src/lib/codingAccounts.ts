// P2-T6: a person's Code accounts. Two kinds of credential, kept apart (plan decisions 17 and 20):
//  - an API key (Anthropic, OpenAI) the person enters in Home, stored with the household secrets path and handed to a run on the server only;
//  - "use the login on this computer" for Claude Code and Codex: Home only asks the installed program whether it is signed in and keeps the yes or no.
//    It never reads, copies or stores the program's token, and it never offers a Claude sign-in of its own.
// Children, teens and child-controlled guests never have or use either kind, checked on every read and write, not only when a key is saved.
// Usage (tokens and cost per worker and session, rolled up to a parent session) is stored per person. The last limit reading per person and
// program is stored with its time, and read back as absent when the agent did not report it, it is over 24 hours old or it has reset, so the screen hides the meter instead of guessing.
import { setStoredLimits } from "@/lib/codingCodexReading";
import { and, eq, gte, lte } from "drizzle-orm";
import { db } from "@/db";
import { personAgentEnv } from "@/lib/codingPersonHome";
import { codingCredentials, codingLimitReadings, codingUsage, people } from "@/db/schema";
import { isOutsideAgentAudience } from "@/lib/audience";
import { mayUse } from "@/lib/filter/pass";
import { getHouseholdSettingValue } from "@/lib/settings";
import { decryptSecret, encryptSecret } from "@/lib/secrets";
import { redactCredentials } from "@/lib/codingRedact";
import { nextHlc } from "@/lib/hlc";
import { CodingCredential } from "@maipai/spec/gen/ts/coding-credential.js";
import { CodingUsage } from "@maipai/spec/gen/ts/coding-usage.js";
import type { PersonRow } from "@/types";
import { codingProgramPath } from "@/lib/codingAgentInstall";

export const PROVIDERS = ["anthropic", "openai"] as const;
export type Provider = (typeof PROVIDERS)[number];
export const LOGIN_AGENTS = ["claude_code", "codex"] as const;
export type LoginAgent = (typeof LOGIN_AGENTS)[number];
export type UsageAgent = "claude_code" | "codex" | "claude_api" | "openai_api" | "local";
const EXTERNAL = new Set<UsageAgent>(["claude_code", "codex", "claude_api", "openai_api"]);
const KEY_SHAPE: Record<Provider, RegExp> = { anthropic: /^sk-ant-[A-Za-z0-9_-]{20,300}$/, openai: /^sk-(?!ant-)[A-Za-z0-9_-]{20,300}$/ };
const AGENT_OF_PROVIDER: Record<Provider, "claude_api" | "openai_api"> = { anthropic: "claude_api", openai: "openai_api" };

/** Only an adult may have or use an external credential. Read from the stored person each time, so a role change takes effect at once. */
export function mayHaveExternalCredential(person: Pick<PersonRow, "id" | "role" | "controls">): boolean {
  const fresh = db.select().from(people).where(eq(people.id, person.id)).get();
  if (fresh && !isOutsideAgentAudience(fresh)) return false;
  return isOutsideAgentAudience(person);
}
/** Who may open the Agent accounts page and connect their own Claude Code or Codex account: an adult allowed to code. No API key or local model needed. */
export function mayConnectAgents(person: PersonRow): boolean {
  return !person.deletedAt && person.enabled && !person.memorializedAt && mayHaveExternalCredential(person)
    && getHouseholdSettingValue("coding.enabled") === true && mayUse(person, "code");
}
const newId = (prefix: string) => `${prefix}-${crypto.randomUUID().replace(/-/g, "").slice(0, 12)}`;

// ---- API keys -------------------------------------------------------------------------------------------------------------------------------
export type SetKeyResult = { ok: true; hint: string } | { ok: false; reason: "not_allowed" | "bad_key"; message: string };
const NOT_ALLOWED = "Coding with Claude or OpenAI accounts is for adults. Ask the person who manages Home.";
const BAD_KEY: Record<Provider, string> = {
  anthropic: "That does not look like an Anthropic API key. Copy it again from the Anthropic console; it starts with sk-ant-.",
  openai: "That does not look like an OpenAI API key. Copy it again from the OpenAI dashboard; it starts with sk-.",
};
const hintFor = (key: string) => `${/^sk-(ant-|proj-)?/.exec(key)?.[0] ?? "sk-"}... (${key.length} characters)`;

export function setApiKey(person: PersonRow, provider: Provider, rawKey: string): SetKeyResult {
  if (!mayHaveExternalCredential(person)) return { ok: false, reason: "not_allowed", message: NOT_ALLOWED };
  const key = rawKey.trim();
  if (!KEY_SHAPE[provider].test(key)) return { ok: false, reason: "bad_key", message: BAD_KEY[provider] };
  const at = new Date().toISOString(); const hint = hintFor(key);
  const secretEncrypted = encryptSecret(key);
  const provenance = "Entered by the person in Home";
  db.insert(codingCredentials).values({ id: newId("ccred"), personId: person.id, provider, kind: "api-key", state: "ready", secretEncrypted, hint, provenance, createdAt: at, updatedAt: at, hlc: nextHlc() })
    .onConflictDoUpdate({ target: [codingCredentials.personId, codingCredentials.provider], set: { secretEncrypted, hint, state: "ready", provenance, updatedAt: at, hlc: nextHlc() } }).run();
  const saved = db.select().from(codingCredentials).where(and(eq(codingCredentials.personId, person.id), eq(codingCredentials.provider, provider))).get()!;
  toSpecCredential(saved);
  return { ok: true, hint };
}
export function clearApiKey(person: Pick<PersonRow, "id">, provider: Provider): void {
  db.delete(codingCredentials).where(and(eq(codingCredentials.personId, person.id), eq(codingCredentials.provider, provider))).run();
}
/** The key for a run, for the server's own use only (never an API response). Null for anyone who may not have one and for a person with none. */
export function apiKeyForRun(person: PersonRow, provider: Provider): string | null {
  if (!mayHaveExternalCredential(person)) return null;
  const row = db.select().from(codingCredentials).where(and(eq(codingCredentials.personId, person.id), eq(codingCredentials.provider, provider))).get();
  if (!row) return null;
  try { return decryptSecret(row.secretEncrypted); } catch { return null; }
}

// ---- Logins on this computer ----------------------------------------------------------------------------------------------------------------
export type LoginState = "ready" | "not_set_up" | "not_installed" | "not_checked";
export type ProbeResult = { ran: boolean; exit: number | null; out: string; timedOut?: boolean };
/** The program is asked inside one person's own config home (`env`), never the operator's. */
type Probe = (program: LoginAgent, env: Record<string, string>) => Promise<ProbeResult>;
const PROBE_ARGS: Record<LoginAgent, string[]> = { claude_code: ["claude", "auth", "status"], codex: ["codex", "login", "status"] };
const PROBE_MS = 5_000;
const realProbe: Probe = async (program, personEnv) => {
  const [cmd, ...args] = PROBE_ARGS[program];
  const home = process.env.HOME ?? "";
  const path = [process.env.PATH ?? "", `${home}/.local/bin`, "/opt/homebrew/bin", "/usr/local/bin"].join(":");
  const bin = codingProgramPath(cmd!, { path });
  if (!bin) return { ran: false, exit: null, out: "" };
  try {
    // The program gets a bare environment: no Home secrets, no keys, and the person's own config home instead of the operator's. A person with no login there reads as not signed in.
    const proc = Bun.spawn([bin, ...args], { env: { PATH: path, NO_COLOR: "1", ...personEnv }, stdin: "ignore", stdout: "pipe", stderr: "pipe" });
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; proc.kill(); }, PROBE_MS);
    const [out, exit] = await Promise.all([new Response(proc.stdout).text(), proc.exited]);
    clearTimeout(timer);
    return { ran: true, exit, out: out.slice(0, 4_000), ...(timedOut ? { timedOut: true } : {}) };
  } catch { return { ran: false, exit: null, out: "" }; }
};
let probe: Probe = realProbe;
export function __setLoginProbeForTests(p: Probe | null): void { probe = p ?? realProbe; loginCache.clear(); }
/** A login belongs to one person's own config home, never to the computer's user: the state is cached per person and program. */
const loginCache = new Map<string, { state: LoginState; at: number }>();
const loginKey = (personId: string, agent: LoginAgent): string => `${personId}:${agent}`;
/** Connected or not for one person and program, from the last check (never probes). Admin overview only. */
export const cachedLoginState = (personId: string, agent: LoginAgent): LoginState => loginCache.get(loginKey(personId, agent))?.state ?? "not_checked";
export function forgetLoginState(personId: string, agent: LoginAgent): void { loginCache.delete(loginKey(personId, agent)); }
const LOGIN_CACHE_MS = 30_000;

/** Reduces a probe to one state. Only a yes or no is read; every other byte of the output is dropped here and never leaves this function. */
function loginStateOf(r: ProbeResult): LoginState {
  if (!r.ran) return "not_installed";
  if (r.timedOut) return "not_checked";
  if (r.exit !== 0) return "not_set_up";
  try {
    const j = JSON.parse(r.out) as { loggedIn?: unknown };
    if (j && typeof j === "object" && "loggedIn" in j) return j.loggedIn === true ? "ready" : "not_set_up";
  } catch { /* plain text answer */ }
  return /not\s+logged\s+in|not\s+signed\s+in/i.test(r.out) ? "not_set_up" : "ready";
}
/** One fresh yes or no for a person and program, read inside that person's own config home (used when a sign-in attempt ends). Only the yes or no leaves. */
export async function loginReadyFor(personId: string, agent: LoginAgent): Promise<boolean> {
  const state = loginStateOf(await probe(agent, personAgentEnv(personId)));
  loginCache.set(loginKey(personId, agent), { state, at: Date.now() });
  return state === "ready";
}
export type AgentStatus = { id: "claude_code" | "codex" | "claude_api" | "openai_api"; kind: "login" | "api_key"; state: LoginState; hint?: string };
export async function detectLogin(person: PersonRow, agent: LoginAgent, opts: { fresh?: boolean } = {}): Promise<AgentStatus> {
  if (!mayHaveExternalCredential(person)) throw new Error(NOT_ALLOWED);
  const key = loginKey(person.id, agent); const hit = loginCache.get(key);
  if (hit && !opts.fresh && Date.now() - hit.at < LOGIN_CACHE_MS) return { id: agent, kind: "login", state: hit.state };
  const state = loginStateOf(await probe(agent, personAgentEnv(person.id)));
  loginCache.set(key, { state, at: Date.now() });
  return { id: agent, kind: "login", state };
}

export type CredentialStatus = { allowed: boolean; agents: AgentStatus[] };
/** What the Accounts screen shows: ready or not for each agent, a public hint for a key, never a value. Login states come from the last check. */
export function credentialStatus(person: PersonRow): CredentialStatus {
  if (!mayHaveExternalCredential(person)) return { allowed: false, agents: [] };
  const rows = db.select().from(codingCredentials).where(eq(codingCredentials.personId, person.id)).all();
  const login = (id: LoginAgent): AgentStatus => ({ id, kind: "login", state: loginCache.get(loginKey(person.id, id))?.state ?? "not_checked" });
  const key = (p: Provider): AgentStatus => {
    const row = rows.find((r) => r.provider === p);
    return row ? { id: AGENT_OF_PROVIDER[p], kind: "api_key", state: "ready", hint: row.hint } : { id: AGENT_OF_PROVIDER[p], kind: "api_key", state: "not_set_up" };
  };
  return { allowed: true, agents: [login("claude_code"), login("codex"), key("anthropic"), key("openai")] };
}

// ---- Usage ----------------------------------------------------------------------------------------------------------------------------------
export type UsageWorker = "local" | "claude-code" | "codex" | "claude-api";
const WORKERS = new Set<string>(["local", "claude-code", "codex", "claude-api"]);
const MODEL_SHAPE = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,199}$/;
export type UsageInput = { agent: UsageAgent; model: string; inputTokens: number; outputTokens: number; cachedTokens?: number; costUsd?: number | null; sessionId: string; parentSessionId?: string | null; worker: UsageWorker; at?: string };
export type RecordUsageResult = { ok: true; id: string } | { ok: false; reason: "not_allowed" | "invalid"; message: string };
const SESSION_ID = /^csess-[a-z0-9]{6,}$/;
const AGENTS = new Set<string>(["claude_code", "codex", "claude_api", "openai_api", "local"]);
const count = (n: unknown): n is number => typeof n === "number" && Number.isInteger(n) && n >= 0 && n <= 1e12;

export function recordUsage(person: PersonRow, u: UsageInput): RecordUsageResult {
  if (!AGENTS.has(u.agent)) return { ok: false, reason: "invalid", message: "Unknown agent." };
  if (EXTERNAL.has(u.agent) && !mayHaveExternalCredential(person)) return { ok: false, reason: "not_allowed", message: NOT_ALLOWED };
  const cached = u.cachedTokens ?? 0;
  if (!count(u.inputTokens) || !count(u.outputTokens) || !count(cached)) return { ok: false, reason: "invalid", message: "Token counts must be whole numbers, zero or more." };
  if (u.costUsd != null && !(typeof u.costUsd === "number" && Number.isFinite(u.costUsd) && u.costUsd >= 0 && u.costUsd < 1e6)) return { ok: false, reason: "invalid", message: "Cost must be zero or more." };
  if (!SESSION_ID.test(u.sessionId) || (u.parentSessionId != null && !SESSION_ID.test(u.parentSessionId))) return { ok: false, reason: "invalid", message: "Not a session id." };
  if (u.at !== undefined && !(Number.isFinite(Date.parse(u.at)) && /^\d{4}-\d\d-\d\dT/.test(u.at))) return { ok: false, reason: "invalid", message: "Time must be an ISO date and time." };
  if (!WORKERS.has(u.worker)) return { ok: false, reason: "invalid", message: "Unknown worker." };
  const model = u.model.trim();
  if (!MODEL_SHAPE.test(model) || redactCredentials(model).found > 0) return { ok: false, reason: "invalid", message: "Not a model name." };
  const id = newId("cuse");
  const row = {
    id, personId: person.id, sessionId: u.sessionId, parentSessionId: u.parentSessionId ?? null, worker: u.worker, agent: u.agent, model,
    inputTokens: u.inputTokens, outputTokens: u.outputTokens, cachedTokens: cached, costUsd: u.costUsd ?? null, at: u.at ? new Date(u.at).toISOString() : new Date().toISOString(), provenance: `Reported by the ${u.agent} agent`, hlc: nextHlc(),
  };
  toSpecUsage(row); // the pinned spec shape is the gate: a row it would refuse is never stored
  db.insert(codingUsage).values(row).run();
  return { ok: true, id };
}

/** The spec record (coding-usage) for a stored row. */
export function toSpecUsage(r: typeof codingUsage.$inferSelect): CodingUsage {
  return CodingUsage.parse({ id: r.id, person_id: r.personId, session_id: r.sessionId, parent_session_id: r.parentSessionId, worker: r.worker, agent: r.agent, model: r.model,
    input_tokens: r.inputTokens, output_tokens: r.outputTokens, cached_tokens: r.cachedTokens, cost_usd: r.costUsd, at: r.at, provenance: r.provenance, hlc: r.hlc });
}
/** The spec record (coding-credential) for a stored key. It carries no secret. */
export function toSpecCredential(r: typeof codingCredentials.$inferSelect): CodingCredential {
  return CodingCredential.parse({ id: r.id, person_id: r.personId, kind: r.kind, provider: r.provider, state: r.state, hint: r.hint, created_at: r.createdAt, updated_at: r.updatedAt, provenance: r.provenance, hlc: r.hlc });
}

type Sum = { input_tokens: number; output_tokens: number; cached_tokens: number; cost_usd: number | null };
const zero = (): Sum => ({ input_tokens: 0, output_tokens: 0, cached_tokens: 0, cost_usd: null });
function add(into: Sum, r: { agent?: string; inputTokens: number; outputTokens: number; cachedTokens: number; costUsd: number | null }): void {
  into.input_tokens += r.inputTokens; into.output_tokens += r.outputTokens; into.cached_tokens += r.cachedTokens;
  // R6: the local coder runs on this home's own model, so a cost reported for it is never shown.
  if (r.costUsd != null && r.agent !== "local") into.cost_usd = (into.cost_usd ?? 0) + r.costUsd;
}
const plus = (a: Sum, b: Sum): Sum => ({ input_tokens: a.input_tokens + b.input_tokens, output_tokens: a.output_tokens + b.output_tokens, cached_tokens: a.cached_tokens + b.cached_tokens, cost_usd: a.cost_usd == null && b.cost_usd == null ? null : (a.cost_usd ?? 0) + (b.cost_usd ?? 0) });
export type UsageSummary = {
  totals: Sum; agents: Array<{ agent: string } & Sum>; workers: Array<{ worker: string; agent: string } & Sum>;
  sessions: Array<{ session_id: string; parent_session_id: string | null; own: Sum; with_children: Sum }>;
};
export function usageSummary(person: Pick<PersonRow, "id">, range: { from?: string; to?: string }): UsageSummary {
  const where = [eq(codingUsage.personId, person.id)];
  if (range.from) where.push(gte(codingUsage.at, range.from));
  if (range.to) where.push(lte(codingUsage.at, range.to));
  const rows = db.select().from(codingUsage).where(and(...where)).all();
  const totals = zero(); const agents = new Map<string, Sum>(); const workers = new Map<string, { worker: string; agent: string } & Sum>(); const own = new Map<string, Sum>(); const parentOf = new Map<string, string | null>();
  for (const r of rows) {
    add(totals, r);
    add(agents.get(r.agent) ?? agents.set(r.agent, zero()).get(r.agent)!, r);
    const wk = `${r.agent}\u0000${r.worker}`;
    add(workers.get(wk) ?? workers.set(wk, { worker: r.worker, agent: r.agent, ...zero() }).get(wk)!, r);
    add(own.get(r.sessionId) ?? own.set(r.sessionId, zero()).get(r.sessionId)!, r);
    if (r.parentSessionId && !parentOf.get(r.sessionId)) parentOf.set(r.sessionId, r.parentSessionId); else if (!parentOf.has(r.sessionId)) parentOf.set(r.sessionId, null);
  }
  for (const p of parentOf.values()) if (p && !own.has(p)) { own.set(p, zero()); parentOf.set(p, null); }
  const rolled = new Map<string, Sum>([...own].map(([k, v]) => [k, { ...v }]));
  for (const [sid, s] of own) { // each session's own use is added to every ancestor (cycle-safe)
    const seen = new Set([sid]); let up = parentOf.get(sid) ?? null;
    while (up && !seen.has(up)) { seen.add(up); rolled.set(up, plus(rolled.get(up)!, s)); up = parentOf.get(up) ?? null; }
  }
  return {
    totals,
    agents: [...agents].map(([agent, s]) => ({ agent, ...s })),
    workers: [...workers.values()],
    sessions: [...own].map(([session_id, o]) => ({ session_id, parent_session_id: parentOf.get(session_id) ?? null, own: o, with_children: rolled.get(session_id)! })),
  };
}

// ---- Limits ---------------------------------------------------------------------------------------------------------------------------------
export type LimitWindow = { used_percent: number; resets_at: string | null };
export type ClaudeLimits = { five_hour: LimitWindow | null; seven_day: LimitWindow | null };
export type CodexLimits = { windows: Array<{ used_percent: number; window_minutes: number | null; resets_at: string | null }> };
export type Limits = { claude_code: ClaudeLimits | null; codex: CodexLimits | null };
const LIMIT_TTL_MS = 24 * 3_600_000;
const pct = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) && v >= 0 && v <= 1000 ? v : null);
const rec = (v: unknown): Record<string, unknown> | null => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null);
const iso = (secs: unknown): string | null => (typeof secs === "number" && Number.isFinite(secs) && secs > 0 ? new Date(secs * 1000).toISOString() : null);
/** A Claude window carries its own time: a reading that names one window does not renew the other. */
type TimedWindow = LimitWindow & { at: string };
const fresh = (at: string): boolean => Date.now() - Date.parse(at) <= LIMIT_TTL_MS;
const unreset = (w: LimitWindow): boolean => !w.resets_at || Date.parse(w.resets_at) > Date.now();

const readingRow = (personId: string, agent: LoginAgent) => db.select().from(codingLimitReadings).where(and(eq(codingLimitReadings.personId, personId), eq(codingLimitReadings.agent, agent))).get();
/** The stored reading, or null when there is none or it cannot be read. */
function readingOf(personId: string, agent: LoginAgent): { at: string; body: Record<string, unknown> } | null {
  const row = readingRow(personId, agent); if (!row) return null;
  try { const body = rec(JSON.parse(row.reading)); return body ? { at: row.readAt, body } : null; } catch { return null; }
}
function saveReading(personId: string, agent: LoginAgent, body: unknown): void {
  const set = { reading: JSON.stringify(body), readAt: new Date().toISOString(), provenance: `Reported by the ${agent} program`, hlc: nextHlc() };
  db.insert(codingLimitReadings).values({ id: newId("clim"), personId, agent, ...set })
    .onConflictDoUpdate({ target: [codingLimitReadings.personId, codingLimitReadings.agent], set }).run();
}
/** Drops a person's stored reading for one program (their account was disconnected). */
export function forgetLimits(personId: string, agent: LoginAgent): void {
  db.delete(codingLimitReadings).where(and(eq(codingLimitReadings.personId, personId), eq(codingLimitReadings.agent, agent))).run();
}

/** Keeps only the numbers of what an agent reported (a statusline payload or a Codex quota read). Anything else in the payload is ignored. */
export function recordLimits(person: PersonRow, agent: LoginAgent, payload: unknown): void {
  if (!mayHaveExternalCredential(person)) return;
  const p = rec(payload); if (!p) return;
  if (agent === "claude_code") {
    const rl = rec(p.rate_limits); const at = new Date().toISOString();
    const win = (k: string): TimedWindow | null => { const w = rec(rl?.[k]); const u = pct(w?.used_percentage); return u === null ? null : { used_percent: u, resets_at: iso(w?.resets_at), at }; };
    const five = win("five_hour"); const seven = win("seven_day");
    if (!five && !seven) return;
    // A reading names only the windows it has: the other one keeps its last value and time (limitsFor drops it once it is old or has reset).
    const last = readingOf(person.id, agent)?.body;
    saveReading(person.id, agent, { five_hour: five ?? last?.five_hour ?? null, seven_day: seven ?? last?.seven_day ?? null });
  } else {
    const windows: CodexLimits["windows"] = [];
    for (const k of ["primary", "secondary"]) {
      const w = rec(p[k]); const u = pct(w?.used_percent); if (!w || u === null) continue;
      const mins = typeof w.window_minutes === "number" && w.window_minutes > 0 ? w.window_minutes : null;
      const resets = iso(w.resets_at) ?? (typeof w.resets_in_seconds === "number" && w.resets_in_seconds >= 0 ? new Date(Date.now() + w.resets_in_seconds * 1000).toISOString() : null);
      windows.push({ used_percent: u, window_minutes: mins, resets_at: resets });
    }
    if (windows.length) saveReading(person.id, agent, { windows }); else forgetLimits(person.id, agent);
  }
}
export function limitsFor(person: Pick<PersonRow, "id">): Limits {
  const claude = readingOf(person.id, "claude_code")?.body;
  const live = (v: unknown): LimitWindow | null => {
    const w = v as TimedWindow | null;
    return w && pct(w.used_percent) !== null && fresh(w.at) && unreset(w) ? { used_percent: w.used_percent, resets_at: w.resets_at } : null;
  };
  const c = claude ? { five_hour: live(claude.five_hour), seven_day: live(claude.seven_day) } : null;
  const stored = readingOf(person.id, "codex");
  const windows = stored && fresh(stored.at) && Array.isArray(stored.body.windows) ? (stored.body.windows as CodexLimits["windows"]).filter(unreset) : [];
  return { claude_code: c && (c.five_hour || c.seven_day) ? c : null, codex: windows.length ? { windows } : null };
}
export function __resetLimitsForTests(): void { db.delete(codingLimitReadings).run(); }
setStoredLimits((personId) => limitsFor({ id: personId }));
