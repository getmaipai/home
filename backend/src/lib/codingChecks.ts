// CODE-PR-02: the one reader of check status for a pull request on a person's own git host (GitHub or the household's Gitea), plus the one pacing bucket every
// call to that host shares (the pull request POST draws from it too). It is a pure reader: it stores nothing and writes no log line (rule 6a: no repository, branch,
// check name, link or pull request number in a log). Every call goes through `guardedGet` with no redirects, so the token never follows a redirect and never goes
// anywhere but the connection's own host. The token comes only from `gitCredentialFor` (which rechecks admission on every call), travels only in the request
// header, and is never returned, logged or put in a message. A failure never throws: it comes back as `unknown` with a plain sentence and, when the host pushed
// back, a `stop` the caller obeys. Host text (titles, summaries, annotations) is outside text: it is scrubbed with `redactCredentials` and capped, and no word rule reads it (rule 1).
import { SsrfBlockedError, type DnsLookup } from "@maipai/core/src/ssrfGuard";
import { gitConnectionRefusal, gitCredentialFor, markGitConnectionFailing, type GitCredential } from "@/lib/gitConnections";
import { guardedGet, RateLimited, RedirectLimitError } from "@/lib/outbound";
import { tryConsume } from "@/lib/rateLimiter";
import { redactCredentials } from "@/lib/codingRedact";
import { TIMEOUTS } from "@/lib/timeouts";
import type { PersonRow } from "@/types";

export interface ChecksDeps { fetch?: typeof fetch; dnsLookup?: DnsLookup }
let testDeps: ChecksDeps = {};
export function __setChecksDepsForTests(deps: ChecksDeps | null): void { testDeps = deps ?? {}; }

/** One bucket per connection and host: ten requests in a burst, then one every five seconds. Reads and the pull request POST share it. */
export const GIT_HOST_BUCKET = { capacity: 10, refillPerSecond: 0.2 } as const;
const bucketPrefix = (connectionId: string) => `gitchecks:${connectionId}`;
function hostnameOf(host: string): string { try { return new URL(`https://${host}`).hostname.toLowerCase(); } catch { return host.toLowerCase(); } }
/** Takes one token from the shared bucket for a call that is not a `guardedGet` (the POST). False means wait a few seconds. Same key `guardedGet` builds. */
export function consumeGitHostBucket(connectionId: string, host: string, nowMs?: number): boolean {
  return tryConsume(`net:${bucketPrefix(connectionId)}:${hostnameOf(host)}`, GIT_HOST_BUCKET, nowMs);
}

export type CheckState = "none" | "pending" | "passing" | "failing" | "unknown";
export type ItemState = "pending" | "passing" | "failing" | "skipped" | "unknown";
export type PullState = "open" | "merged" | "closed";
export interface CheckAnnotation { path: string; line: number; level: string; title: string; message: string }
export interface CheckItem { name: string; state: ItemState; link: string | null; detail?: { title: string; summary: string; annotations: CheckAnnotation[] } }
export interface ChecksTarget { connectionId: string; hostKind: "github" | "gitea"; host: string; owner: string; repo: string; headSha: string; number: number; etag?: string | null }
/** When `notModified` is true every call answered 304: `state` and `items` are not recomputed (the caller keeps what it stored) and `pullState` is the stored one. */
export interface ChecksResult {
  state: CheckState; items: CheckItem[]; pullState: PullState; etag: string | null; notModified: boolean;
  retryAfterMs?: number; stop?: "scope" | "auth" | "rate"; message?: string;
}

const MAX_ITEMS = 30; const MAX_ANNOTATIONS = 50; const MAX_DETAIL_CHARS = 20_000; const MAX_ANNOTATED_RUNS = 3;
const DEFAULT_BACKOFF_MS = 15 * 60_000; const MAX_BACKOFF_MS = 2 * 60 * 60_000; const MAX_BODY_CHARS = 3_000_000;
const NAME = /^[A-Za-z0-9._-]{1,100}$/; const SHA = /^[0-9a-fA-F]{7,64}$/;

const SCOPE_MESSAGE = "Home could not read the checks. Your token may need read access to checks.";
const AUTH_MESSAGE = "The git host rejected your token. Replace the connection in Settings, Coding, then try again.";
const RATE_MESSAGE = "The git host asked Home to slow down. Home will check again later.";
const PACED_MESSAGE = "Home is pacing its requests to the git host. It will check again in a moment.";
const DOWN_MESSAGE = "Home could not reach the git host to read the checks. Home will try again soon.";
const PRIVATE_MESSAGE = "That address is not a public https host Home can reach. Check the connection's host in Settings, Coding.";
const MISSING_MESSAGE = "The host does not have that pull request, or the token cannot see it. Check the token's access to the repository.";
const ODD_MESSAGE = "The host answered, but not with a pull request or checks Home can read. Try again in a moment.";
const NO_CONNECTION_MESSAGE = "This git connection is not available. Reconnect it in Settings, Coding, then try again.";
const BAD_TARGET_MESSAGE = "Home could not tell which pull request to read. Open the pull request again from the session.";

/** An https link on the connection's own host with no credentials, or null. The host's word is never trusted as an address. */
export function safeLink(value: unknown, host: string): string | null {
  if (typeof value !== "string") return null;
  try { const u = new URL(value); return u.protocol === "https:" && u.hostname.toLowerCase() === hostnameOf(host) && !u.username && !u.password ? u.href : null; } catch { return null; }
}

// ---- the opaque etag the caller stores: one tag per call plus the pull request state a 304 cannot repeat ----
interface Tag { p?: string; r?: string; s?: string; u?: PullState }
function readTag(raw: string | null | undefined): Tag {
  if (!raw) return {};
  try {
    const v = JSON.parse(raw) as Record<string, unknown>; const out: Tag = {};
    for (const k of ["p", "r", "s"] as const) if (typeof v[k] === "string" && (v[k] as string).length < 200) out[k] = v[k] as string;
    if (v.u === "open" || v.u === "merged" || v.u === "closed") out.u = v.u;
    return out;
  } catch { return {}; }
}
function writeTag(tag: Tag): string | null { return tag.p || tag.r || tag.s ? JSON.stringify(tag) : null; }

interface Failure { message: string; stop?: "scope" | "auth" | "rate"; retryAfterMs?: number }
type Outcome = { ok: true; res: Response } | { ok: false; fail: Failure };

function giveUp(target: ChecksTarget, fail: Failure): ChecksResult {
  const tag = readTag(target.etag);
  return { state: "unknown", items: [], pullState: tag.u ?? "open", etag: target.etag ?? null, notModified: false, ...fail };
}

async function bodyText(res: Response, limit: number): Promise<string> {
  try { return (await res.text()).slice(0, limit); } catch { return ""; }
}
async function bodyJson(res: Response): Promise<unknown> {
  try { const text = await res.text(); return text.length > MAX_BODY_CHARS ? null : JSON.parse(text); } catch { return null; }
}
function retryAfter(res: Response): number {
  const after = Number(res.headers.get("retry-after"));
  if (res.headers.get("retry-after") && Number.isFinite(after) && after >= 0) return Math.min(MAX_BACKOFF_MS, Math.max(1000, after * 1000));
  const reset = Number(res.headers.get("x-ratelimit-reset"));
  if (res.headers.get("x-ratelimit-reset") && Number.isFinite(reset) && reset > 0) return Math.min(MAX_BACKOFF_MS, Math.max(1000, reset * 1000 - Date.now()));
  return DEFAULT_BACKOFF_MS;
}

async function get(person: PersonRow, credential: GitCredential, url: string, etag: string | null): Promise<Outcome> {
  let res: Response;
  try {
    res = await guardedGet(url, {
      schemePolicy: "https", bucket: { prefix: bucketPrefix(credential.id), ...GIT_HOST_BUCKET }, redirectCap: 0,
      signal: AbortSignal.timeout(TIMEOUTS.codingChecksMs),
      accept: credential.kind === "github" ? "application/vnd.github+json" : "application/json",
      headers: { Authorization: credential.kind === "github" ? `Bearer ${credential.token}` : `token ${credential.token}`, ...(credential.kind === "github" ? { "X-GitHub-Api-Version": "2022-11-28" } : {}) },
      ...(etag ? { conditional: { etag } } : {}),
      ...(testDeps.fetch ? { fetch: testDeps.fetch } : {}), ...(testDeps.dnsLookup ? { dnsLookup: testDeps.dnsLookup } : {}),
    });
  } catch (e) {
    if (e instanceof RateLimited) return { ok: false, fail: { message: PACED_MESSAGE, retryAfterMs: 5000 } };
    if (e instanceof SsrfBlockedError) return { ok: false, fail: { message: PRIVATE_MESSAGE } };
    if (e instanceof RedirectLimitError) return { ok: false, fail: { message: ODD_MESSAGE } };
    return { ok: false, fail: { message: DOWN_MESSAGE } };
  }
  if (res.status === 200 || res.status === 304) return { ok: true, res };
  if (res.status === 401) { await res.body?.cancel().catch(() => undefined); markGitConnectionFailing(person.id, credential.id); return { ok: false, fail: { message: AUTH_MESSAGE, stop: "auth" } }; }
  if (res.status === 429) { await res.body?.cancel().catch(() => undefined); return { ok: false, fail: { message: RATE_MESSAGE, stop: "rate", retryAfterMs: retryAfter(res) } }; }
  if (res.status === 403) {
    const limited = res.headers.get("x-ratelimit-remaining") === "0" || res.headers.has("retry-after");
    const text = limited ? "" : await bodyText(res, 2000); if (limited) await res.body?.cancel().catch(() => undefined);
    if (limited || /rate limit/i.test(text)) return { ok: false, fail: { message: RATE_MESSAGE, stop: "rate", retryAfterMs: retryAfter(res) } };
    return { ok: false, fail: { message: SCOPE_MESSAGE, stop: "scope" } };
  }
  await res.body?.cancel().catch(() => undefined);
  return { ok: false, fail: { message: res.status === 404 ? MISSING_MESSAGE : DOWN_MESSAGE } };
}

// ---- folding ----
const asObject = (v: unknown): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? v as Record<string, unknown> : {});
const asArray = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const str = (v: unknown): string => (typeof v === "string" ? v : "");

function pullStateOf(body: Record<string, unknown>): PullState | null {
  if (typeof body.state !== "string") return null;
  if (body.merged === true || (typeof body.merged_at === "string" && body.merged_at)) return "merged";
  return body.state === "closed" ? "closed" : "open";
}
function runState(run: Record<string, unknown>): ItemState {
  if (run.status !== "completed") return "pending";
  switch (run.conclusion) {
    case "success": case "neutral": return "passing";
    case "skipped": return "skipped";
    case "failure": case "timed_out": case "cancelled": case "action_required": case "startup_failure": return "failing";
    default: return "unknown";
  }
}
function statusState(value: unknown): ItemState {
  switch (value) { case "success": return "passing"; case "pending": return "pending"; case "failure": case "error": return "failing"; case "skipped": return "skipped"; default: return "unknown"; }
}
const RANK: Record<ItemState, number> = { failing: 0, pending: 1, unknown: 2, passing: 3, skipped: 4 };
function fold(items: CheckItem[]): CheckState {
  if (items.length === 0) return "none";
  if (items.some((i) => i.state === "failing")) return "failing";
  if (items.some((i) => i.state === "pending")) return "pending";
  if (items.some((i) => i.state === "unknown")) return "unknown";
  return "passing";
}

/** The host's own words for a failing check, scrubbed and held to one budget for the whole read. */
class Budget {
  left = MAX_DETAIL_CHARS;
  constructor(private readonly token: string) {}
  take(value: unknown, max: number): string {
    if (this.left <= 0) return "";
    // The person's own token is removed by value first (a host that echoes it back), then the household's credential detector runs.
    const own = this.token ? str(value).split(this.token).join("[credential removed]") : str(value);
    const clean = redactCredentials(own.slice(0, max)).text.slice(0, Math.min(max, this.left));
    this.left -= clean.length; return clean;
  }
}

/** Reads the checks for one pull request. Never throws. A person who may not hold a git connection (any minor, Coding off or paused) makes no host call. */
export async function readChecks(person: PersonRow, target: ChecksTarget): Promise<ChecksResult> {
  try { return await read(person, target); } catch { return giveUp(target, { message: DOWN_MESSAGE }); }
}

async function read(person: PersonRow, target: ChecksTarget): Promise<ChecksResult> {
  const refusal = gitConnectionRefusal(person);
  if (refusal) return giveUp(target, { message: refusal });
  if (!NAME.test(target.owner) || !NAME.test(target.repo) || !SHA.test(target.headSha) || !Number.isInteger(target.number) || target.number < 1 || (target.hostKind !== "github" && target.hostKind !== "gitea"))
    return giveUp(target, { message: BAD_TARGET_MESSAGE });
  const credential = gitCredentialFor(person.id, target.connectionId);
  if (!credential) return giveUp(target, { message: NO_CONNECTION_MESSAGE });
  if (credential.kind !== target.hostKind || credential.host.toLowerCase() !== String(target.host).toLowerCase()) return giveUp(target, { message: BAD_TARGET_MESSAGE });

  const github = credential.kind === "github";
  const base = github ? "https://api.github.com" : `https://${credential.host}/api/v1`;
  const repoBase = `${base}/repos/${target.owner}/${target.repo}`;
  const linkHost = github ? "github.com" : credential.host;
  const tag = readTag(target.etag);
  const out: Tag = {};

  // 1. the pull request itself
  const prOut = await get(person, credential, `${repoBase}/pulls/${target.number}`, tag.p && tag.u ? tag.p : null);
  if (!prOut.ok) return giveUp(target, prOut.fail);
  let pullState: PullState; let prUnchanged = false;
  if (prOut.res.status === 304) { prUnchanged = true; pullState = tag.u ?? "open"; out.p = tag.p; }
  else {
    const body = await bodyJson(prOut.res); const parsed = pullStateOf(asObject(body));
    if (!parsed) return giveUp(target, { message: ODD_MESSAGE });
    pullState = parsed; const t = prOut.res.headers.get("etag"); if (t) out.p = t;
  }
  out.u = pullState;
  if (pullState !== "open") return { state: "none", items: [], pullState, etag: writeTag(out), notModified: prUnchanged };

  // 2. the check runs (GitHub) and the combined commit status
  type Page = { unchanged: boolean; body: Record<string, unknown> | null; etag: string | null };
  const fetchPage = async (url: string, etag: string | undefined): Promise<Page | Failure> => {
    const o = await get(person, credential, url, etag ?? null);
    if (!o.ok) return o.fail;
    if (o.res.status === 304) return { unchanged: true, body: null, etag: etag ?? null };
    const body = await bodyJson(o.res); if (!body || typeof body !== "object") return { message: ODD_MESSAGE };
    return { unchanged: false, body: asObject(body), etag: o.res.headers.get("etag") };
  };
  const isFail = (v: Page | Failure): v is Failure => "message" in v;
  const runsUrl = `${repoBase}/commits/${target.headSha}/check-runs?per_page=100&filter=latest`;
  const statusUrl = github ? `${repoBase}/commits/${target.headSha}/status?per_page=100` : `${repoBase}/commits/${target.headSha}/status`;
  let runs: Page | null = null;
  if (github) { const r = await fetchPage(runsUrl, tag.r); if (isFail(r)) return giveUp(target, r); runs = r; }
  let status = await fetchPage(statusUrl, tag.s); if (isFail(status)) return giveUp(target, status);
  if (prUnchanged && (runs?.unchanged ?? true) && status.unchanged) return { state: "unknown", items: [], pullState, etag: target.etag ?? writeTag({ ...tag, u: pullState }), notModified: true };
  // Some answers changed and some did not: the unchanged ones are read again whole, so nothing returned is stale.
  if (runs?.unchanged) { const r = await fetchPage(runsUrl, undefined); if (isFail(r)) return giveUp(target, r); runs = r; }
  if (status.unchanged) { const r = await fetchPage(statusUrl, undefined); if (isFail(r)) return giveUp(target, r); status = r; }
  if (runs?.etag) out.r = runs.etag; if (status.etag) out.s = status.etag;

  const items: CheckItem[] = []; const budget = new Budget(credential.token); const annotate: Array<{ item: CheckItem; id: number }> = [];
  for (const raw of asArray(runs?.body?.check_runs)) {
    const run = asObject(raw); const name = str(run.name).slice(0, 200) || "Check";
    const item: CheckItem = { name, state: runState(run), link: safeLink(run.html_url, linkHost) };
    if (item.state === "failing") {
      const output = asObject(run.output);
      item.detail = { title: budget.take(output.title, 500), summary: budget.take(output.summary, 4000), annotations: [] };
      if (github && typeof run.id === "number" && Number.isInteger(run.id) && Number(output.annotations_count) > 0 && annotate.length < MAX_ANNOTATED_RUNS) annotate.push({ item, id: run.id });
    }
    items.push(item);
  }
  for (const raw of asArray(status.body?.statuses)) {
    const s = asObject(raw); const state = statusState(s.status ?? s.state);
    const item: CheckItem = { name: str(s.context).slice(0, 200) || "Status", state, link: safeLink(s.target_url, linkHost) };
    if (state === "failing") item.detail = { title: budget.take(s.description, 500), summary: "", annotations: [] };
    items.push(item);
  }
  // 3. the host's annotations for the first few failing runs (GitHub only; one call each, same bucket)
  for (const { item, id } of annotate) {
    const o = await get(person, credential, `${repoBase}/check-runs/${id}/annotations?per_page=${MAX_ANNOTATIONS}`, null);
    if (!o.ok) { if (o.fail.stop) return giveUp(target, o.fail); continue; }
    const list = asArray(await bodyJson(o.res)).slice(0, MAX_ANNOTATIONS);
    for (const raw of list) {
      if (budget.left <= 0) break;
      const a = asObject(raw);
      item.detail!.annotations.push({ path: budget.take(a.path, 300), line: Number.isInteger(a.start_line) ? Number(a.start_line) : 0, level: str(a.annotation_level).slice(0, 20), title: budget.take(a.title, 200), message: budget.take(a.message, 1000) });
    }
  }
  const state = fold(items);
  const shown = items.length > MAX_ITEMS ? [...items].sort((a, b) => RANK[a.state] - RANK[b.state]).slice(0, MAX_ITEMS) : items;
  return { state, items: shown, pullState, etag: writeTag(out), notModified: false };
}
