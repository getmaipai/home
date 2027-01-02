// The real host.* RPC surface (platform plan 4.9), Tier 0 only: no Deno
// sandbox, no MCP, no process boundary, because a Tier 0 recipe is
// declarative and runs natively in the interpreter (5.2's "no process").
// Implements the `Host` interface extracted in
// spec/emulators/ts/host-emulator.ts so spec/interpreters/ts's
// runRecipe() can run a real recipe against real data, not just the
// emulator.
//
// Every method backed by a real store checks the manifest's declared
// `permissions` first (spec/vocab/permissions.json): a package that
// didn't declare `memory:write` gets `permission_denied`, not a silent
// call-through. Errors always use a code from spec/errors/errors.json
// (docs/ENGINEERING.md > Errors: "the host wraps errors so a package
// cannot throw an unmapped one past the boundary"); nothing here invents
// a new code.
//
// What's real: memory.recall, memory.remember, data.forget, config.get
// (household scope only), schedule (lib/scheduler.ts, with a known gap,
// see that call site below), log (with real redaction), and - 2026-09-05
// - fetch: a real outbound HTTP call, permission-gated
// (`net:<host>`), rate-limited per destination host (lib/rateLimiter.ts,
// the org's own "a page every few seconds, not dozens a second" budget),
// and refused outright for a private/loopback/link-local target
// (lib/ssrfGuard.ts - a package's generic fetch has no business landing
// on the household's own LAN; home.call_service/integration.call are the
// real, permissioned paths for that). This was the one thing genuinely
// blocking every fetch-based plugin until the interpreter itself could
// await a host call at all (recipe-interpreter.ts, both languages, made
// async the same day this landed) - `runPlugin()`/`the turn machine` now
// await through to here.
//
// Everything else (speak.sentence, camera.still, ocr.read, files.*,
// action.emit, diagnostics, and integration.call for any id/method pair
// besides home_assistant's own get_state) still has no backing service
// (no turn engine action route, no package file storage) and throws
// `capability_missing`, checked against the permission it would need
// first so the error is as specific as it can honestly be. (This
// comment previously also listed home.call_service here; it's been real
// since session-d-packages-and-store.md step 4, and this paragraph had
// drifted - found while touching the adjacent llm.complete case below,
// not otherwise audited.)
//
// `llm.complete` is real too now (session-d-packages-and-store.md step
// 7, translate's own case) - the same `chat` role llm.complete has
// always been able to reach (lib/llm.ts), now that a recipe step
// (recipe.schema.json's `llm_complete`) actually calls it. One
// user-role completion per call, no system prompt, no conversation
// history, no streaming, no tool calling: a lookup, not a chat turn. A
// role other than `chat`, or a model that isn't loaded, reports
// `model_unavailable` rather than a raw error - the same "the host
// wraps errors so a package cannot throw an unmapped one" rule every
// other real method here already follows. See spec/llm/README.md and
// docs/dev.md's Package Host section for everything else deferred and
// why.
import { isLiveVideoName } from "@/lib/liveVideoHosts";
import { createRepeatingReminder } from "@/lib/repeatReminders";
import { toolWriteEvidence } from "./memoryEvidence";
import { nameTheSpeaker } from "@/lib/memoryWording";
import { RESEARCH_PAGES_PER_SEARCH, RESEARCH_PAGE_STEP_MS, RESEARCH_PAGE_TEXT_CHARS, currentResearchBudget, isUnreadableHost, noteDeclined, notePageRead, researchPageAllowed, waitForHostPace } from "@/lib/researchBudget";
import { runAsBlockViewer } from "@/lib/blocklists/blockViewer";
import { siteBlockSignature, siteBlocksActive, urlAllowedFor } from "@/lib/blocklists/hostLists";
import { isPrivacyFlaggedSearchEngine } from "@/lib/searchEngines";
import type { Host, FetchOptions, MemoryRecordLike } from "@maipai/spec/emulators/ts/host-emulator.js";
import { HostError, redactSecrets } from "@maipai/spec/emulators/ts/host-emulator.js";
import type { PackageManifest } from "@maipai/spec/gen/ts/manifest.js";
import type { Artifact as ArtifactValue } from "@maipai/spec/gen/ts/artifact.js";
import { createArtifact, updateArtifact, getArtifactRow } from "@/lib/artifacts";
import { isTemporaryConversation } from "@/lib/conversationHistory";
import { tryConsume } from "@/lib/rateLimiter";
import { recordSearchHealth } from "@/lib/searchHealthState";
import { classifyServiceOutcome, recordServiceOutcome } from "@/lib/serviceHealth";
import { assertNotPrivateHost, guardedFetch, SsrfBlockedError } from "@maipai/core/src/ssrfGuard";
import { fetchTryingEachAddress } from "@/lib/addressFallback";
import * as memory from "@/lib/memory";
import { deleteAttachmentsForPerson } from "@/lib/attachments";
import * as settings from "@/lib/settings";
import { getHouseholdSettingValue } from "@/lib/settings";
import { WIKIMEDIA_LIVE_RATE_LIMIT, WIKIMEDIA_LIVE_RATE_LIMIT_KEY, wikimediaLiveBaseUrl } from "@/lib/wikimediaLive";
import { bumpReferenceCounter } from "@/lib/retrieval/referenceCounters";
import { fetchCacheForRead, ttlSecondsFor } from "@/lib/retrieval/fetchCache";
import { fetchCacheKey } from "@/lib/retrieval/fetchCache";
import { waybackCopy } from "@/lib/retrieval/wayback";
import { TIMEOUTS } from "@/lib/timeouts";
import { federatedLookup, parseScope } from "@/lib/retrieval/lookup";
import { ddgsSetupNote } from "@/lib/retrieval/ddgsConfig";
import { stricterBand } from "@/lib/robotCompanion";
import { NO_SOURCE_FOR_BAND_TEXT, webSourcesFor, webSourceBuilt, webSourceSearch, runWebSources, type WebRows, type WebSourceId } from "@/lib/retrieval/webSources";
import { MINOR_QUERY_PERSONAL_NOTE, closedFormatHit, minorQueryHit } from "@/lib/retrieval/minorQueryCheck";
import { minorRowAllowed, searchAudienceFor, searchModeFor, searchFilterApplies } from "@/lib/retrieval/minorRowFloor";
import { releaseSync } from "@/lib/filter/door";
import { NOTHING_SUITABLE_HINT } from "@/lib/filter/nothingSuitable";
import { ceilingOf } from "@/lib/filter/ceiling";
import { wantsSpoken } from "@/lib/spokenArg";
import { effectiveMode, refuseWeb, webSideOff, wikimediaAllowedAfterK, wikimediaGate } from "@/lib/retrieval/sourceMode";
import { scheduleJob, scheduleCoreJob } from "@/lib/scheduler";
import { findOrCreateStandingList, getList } from "@/lib/lists";
import { PARENT_CAN_DO_THAT, runListAction } from "@/lib/listActions";
import { NOT_SAVED } from "@/lib/writeReadBack";
import { lastListContextFor } from "@/lib/listContext";
import { ALARM_ACTION_NAMES, runAlarmAction, type AlarmActionName } from "@/lib/alarmActions";
import { recordToolAudit } from "@/lib/toolAudit";
import { parseReminder, parseTimerDuration, parseRepeatingReminder } from "@/lib/reminderParsing";
import { recordListContext, recordUndo, undoLatest, type UndoInverse } from "@/lib/toolUndo";
import { handleAlarmChat, clockText, daysPhrase } from "@/lib/alarmChat";
import { parseAlarmCall, parseListCall, parseReminderPayload, type AlarmCall, type ListCall } from "@/lib/alarmCalls";
import { lastReminderIdFor, runReminderAction } from "@/lib/reminderActions";
import { remindTarget } from "@/lib/remindFor";
import { REMIND_FOR_PREFIX, REMIND_UNTIL_DONE_PREFIX } from "@/lib/alarmCalls";
import { checkReply } from "@/lib/filter/textGate";
import type { BlockCapture } from "@/lib/packageBlocks";
import { cachedFetch, CACHE_NOT_MODIFIED, packageCacheResponse } from "@/lib/packageCache";
import { backoffSeconds, parseRetryAfter } from "@/lib/httpCachePolicy";
import { topicMessages } from "@/lib/topicPrompt";
import { complete as llmComplete, type LlmMessage } from "@/lib/llm";
import { runRapidOcr } from "@/lib/documentExtraction";
import type { PersonRow } from "@/types";
import { speakerAgeBand, type AgeBand } from "@/lib/ageBand";
import { isMinorBand } from "@/lib/audience";
import { checkSafety } from "@maipai/spec/safety/ts/classifier.js";
import { CREDENTIAL_SAFE_MESSAGE, detectCredential } from "@/lib/memoryContentPolicy";
import { hostedSearch, hostedSearchAllowed, hostedSearchKey } from "@/lib/hostedSearch";
import { __resetSearchBackendsForTests, backendAvailable, pageCacheGet, pageCachePut, rotateSearch, type BackendAdapter } from "@/lib/retrieval/searchBackends";
import { resolveSafeSearchLevel, safeSearchNumericLevel, type SafeSearchLevel } from "@/lib/safeSearch";
import { getPersonSettingValue } from "@/lib/settings";
import { passFor, passForSurface } from "@/lib/filter/pass";
import { createHash } from "node:crypto";
import { and, eq, gt } from "drizzle-orm";
import { scheduledJobs } from "@/db/schema";
import { isAdultBand } from "@/lib/audience";
import { db } from "@/db";
import { timerStatusReply } from "@/lib/timerStatus";
import { parseHTML } from "linkedom";
import { Readability } from "@mozilla/readability";
import { ADULT_WRITTEN_WEBSEARCH_DEADLINE_MS, SEARXNG_ATTEMPT_LIMIT_MS, SEARXNG_CONNECT_LIMIT_MS } from "@/lib/webSearchBudget";

// host.fetch's real network I/O settings (2026-09-05). Rate limit: "a
// page every few seconds, not dozens a second" (.github/CLAUDE.md) - a
// small burst allowance (a recipe's own fetch+pick+format, or one retry)
// then a sustained ~1 request per 5 seconds per destination host. Timeout
// and response cap are plain defensive limits, not policy: generous
// enough for any real JSON API, small enough that one broken integration
// can't hang a turn or exhaust memory.
const FETCH_RATE_LIMIT = { capacity: 5, refillPerSecond: 0.2 };
const packageQuietUntil = new Map<string, number>();
const packageFailureCounts = new Map<string, number>();
export function __resetPackageQuietWindowsForTests(): void { packageQuietUntil.clear(); packageFailureCounts.clear(); }
const HOST_RATE_LIMITS: Record<string, { capacity: number; refillPerSecond: number }> = {
  "opentdb.com": { capacity: 1, refillPerSecond: 0.2 },
  "nominatim.openstreetmap.org": { capacity: 1, refillPerSecond: 1 / 3 },
  "www.loc.gov": { capacity: 1, refillPerSecond: 1 / 4 },
};
const HOST_BLOCK_FLOOR_S: Record<string, number> = {
  "nominatim.openstreetmap.org": 3600,
  "www.loc.gov": 3600,
};
function errorUrlLabel(url: string): string {
  try { const parsed = new URL(url); return HOST_BLOCK_FLOOR_S[parsed.host] ? parsed.host : url; } catch { return "unknown host"; }
}
export const __getHostRateLimitsForTests = () => HOST_RATE_LIMITS;
export const __getHostBlockFloorsForTests = () => HOST_BLOCK_FLOOR_S;
export const __getQuietUntilForTests = (host: string) => packageQuietUntil.get(host) ?? 0;
const FETCH_TIMEOUT_MS = TIMEOUTS.packageFetchMs;
const FETCH_MAX_RESPONSE_BYTES = 2_000_000;
import { HOME_USER_AGENT } from "@/lib/outbound";
import { readBodyLimited } from "@/lib/net/readBody";
import { checkServiceWall, declaredServiceHost, recordServiceWallOutcome } from "@/lib/serviceGate";
export function resolveDataSourceProvenance(manifest: PackageManifest, requestUrl: string): { source: string | null; attribution: string | null } {
  let hostname: string;
  try {
    hostname = new URL(requestUrl).hostname.toLowerCase();
  } catch {
    return { source: null, attribution: null };
  }
  const rows = manifest.data_sources ?? [];
  const matches = rows.filter((row) => row.hosts?.some((host) => host.toLowerCase() === hostname));
  const row = matches.length === 1 ? matches[0] : matches.length === 0 && rows.length === 1 && !rows[0]!.hosts ? rows[0] : undefined;
  return row ? { source: `${manifest.id}:${row.id}`, attribution: row.attribution ?? null } : { source: null, attribution: null };
}
type PackageFetch = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;
let packageFetch: PackageFetch = (input, init) => globalThis.fetch(input, init);
export function __setPackageFetchForTests(fetcher: PackageFetch | null): void {
  packageFetch = fetcher ?? ((input, init) => globalThis.fetch(input, init));
}

// host.home.call_service's real settings (2026-09-05, closing the first of
// the two gaps docs/dev.md named for it). A shorter timeout than
// host.fetch's: this is a household's own local Home Assistant instance,
// almost always on the same LAN, not an arbitrary internet API - a call
// that hasn't answered in 5s is already a bad sign. One shared rate-limit
// bucket keyed by a fixed name, not per-host like host.fetch: every
// package talks to the SAME single configured instance, so the budget is
// naturally per-installation already; a slightly higher burst than
// host.fetch's because turning on three lights for a "goodnight" routine
// is one real household action, not three independent ones.
const HOME_ASSISTANT_RATE_LIMIT_KEY = "home_assistant";
const HOME_ASSISTANT_RATE_LIMIT = { capacity: 10, refillPerSecond: 0.5 };
const HOME_ASSISTANT_TIMEOUT_MS = TIMEOUTS.homeAssistantMs;

// The searxng integration's own settings (session-d-packages-and-store.md
// step 7): a household-configured SearXNG instance, the same
// household-configured-baseUrl shape (no SSRF guard, one shared rate
// limit) Home Assistant already established above - see
// backend/src/settings/searchKeys.ts's own header for why this is
// bring-your-own-instance rather than a bundled sidecar. SEARCH-BUDGET-01
// gives the full search attempt a five-second cap, with each connection
// limited to three seconds; the turn's remaining budget belongs to its
// Wikipedia fallback.
const SEARXNG_RATE_LIMIT_KEY = "searxng";
// SEARCH-PACE-01 (docs/plans/search-resilience-2026-09-24.md): tightened
// from {capacity: 10, refillPerSecond: 0.5} (a burst of 10, then one
// every 2s) to the design note's own stated budget - "a burst of
// three, then about one query every six seconds on average" - after
// tonight's own bench traffic (well within the old, looser numbers)
// helped get the household's real SearXNG rate-limited by its upstream
// engines. A person asking several things in a row is still a burst of
// three; nothing beyond that was ever a person's own pace.
const SEARXNG_RATE_LIMIT = { capacity: 3, refillPerSecond: 1 / 6 };
/** RESEARCH-TIER-01: the longest a research run waits for a search token (one token comes back every six seconds). */
const RESEARCH_SEARCH_WAIT_MS = 8_000;
/** One choke point for real searches (the person's questions and answer pictures). */
export function consumeSearxngRequestToken(): boolean {
  return tryConsume(SEARXNG_RATE_LIMIT_KEY, SEARXNG_RATE_LIMIT);
}
// The settings checker (searchInstanceCheck.ts) makes up to four requests per
// run. Sharing the three-token search bucket let one check, which runs on
// every save of `search.searxng_url`, drain the burst, so the next questions
// asked within about 18 seconds were answered "rate-limited" with zero
// sources (found 2026-10-08 by smoke:chat). Its own bucket, sized for one
// full check, keeps the same per-instance pace without starving a person.
const SEARXNG_CHECK_RATE_LIMIT_KEY = "searxng-check";
const SEARXNG_CHECK_RATE_LIMIT = { capacity: 4, refillPerSecond: 1 / 6 };
export function consumeSearxngCheckToken(): boolean {
  return tryConsume(SEARXNG_CHECK_RATE_LIMIT_KEY, SEARXNG_CHECK_RATE_LIMIT);
}
const SEARXNG_TIMEOUT_MS = SEARXNG_ATTEMPT_LIMIT_MS;
const SEARXNG_PAGE_TIMEOUT_MS = TIMEOUTS.searxngPageMs;
// SEARCH-PACE-01: a review (2026-09-24) caught this budget shared with
// `pageFetch()` below - fetching a linked page is a different kind of
// traffic from querying SearXNG itself (one household question with
// `read_page: true` consumes one token from EACH), and the tightened
// search budget alone left as little as one page-read token free for
// a second, unrelated question moments later, spuriously rate-limiting
// ordinary back-to-back household conversation, not only a flood. Its
// own key and budget instead, sized to CLAUDE.md's own "Third-party
// services" rule for an arbitrary fetched page - "a page every few
// seconds, not dozens a second."
const SEARXNG_PAGE_RATE_LIMIT_KEY = "searxng-page";
const SEARXNG_PAGE_RATE_LIMIT = { capacity: 5, refillPerSecond: 0.5 };
/** RESEARCH-PAGES-01: the pace of a research run's pages, in addition to its own per-run and per-site limits. */
const RESEARCH_PAGE_RATE_LIMIT = { capacity: 12, refillPerSecond: 1 };

// SEARCH-FALLBACK-01 (docs/plans/search-resilience-2026-09-24.md): "when
// SearXNG is down or returns nothing, the websearch tool asks Wikipedia
// through its official, documented API ... through the same per-host
// rate limiter" - its own key and budget, a different host from SearXNG
// entirely, sized the identical "a page every few seconds" way
// SEARXNG_PAGE_RATE_LIMIT already is.
const WIKIPEDIA_RATE_LIMIT_KEY = WIKIMEDIA_LIVE_RATE_LIMIT_KEY;
const WIKIPEDIA_RATE_LIMIT = WIKIMEDIA_LIVE_RATE_LIMIT;
// A review, 2026-09-24, named a real, accepted cost: on a full SearXNG
// outage, its own 10s timeout plus Wikipedia's two sequential 10s
// fetches (search, then the summary) can stack to roughly 30s worst
// case before either an answer or the original error reaches the
// household. The identical shape `searxngPageRead()`'s own robots.txt-
// then-page sequence already has, already accepted there for the same
// reason: a real, slow answer from a real backend is not the transient
// blip a retry papers over (this file's own comment on why
// searxngSearch() itself has no retry, above) - not re-architected
// into a shared, reduced timeout budget across both fallback steps
// tonight, since SearXNG genuinely being unreachable (the common case)
// fails Wikipedia's own two calls fast, not slow.
// A function, not a frozen constant, the same shape `voiceCatalogUrl()`
// already uses for its own fixed third-party URL: MAIPAI_WIKIPEDIA_BASE_URL
// lets a test point this at a local fixture instead of the real
// en.wikipedia.org, never read outside a test (nothing sets it in any
// real deployment).
// KS-02: the definition moved to wikimediaLive.ts (one place, one budget).
const wikipediaBaseUrl = wikimediaLiveBaseUrl;

// The recipe schema's own comment on `home_call_service_step`
// ("security domains are never covered by a wildcard target") named a
// design requirement with nothing implementing it. `home:<domain>`
// (spec/vocab/permissions.json) already makes a *wildcard* structurally
// impossible - requirePermission does exact string matching, the same as
// `net:<host>`, so a manifest can't declare `home:*` and match everything.
// This list is the other half: a fixed set of domains whose services can
// change physical access to the home (locking/unlocking, opening a garage
// or a valve, arming/disarming an alarm), each requiring the manifest to
// also declare `consequential: true` (4.5's routing-confidence bar) on
// top of the ordinary `home:<domain>` permission - a package that only
// wants `light`/`switch`/`climate` never needs to clear this bar.
const HOME_ASSISTANT_SECURITY_DOMAINS = new Set(["lock", "alarm_control_panel", "cover", "garage_door", "valve"]);

/** Lowercased once here too, for the same reason createHost()'s own
 * call_service does it - the only caller outside this file
 * (lib/commands.ts, 2026-09-05: a household-authored command touching
 * a security domain needs the identical check at creation time, not a
 * second hand-copied domain list that could drift from this one). */
export function isHomeAssistantSecurityDomain(domain: string): boolean {
  return HOME_ASSISTANT_SECURITY_DOMAINS.has(domain.toLowerCase());
}

function hasHeaderCaseInsensitive(headers: Record<string, string>, name: string): boolean {
  const lower = name.toLowerCase();
  return Object.keys(headers).some((k) => k.toLowerCase() === lower);
}

// A code review (2026-09-05) found response.text() read the ENTIRE body
// into memory before this ever compared it to FETCH_MAX_RESPONSE_BYTES,
// so the cap could not do the one thing its own comment claimed
// ("exhaust memory") - a large or malicious body fully materialized
// every time regardless. Streamed and counted in real bytes (not
// text.length's UTF-16 code units, which undercount multi-byte UTF-8)
// so the read itself aborts the moment the limit is crossed, before the
// rest of the body ever arrives.
async function readBodyWithLimit(response: Response, url: string): Promise<string> {
  if (!response.body) return "";
  const bytes = await readBodyLimited(response, { limit: FETCH_MAX_RESPONSE_BYTES });
  if (!bytes) throw new HostError("network_unreachable", `${errorUrlLabel(url)}'s response exceeded the ${FETCH_MAX_RESPONSE_BYTES}-byte limit`);
  return new TextDecoder().decode(bytes);
}

// A real, live-verified reliability gap found building the `define`
// plugin (2026-09-05): dictionaryapi.dev, a real public API, failed
// (timed out) roughly half the time in rigorous back-to-back testing
// tonight - a real third-party host, not a bug in host.fetch's own
// networking (see ssrfGuard.ts's own comment on the dead-end chased
// before landing on this explanation). One bounded retry, GET-only:
// idempotent by definition, so trying again can't double-apply a write,
// and a single real-world timeout is far more likely to be transient
// packet loss / a bad edge node in a round-robin pool than a
// permanently broken destination. Never retries a real HTTP response
// (even an error one, like a genuine 404 for a word that doesn't
// exist) - the server already answered; asking again wastes a whole
// timeout window for an answer that won't change.
const RETRY_DELAY_MS = 500;

export interface AttemptResult {
  ok: boolean;
  value?: unknown;
  error?: HostError;
  /** True only for a genuine network-level failure (timeout, DNS, TLS,
   * connection refused) - never for a real HTTP response, including a
   * non-2xx one. Only this class of failure is worth retrying. */
  networkFailure?: boolean;
  /** The real HTTP status, when a response was received at all (never
   * set for a genuine network-level failure) - session-d step 4's own
   * `getHomeAssistantState` needs this to remap a 404 to `not_found`
   * rather than the generic `network_unreachable` every other non-2xx
   * gets, without hand-rolling its own copy of this function's fetch/
   * timeout/abort/body-limit sequence just to see the status code. */
  status?: number;
  notModified?: boolean;
  meta?: { etag: string | null; lastModified: string | null; cacheControl: string | null; expires: string | null; retryAfter: string | null; age: string | null };
}
const packageResponseMeta = new WeakMap<HostError, AttemptResult["meta"] & { status: number }>();

// SEC-3 (code review, 2026-09-06): fetch's default redirect: "follow"
// meant the SSRF/permission check the caller ran against the ORIGINAL
// url (createHost()'s fetch, below) said nothing about wherever a 3xx
// response then pointed - a package with `net:api.example.com` could
// fetch a url whose redirect landed on the household's own LAN or the
// hub's own tailnet address, and the response would come straight back.
// `redirect: "manual"` plus this loop re-runs `validateHop` (the same
// assertNotPrivateHost + requirePermission check the caller did on the
// original url) against every hop's own target before ever following it.
// AUDIT-DUP-NET-01: a plugin fetch (any method, a body, per-plugin allow lists) keeps this loop; the plain public GET is `guardedGet` in `lib/outbound.ts`.
const MAX_FETCH_REDIRECTS = 5;

/** 301/302 historically downgrade a non-GET/HEAD request to GET on
 * redirect (what every browser and fetch's own "follow" mode does,
 * despite the HTTP spec technically allowing either); 303 always does,
 * regardless of the original method; 307/308 always preserve the
 * original method and body. Same table `fetch`'s built-in follow
 * behavior already used before this switched to manual redirects. */
function redirectedMethod(status: number, method: string): string {
  if (status === 303) return "GET";
  if ((status === 301 || status === 302) && method !== "GET" && method !== "HEAD") return "GET";
  return method;
}

async function attemptHttpFetch(
  url: string,
  method: string,
  headers: Record<string, string>,
  body: string | undefined,
  timeoutMs: number = FETCH_TIMEOUT_MS,
  validateHop?: (hopUrl: string) => Promise<void>,
  options: { signal?: AbortSignal; connectTimeoutMs?: number; conditional?: boolean; conditionalHeaders?: boolean; onResponse?: (meta: NonNullable<AttemptResult["meta"]> & { status: number }) => void } = {},
): Promise<AttemptResult> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const onParentAbort = () => controller.abort(options.signal?.reason);
  if (options.signal?.aborted) onParentAbort();
  else options.signal?.addEventListener("abort", onParentAbort, { once: true });
  try {
    let currentUrl = url;
    let previousHost = new URL(url).host;
    let currentMethod = method;
    let currentBody = body;
    for (let hop = 0; ; hop++) {
      if (controller.signal.aborted) throw new DOMException("request aborted", "AbortError");
      // RULES V2: a package never fetches a live video host, on the first address or a redirect.
      if (isLiveVideoName(new URL(currentUrl).hostname)) return { ok: false, networkFailure: false, error: new HostError("network_unreachable", "Home does not fetch that video site itself. Open it from the Videos or YouTube pages.") };
      const connectTimer = options.connectTimeoutMs === undefined ? undefined : setTimeout(() => controller.abort(), options.connectTimeoutMs);
      let response: Response;
      try {
        const hopHeaders = { ...headers };
        if (options.conditionalHeaders && new URL(currentUrl).host !== previousHost) {
          for (const name of Object.keys(hopHeaders)) if (["if-none-match", "if-modified-since"].includes(name.toLowerCase())) delete hopHeaders[name];
          options.conditional = false;
        }
        response = packageFetch === globalThis.fetch
          ? await guardedFetch(currentUrl, { method: currentMethod, headers: hopHeaders, body: currentBody, signal: controller.signal, redirect: "manual" })
          : await packageFetch(currentUrl, { method: currentMethod, headers: hopHeaders, body: currentBody, signal: controller.signal, redirect: "manual" });
      } finally {
        clearTimeout(connectTimer);
      }
      const location = response.status >= 300 && response.status < 400 ? response.headers.get("location") : null;
      if (location) {
        if (hop >= MAX_FETCH_REDIRECTS) {
          return { ok: false, networkFailure: false, error: new HostError("network_unreachable", `${errorUrlLabel(url)} redirected more than ${MAX_FETCH_REDIRECTS} times`) };
        }
        let nextUrl: string;
        try {
          nextUrl = new URL(location, currentUrl).toString();
        } catch {
          return { ok: false, networkFailure: false, error: new HostError("network_unreachable", `${errorUrlLabel(currentUrl)} redirected to an invalid url`) };
        }
        if (validateHop) {
          try {
            await validateHop(nextUrl);
          } catch (err) {
            if (err instanceof HostError) return { ok: false, networkFailure: false, error: err };
            throw err;
          }
        }
        previousHost = new URL(currentUrl).host;
        currentMethod = redirectedMethod(response.status, currentMethod);
        if (currentMethod === "GET") currentBody = undefined;
        currentUrl = nextUrl;
        continue;
      }
      const meta = { etag: response.headers.get("etag"), lastModified: response.headers.get("last-modified"), cacheControl: response.headers.get("cache-control"), expires: response.headers.get("expires"), retryAfter: response.headers.get("retry-after"), age: response.headers.get("age") };
      options.onResponse?.({ status: response.status, ...meta });
      if (response.status === 304 && options.conditional && new URL(currentUrl).host === new URL(url).host) {
        await response.body?.cancel().catch(() => undefined);
        return { ok: true, notModified: true, meta, status: 304 };
      }
      if (!response.ok) {
        // #92: a 404 (or a 410) is the typed "not found" of
        // spec/errors/errors.json, not an unreachable network: the host
        // answered and the resource does not exist. A Tier 0 pattern
        // winner reporting it falls through to the model
        // (the turn machine); every other status stays the
        // upstream failure it is.
        const code = response.status === 404 || response.status === 410 ? "not_found" : "network_unreachable";
        return {
          ok: false,
          networkFailure: false,
          status: response.status,
          meta,
          error: new HostError(code, `${errorUrlLabel(url)} returned HTTP ${response.status}`),
        };
      }
      const text = await readBodyWithLimit(response, currentUrl);
      try {
        return { ok: true, value: JSON.parse(text) };
      } catch {
        return { ok: true, value: text }; // a real API answering plain text/HTML is not a host.fetch failure
      }
    }
  } catch (err) {
    if (err instanceof HostError) return { ok: false, networkFailure: false, error: err }; // e.g. readBodyWithLimit's own size-cap error
    const message = (err as Error).name === "AbortError" ? "timed out" : (err as Error).message;
    return { ok: false, networkFailure: true, error: new HostError("network_unreachable", `could not reach ${errorUrlLabel(url)}: ${HOST_BLOCK_FLOOR_S[new URL(url).host] ? ((err as Error).name === "AbortError" ? "timed out" : "request failed") : message}`) };
  } finally {
    clearTimeout(timer);
    options.signal?.removeEventListener("abort", onParentAbort);
  }
}

/** The real HTTP-calling mechanics, pulled out of createHost()'s fetch so
 * they're directly testable against a real local test server: permission,
 * SSRF, and rate-limit checks all happen in the caller (createHost()'s
 * fetch, below) before this ever runs, and have nothing to do with a
 * real server's own loopback address (which this function has no opinion
 * about at all - guarding against reaching the household's own LAN is
 * exactly what the caller's checks are for, not this one, other than
 * re-running that exact same check, via `validateHop`, against a
 * redirect's own target - see attemptHttpFetch()'s own header for why
 * that specific piece can't live in the caller alone). */
/** The retry POLICY itself, pulled out as its own small, pure function so
 * it's unit-testable with a fake `attempt` and a near-zero `delayMs` -
 * no real network I/O and no real 10-second timeout to wait out just to
 * prove "fails once then succeeds" or "a non-network failure is never
 * retried" actually hold. Retries at most once, and only when `retryable`
 * (the real caller passes `method === "GET"`) and the first result was a
 * genuine network-level failure. */
export async function withOneRetry(attempt: () => Promise<AttemptResult>, retryable: boolean, delayMs: number): Promise<AttemptResult> {
  const first = await attempt();
  if (first.ok || !first.networkFailure || !retryable) return first;
  await new Promise((resolve) => setTimeout(resolve, delayMs));
  return attempt();
}

/** `validateHop`, when given, is called with each redirect's own target
 * url before it's followed - the caller's real callers (createHost()'s
 * fetch) pass the exact SSRF + `net:<host>` permission check they ran
 * against the original url, so it can never mean less for hop 2 than
 * hop 1 did. Omitted by every direct test of this function's own HTTP
 * mechanics (packageHost.test.ts's own header on that describe block) -
 * those exercise a real local server with no SSRF concern of its own. */
export async function performHttpFetch(url: string, opts?: FetchOptions & { revalidate?: { etag?: string; lastModified?: string } }, validateHop?: (hopUrl: string) => Promise<void>, onResponse?: (meta: { status: number; etag: string | null; lastModified: string | null; cacheControl: string | null; expires: string | null; retryAfter: string | null; age: string | null }) => void): Promise<unknown> {
  const method = opts?.method ?? "GET";
  let body: string | undefined;
  if (opts?.body !== undefined) body = typeof opts.body === "string" ? opts.body : JSON.stringify(opts.body);
  const headers: Record<string, string> = { "user-agent": HOME_USER_AGENT, ...opts?.headers };
  const packageOwnsValidators = Object.keys(opts?.headers ?? {}).some((name) => ["if-none-match", "if-modified-since"].includes(name.toLowerCase()));
  const conditional = Boolean(!packageOwnsValidators && opts?.revalidate && (opts.revalidate.etag || opts.revalidate.lastModified));
  const conditionalHeaders = conditional || packageOwnsValidators;
  if (conditional && opts?.revalidate?.etag) headers["if-none-match"] = opts.revalidate.etag;
  if (conditional && opts?.revalidate?.lastModified) headers["if-modified-since"] = opts.revalidate.lastModified;
  if (body !== undefined && typeof opts?.body !== "string" && !hasHeaderCaseInsensitive(headers, "content-type")) {
    headers["content-type"] = "application/json";
  }

  const result = await withOneRetry(
    () => attemptHttpFetch(url, method, headers, body, FETCH_TIMEOUT_MS, validateHop, { conditional, conditionalHeaders, onResponse }),
    method === "GET",
    RETRY_DELAY_MS,
  );
  if (result.ok) return result.notModified ? { __packageCacheNotModified: true, meta: result.meta } : result.value;
  if (result.meta && result.status !== undefined) packageResponseMeta.set(result.error!, { ...result.meta, status: result.status });
  throw result.error;
}

/** The real HTTP call behind host.home.call_service, pulled out the same
 * way performHttpFetch is so it's directly testable against a local
 * `Bun.serve` test server. Deliberately no retry, unlike host.fetch's
 * GET path: a service call is a real-world action (turning a light on,
 * unlocking a door), so retrying a call that may have already succeeded
 * but timed out on the response risks firing it twice - `toggle` services
 * make that a real, visible bug (the light ends up back off), not a
 * theoretical one. Also deliberately no SSRF guard here, unlike
 * host.fetch: the target is `baseUrl`, a value the HOUSEHOLD configured
 * in settings, never something a package supplies - a package can only
 * name a domain/service/target within that fixed instance, so there's no
 * attacker-influenced URL for a guard to check. Reaching the household's
 * own LAN device is the entire point of this call, not a hole in it. */
export async function callHomeAssistantService(
  baseUrl: string,
  accessToken: string,
  domain: string,
  service: string,
  target: unknown,
  data: unknown,
): Promise<void> {
  const url = `${baseUrl.replace(/\/+$/, "")}/api/services/${encodeURIComponent(domain)}/${encodeURIComponent(service)}`;

  // Isolated from the network try/catch below on purpose: fetch() itself
  // throws a plain TypeError for a genuine connection failure (the Fetch
  // spec's own "a network error" rejection shape, which attemptHttpFetch's
  // existing pattern deliberately doesn't discriminate on by class, only
  // by AbortError for a timeout) - catching TypeError around the fetch
  // call too would misclassify a real unreachable-host failure as a bad
  // request instead. This only catches a non-serializable target/data
  // (a BigInt, a circular reference), which would otherwise throw a raw,
  // unmapped TypeError past this function's "every failure is a HostError"
  // contract (found in review, 2026-09-05).
  let body: string;
  try {
    body = JSON.stringify({ ...(typeof target === "object" && target ? target : {}), ...(typeof data === "object" && data ? data : {}) });
  } catch (err) {
    throw new HostError("invalid_input", `${domain}.${service}'s target/data couldn't be turned into a request body: ${(err as Error).message}`);
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), HOME_ASSISTANT_TIMEOUT_MS);
  try {
    const response = await fetch(url, {
      method: "POST",
      headers: { authorization: `Bearer ${accessToken}`, "content-type": "application/json" },
      body,
      signal: controller.signal,
    });
    await readBodyWithLimit(response, url); // drain so the connection is released even when the caller ignores the result
    if (!response.ok) {
      throw new HostError("network_unreachable", `Home Assistant returned HTTP ${response.status} for ${domain}.${service}`);
    }
  } catch (err) {
    if (err instanceof HostError) throw err;
    const message = (err as Error).name === "AbortError" ? "timed out" : (err as Error).message;
    throw new HostError("network_unreachable", `could not reach Home Assistant at ${baseUrl}: ${message}`);
  } finally {
    clearTimeout(timer);
  }
}

// attemptHttpFetch's own fallback for a non-JSON body is the raw text (a
// real API answering plain text/HTML is not a host.fetch failure in
// general), but every caller here expects a real JSON object back - that
// shape only breaks when the configured URL redirected somewhere that
// isn't the real API at all (an SSO login page, most often). Found live
// 2026-09-06 for SearXNG specifically (a URL behind PocketID SSO
// silently became "No web search results were found." instead of a real,
// fixable error) - Home Assistant's own `home.base_url` is the identical
// shape (a household-configured URL to a self-hosted service) and has
// the same latent gap, just not yet hit live the way SearXNG's was.
//
// Checks "is this object-shaped," not "did attemptHttpFetch's JSON.parse
// actually succeed" (a code review, 2026-09-06, flagged the difference) -
// attemptHttpFetch doesn't report which of its two branches produced a
// value, so this can't tell a real API's own top-level array/string/
// number response apart from the raw-text fallback. Both of today's
// callers (Home Assistant's `/api/states/<id>`, SearXNG's own
// `/search?format=json`) always answer with a top-level object, so this
// is a real caveat for a future caller only: reaching for this helper
// against an API whose real JSON response isn't an object needs a
// different check, not this one.
function expectJsonObject(value: unknown, baseUrl: string, hint: string): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new HostError("network_unreachable", `${baseUrl} didn't return a JSON response - ${hint}`);
  }
  return value as Record<string, unknown>;
}

/** The read half of the Home Assistant integration (session-d-packages-
 * and-store.md step 4): `GET /api/states/<entity_id>`, the first thing a
 * recipe can reach through `host.integration.call("home_assistant",
 * "get_state", ...)` rather than `home.call_service`'s write-only
 * surface - "is the porch light on" has no service to call, only state
 * to read. Same connection posture as `callHomeAssistantService`
 * (household-configured baseUrl, no SSRF guard, a real GET this time so
 * genuinely safe to retry once on a transient failure the way
 * `performHttpFetch`'s own `withOneRetry` already does for `host.fetch` -
 * unlike a service call, reading state twice can never double-fire a
 * real-world action). */
export async function getHomeAssistantState(baseUrl: string, accessToken: string, entityId: string): Promise<unknown> {
  const url = `${baseUrl.replace(/\/+$/, "")}/api/states/${encodeURIComponent(entityId)}`;
  const headers = { authorization: `Bearer ${accessToken}` };
  // Reuses attemptHttpFetch/withOneRetry rather than hand-rolling a
  // second fetch/timeout/abort/body-limit sequence (a code review,
  // 2026-09-06, found the first version doing exactly that, with a
  // comment claiming a retry that wasn't actually there). A GET read is
  // genuinely safe to retry once, unlike a service call: reading state
  // twice can never double-fire a real-world action, so `retryable` is
  // unconditionally true here.
  const result = await withOneRetry(() => attemptHttpFetch(url, "GET", headers, undefined, HOME_ASSISTANT_TIMEOUT_MS), true, RETRY_DELAY_MS);
  if (result.ok) return expectJsonObject(result.value, baseUrl, "check the Home Assistant URL in Settings (a URL that redirects to a login page looks like this)");
  if (result.status === 404) {
    throw new HostError("not_found", `Home Assistant returned HTTP 404 for entity ${entityId}`);
  }
  throw result.error;
}

/** The settings lookup and rate limit shared by every real Home Assistant
 * call: `homeCallService` (below) and `homeAssistantGetState` (step 4).
 * Throws the identical "isn't set up yet" error either way, since both
 * need the same two settings to reach the same instance. */
function requireHomeAssistantSettings(): { baseUrl: string; accessToken: string } {
  const baseUrl = getHouseholdSettingValue("home.base_url") as string | undefined;
  const accessToken = getHouseholdSettingValue("home.access_token") as string | undefined;
  if (!baseUrl || !accessToken) {
    throw new HostError("invalid_input", "Home Assistant isn't set up yet - add its URL and access token in Settings first");
  }
  if (!tryConsume(HOME_ASSISTANT_RATE_LIMIT_KEY, HOME_ASSISTANT_RATE_LIMIT)) {
    throw new HostError("rate_limited", "Home Assistant is rate-limited - try again shortly");
  }
  return { baseUrl, accessToken };
}

/** `host.integration.call("home_assistant", "get_state", { entity_id })`'s
 * real implementation. The one Home Assistant method reachable through
 * the generic `integration.call` step rather than `home.call_service`'s
 * own dedicated one - a read has no domain to gate on
 * `isHomeAssistantSecurityDomain`'s own list, so `integration:
 * home_assistant` (already required by createHost()'s generic
 * `integration.call` wrapper) is the only gate a read needs. */
export async function homeAssistantGetState(args: unknown): Promise<unknown> {
  const entityId = (args as { entity_id?: unknown } | undefined)?.entity_id;
  if (typeof entityId !== "string" || entityId.length === 0) {
    throw new HostError("invalid_input", `home_assistant get_state needs a string "entity_id" argument`);
  }
  const { baseUrl, accessToken } = requireHomeAssistantSettings();
  return getHomeAssistantState(baseUrl, accessToken, entityId);
}

/** The settings lookup and rate limit for `host.integration.call("searxng",
 * "search", ...)` - the same "isn't set up yet" shape
 * `requireHomeAssistantSettings()` established, one setting instead of
 * two since SearXNG's default JSON API needs no credential. */
function requireSearxngSettings(): { baseUrl: string } {
  const baseUrl = getHouseholdSettingValue("search.searxng_url") as string | undefined;
  if (!baseUrl) {
    // STACK-DDGS-01: while the Stack is still building the DuckDuckGo search service, say so instead of "not set up".
    throw new HostError("invalid_input", ddgsSetupNote() ?? "Web search isn't set up yet. An owner or admin can turn it on in Settings, under Web search.");
  }
  return { baseUrl };
}

interface SearxngResult {
  title?: unknown;
  url?: unknown;
  content?: unknown;
}

interface SearxngInfobox {
  infobox?: unknown;
  id?: unknown;
  content?: unknown;
  urls?: unknown;
}

// One definition for `rows`'s own row shape - `SearxngSearchResult` below
// and the row builders further down (`resultToRow`/`infoboxToRow`) both
// reference this instead of each carrying their own copy of the same
// literal, the exact class of drift SEARCH-ROWS-01 fixes between `text`
// and `rows` in the first place.
type SearxngRow = { title: string; url: string | null; snippet: string | null; category?: string | null; template?: string | null; image?: string | null; thumbnail?: string | null };
/** ANSWER-IMG-02: one SearXNG image result, read by the same resultToRow()
 * image fields the model-set `category: "images"` search used before that
 * argument was removed from websearch's manifest (rule 12, port first). */
/** IMGQ-03: `resolution` ("1920x1080") and `img_format` ("png") as the
 * engine states them, when it does, for the picture rules' pre-fetch checks. */
export type SearxngImageRow = { title: string; url: string; image: string; resolution?: string; format?: string; engines?: string[] };
export function imageRowsFromResponse(value: unknown): SearxngImageRow[] {
  const data = value as { results?: unknown[] };
  return (Array.isArray(data.results) ? data.results : []).flatMap((raw) => {
    const row = resultToRow(raw, true);
    if (!row?.url || !row.image) return [];
    const extra = raw as { resolution?: unknown; img_format?: unknown; engines?: unknown; engine?: unknown };
    const resolution = typeof extra.resolution === "string" && extra.resolution.length <= 40 ? extra.resolution : undefined;
    const format = typeof extra.img_format === "string" && extra.img_format.length <= 20 ? extra.img_format.toLowerCase() : undefined;
    // Which engines returned it (the accuracy study's strongest signal).
    const engines = (Array.isArray(extra.engines) ? extra.engines : typeof extra.engine === "string" ? [extra.engine] : []).filter((e): e is string => typeof e === "string" && e.length <= 40).slice(0, 8);
    return [{ title: row.title, url: row.url, image: row.image, ...(resolution ? { resolution } : {}), ...(format ? { format } : {}), ...(engines.length ? { engines } : {}) }];
  });
}

/** ANSWER-IMG-02 (section 3 source 4): the household's own SearXNG `images`
 * category at the person's own safe-search level. A child or teen gets only
 * the engines this instance marks safe-search capable, and a child always
 * strict; when that list cannot be built, a minor gets nothing (never an
 * unfiltered engine). Any failure is an empty list (rule 6). */
export async function answerImageSearch(query: string, actor: PersonRow, band: AgeBand, signal?: AbortSignal): Promise<SearxngImageRow[]> {
  const baseUrl = getHouseholdSettingValue("search.searxng_url") as string | undefined;
  if (!baseUrl) return [];
  try {
    const level = band === "child" ? "strict" : resolveSafeSearchLevel(passFor(actor.id).settings["search.safe_search"], searchAudienceFor(band, actor));
    const safeEngines = band === "adult" ? undefined : await safesearchEnginesFor(baseUrl, "images", { signal, deadlineAt: Date.now() + 1_500 }, true);
    if (band !== "adult" && (!safeEngines || safeEngines.length === 0)) return [];
    const engines = safeEngines ? `&engines=${encodeURIComponent(safeEngines.join(","))}` : "";
    const url = `${baseUrl.replace(/\/+$/, "")}/search?q=${encodeURIComponent(query)}&format=json&categories=images&safesearch=${safeSearchNumericLevel(level)}${engines}`;
    if (!consumeSearxngRequestToken()) return [];
    const result = await attemptHttpFetch(url, "GET", { "user-agent": HOME_USER_AGENT }, undefined, 2_000, undefined, { signal, connectTimeoutMs: SEARXNG_CONNECT_LIMIT_MS });
    if (!result.ok) return [];
    return imageRowsFromResponse(expectJsonObject(result.value, baseUrl, "SearXNG image results were not JSON"));
  } catch {
    return [];
  }
}

/** Formats SearXNG's own `/search?format=json` response into a single
 * readable string - a numbered list, title/url/snippet per result - not
 * the raw JSON. The recipe language has no loop or array-map primitive
 * (the same reason `recall`'s own step resolves its top matches into one
 * ready-to-use string at the interpreter rather than binding a raw array
 * for a `format` step that can't iterate it), so this does the identical
 * "resolve the list-shaped result into a string at the source" move -
 * ready for a `llm_complete` step to summarize into a real answer, or a
 * `format` step to show as-is. Every field type-checked (not just
 * existence) before use - the same gap class code review found in
 * almanac-holiday/onthisday/music: a malformed entry is skipped, never
 * interpolated as "undefined". */
// A code review (2026-09-06) found no cap on a result's own title/
// content length before it lands in an `llm_complete` prompt (websearch's
// own recipe) - a misbehaving instance or a page with a huge meta-
// description could otherwise splice hundreds of KB of arbitrary,
// household-uncontrolled text into a single model call. Truncated, not
// rejected: a long real title/snippet is still useful information, only
// an implausibly long one is actually a problem.
const SEARXNG_FIELD_MAX_CHARS = 300;

function truncate(text: string, maxChars: number): string {
  return text.length > maxChars ? `${text.slice(0, maxChars)}...` : text;
}

// A direct-topic query ("Japan", "Grand Theft Auto VI") doesn't land in
// SearXNG's `results` array at all - Wikipedia (and similarly
// knowledge-panel-style engines) answers those with a single `infoboxes`
// entry instead, which this function used to never read, so the exact
// queries most likely to have a good one-line answer came back "No web
// search results were found." An infobox's own `title` field is blank
// (the real name is in `infobox`), and its primary link is `id`, not
// `url` (that's null on an infobox) - `urls[0]` is the fallback for the
// rare case `id` is missing.
function formatInfobox(raw: unknown): string | null {
  const box = raw as SearxngInfobox;
  if (typeof box?.infobox !== "string" || box.infobox.length === 0) return null;
  const firstUrl = Array.isArray(box.urls) ? (box.urls[0] as { url?: unknown } | undefined)?.url : undefined;
  const url = typeof box.id === "string" ? box.id : typeof firstUrl === "string" ? firstUrl : undefined;
  const title = truncate(box.infobox, SEARXNG_FIELD_MAX_CHARS);
  const content = typeof box.content === "string" && box.content.length > 0 ? ` - ${truncate(box.content, SEARXNG_FIELD_MAX_CHARS)}` : "";
  return url ? `${title} (${url})${content}` : `${title}${content}`;
}

function formatResult(raw: unknown): string | null {
  const result = raw as SearxngResult;
  if (typeof result?.title !== "string" || typeof result?.url !== "string") return null;
  const title = truncate(result.title, SEARXNG_FIELD_MAX_CHARS);
  const content = typeof result.content === "string" && result.content.length > 0 ? ` - ${truncate(result.content, SEARXNG_FIELD_MAX_CHARS)}` : "";
  return `${title} (${result.url})${content}`;
}

// Shared by both of formatSearxngResults's passes (infoboxes first, then
// results) - identical bounds-check/format/skip/number/push shape, only
// the formatter and the source array differ. `n`/`lines` thread through
// so the count cap and numbering are shared across both passes, not
// reset per array.
function appendFormatted(items: unknown, count: number, n: number, lines: string[], format: (raw: unknown) => string | null): number {
  if (!Array.isArray(items)) return n;
  for (const raw of items) {
    if (n >= count) break;
    const formatted = format(raw);
    if (!formatted) continue;
    n += 1;
    lines.push(`${n}. ${formatted}`);
  }
  return n;
}

// Exported (a code review, 2026-09-07, found lib/searxngHealth.ts's own
// zero-results detection duplicating this as an inline string literal) so
// a future reword/i18n here can't silently break that check with no test
// pointing at the real cause.
export const SEARXNG_NO_RESULTS_TEXT = "No web search results were found.";

export function formatSearxngResults(data: unknown, count = 5): string {
  const parsed = data as { results?: unknown; infoboxes?: unknown } | null;
  const lines: string[] = [];
  const n = appendFormatted(parsed?.infoboxes, count, 0, lines, formatInfobox);
  appendFormatted(parsed?.results, count, n, lines, formatResult);
  return lines.length > 0 ? lines.join("\n") : SEARXNG_NO_RESULTS_TEXT;
}

/** THIN-4A: one result page the search actually read. The model gets
 * `text` as numbered source text; `page` on the result stays the first
 * page's whole document for the old path. */
export type SearxngPage = { url: string; title: string; text: string };
/** The start of each fetched page's HTML, by the page object, for the page-label rater (SEARCH-RATING-02). Held weakly: it lives as long as the page does and is never copied into a result. */
const pageMarkup = new WeakMap<SearxngPage, string>();
/** `filtered_empty` (SEARCH-RATING-02): the filter emptied a list that had rows, so `text` is the shared "nothing suitable" hint, not "No web search results were found." (C10). */
type SearxngSearchResult = { text: string; rows: SearxngRow[]; page?: PageReadResult; pages?: SearxngPage[]; floor_dropped?: number; filtered_empty?: true };

/** SEARCH-FALLBACK-01: Wikipedia's own official, documented REST API,
 * search then the page summary - "search" (the Core REST API,
 * `MediaWiki API:REST_API/Reference`, `/w/rest.php/v1/search/page`)
 * finds the matching article; "page summary" (the Page Content
 * Service, `/api/rest_v1/page/summary/<title>`, verified live
 * 2026-09-24 against `en.wikipedia.org/api/rest_v1/page/summary/Jupiter`)
 * gives the actual extract to answer from, with `content_urls.desktop.page`
 * as the citable source. `null` on any failure (no match, no network,
 * an unparseable response, an empty extract) - the caller's own signal
 * to fall back to `searxngSearch()`'s original outcome unchanged, never
 * masking a real SearXNG problem with a worse, silent Wikipedia miss.
 * `HOME_USER_AGENT` (the org's own product URL, no personal contact)
 * matches Wikimedia's own User-Agent policy (`foundation.wikimedia.org/
 * wiki/Policy:User-Agent_policy`, verified 2026-09-24): "<client name>/
 * <version> (<contact information>)", a website URL being one of its
 * own explicitly-accepted contact forms - a non-compliant request risks
 * a 403 ("Scripts should use an informative User-Agent string with
 * contact information, or they may be blocked without notice") or
 * silent throttling, the policy's own words. */
/** One rate-limited, User-Agent-compliant GET against a Wikipedia REST
 * endpoint, parsed as a JSON object - `null` on any failure (budget
 * spent, network, non-JSON), the identical "the caller falls back"
 * contract `wikipediaFallback()` itself uses. Factored out (a review,
 * 2026-09-24) since the search call and the summary call below were
 * an identical copy of this same four-step sequence, which a future
 * change (a retry, a different null convention) would otherwise have
 * to make twice and could silently drift between. */
async function wikipediaGetJson(url: string, base: string, hint: string, signal?: AbortSignal, deadlineAt?: number, tokenTaken = false): Promise<Record<string, unknown> | null> {
  if (!tokenTaken && !tryConsume(WIKIPEDIA_RATE_LIMIT_KEY, WIKIPEDIA_RATE_LIMIT)) return null;
  const remaining = deadlineAt === undefined ? ADULT_WRITTEN_WEBSEARCH_DEADLINE_MS : deadlineAt - Date.now();
  if (remaining <= 0 || signal?.aborted) return null;
  const result = await attemptHttpFetch(url, "GET", { "user-agent": HOME_USER_AGENT }, undefined, remaining, undefined, { signal });
  if (!result.ok) return null;
  try {
    return expectJsonObject(result.value, base, hint);
  } catch {
    return null;
  }
}

/** RESEARCH-PIN-01: one rate-limited, User-Agent-compliant GET against the live Wikimedia API (the same budget and contract as the
 * summary fallback), parsed as a JSON object; null on any failure. The caller has already passed the source-mode gate. */
export async function wikimediaApiJson(pathAndQuery: string, hint: string, signal?: AbortSignal, deadlineAt?: number): Promise<Record<string, unknown> | null> {
  const base = wikipediaBaseUrl();
  return wikipediaGetJson(`${base}${pathAndQuery}`, base, hint, signal, deadlineAt);
}


// SEARCH-SAFE-01 finding, not fixed here: Wikipedia's own REST API
// (`/w/rest.php/v1/search/page`, `/api/rest_v1/page/summary/...`, both
// called below) takes no safe-search or content-rating parameter at
// all - unlike SearXNG, Wikipedia has no per-request filter to pass a
// child or teen's band into. This fallback runs identically regardless
// of who is asking; Wikipedia's own content policy (no dedicated
// "child mode") is the only floor, not anything this file controls.
async function wikipediaFallback(query: string, signal?: AbortSignal, deadlineAt?: number): Promise<SearxngSearchResult | null> {
  const base = wikipediaBaseUrl();
  const searchUrl = `${base}/w/rest.php/v1/search/page?q=${encodeURIComponent(query)}&limit=1`;
  const searchValue = await wikipediaGetJson(searchUrl, base, "Wikipedia's search API didn't return JSON", signal, deadlineAt);
  if (!searchValue) return null;
  const pages = Array.isArray(searchValue.pages) ? searchValue.pages : [];
  const top = pages[0] as { key?: unknown } | undefined;
  if (!top || typeof top.key !== "string" || top.key.length === 0) return null;

  const summaryUrl = `${base}/api/rest_v1/page/summary/${encodeURIComponent(top.key)}`;
  const summary = await wikipediaGetJson(summaryUrl, base, "Wikipedia's summary API didn't return JSON", signal, deadlineAt);
  if (!summary) return null;
  const rawExtract = typeof summary.extract === "string" ? summary.extract.trim() : "";
  if (!rawExtract) return null;
  // Ported from the retired `knowledge` package (KS-02B, #92): a
  // disambiguation page ("X may refer to...") is a miss, not an answer, so
  // the turn goes on without a source rather than quoting a list of senses.
  if (summary.type === "disambiguation") return null;
  const title = typeof summary.title === "string" && summary.title.length > 0 ? summary.title : top.key;
  const contentUrls = summary.content_urls as { desktop?: { page?: unknown } } | undefined;
  const pageUrl = typeof contentUrls?.desktop?.page === "string" ? contentUrls.desktop.page : `${base}/wiki/${encodeURIComponent(top.key)}`;
  // A review, 2026-09-24, caught two real gaps: the extract had no
  // length cap at all (every other SearXNG-sourced field this file
  // returns is bounded by SEARXNG_FIELD_MAX_CHARS), and the row's own
  // snippet duplicated the full extract byte for byte with `page.text`
  // below, doubling the tokens an `llm_complete` synthesis call pays
  // for the identical content twice. `description` (Wikidata's own
  // short summary, "Fifth planet from the Sun" for Jupiter) is the row
  // snippet when Wikipedia gives one - a real, different sentence from
  // the extract, not a duplicate; `page.text` gets the same 32,000-char
  // bound `parseReadablePage()` already uses for a real fetched page's
  // own text, since this is standing in for exactly that.
  const description = typeof summary.description === "string" ? summary.description.trim() : "";
  const snippet = truncate(description || rawExtract, SEARXNG_FIELD_MAX_CHARS);
  const pageText = rawExtract.slice(0, 32_000);

  const row = { title, url: pageUrl, snippet };
  return {
    text: `1. ${title} (${pageUrl}) - ${snippet}`,
    rows: [row],
    page: { type: "document", file_id: pageFileId(pageUrl), url: pageUrl, title, text: pageText, chunks: [], links: [], sections: [] },
  };
}

/** SEARCH-ROTATE-01: the live Wikimedia search as one more rows backend for an adult's web search (the same gate and the same
 * pace as the fallback above): up to eight pages with their short descriptions, so a thin or walled-off answer from another
 * backend has a second source to turn to. Throws when Wikimedia does not answer, like every backend. */
export async function wikimediaSearchRows(query: string, signal?: AbortSignal, deadlineAt?: number): Promise<{ text: string; rows: { title: string; url: string | null; snippet: string | null }[] }> {
  const base = wikipediaBaseUrl();
  // Home's own Wikimedia pace running out is a wait, not a fault: the rotation tries another backend and does not cool this one down.
  // It waits a few seconds for its turn at that pace first (a person doing this by hand would), then lets the rotation move on.
  let turn = tryConsume(WIKIPEDIA_RATE_LIMIT_KEY, WIKIPEDIA_RATE_LIMIT);
  for (let waited = 0; !turn && waited < 4000 && !signal?.aborted; waited += TIMEOUTS.wikipediaPaceStepMs) {
    await new Promise((resolve) => setTimeout(resolve, TIMEOUTS.wikipediaPaceStepMs));
    turn = tryConsume(WIKIPEDIA_RATE_LIMIT_KEY, WIKIPEDIA_RATE_LIMIT);
  }
  if (!turn) throw new HostError("rate_limited", "Wikipedia search is rate-limited - try again shortly");
  bumpReferenceCounter("wikimedia_live_call", "adult");
  const value = await wikipediaGetJson(`${base}/w/rest.php/v1/search/page?q=${encodeURIComponent(query)}&limit=8`, base, "Wikipedia's search API didn't return JSON", signal, deadlineAt, true);
  if (!value) throw new HostError("search_unavailable", "Wikipedia search isn't answering right now.");
  const rows: { title: string; url: string | null; snippet: string | null }[] = [];
  for (const raw of Array.isArray(value.pages) ? (value.pages as unknown[]) : []) {
    const item = raw as { key?: unknown; title?: unknown; excerpt?: unknown; description?: unknown };
    if (typeof item.key !== "string" || item.key.length === 0 || typeof item.title !== "string") continue;
    const excerpt = typeof item.excerpt === "string" ? item.excerpt.replace(/<[^>]*>/g, "").replace(/&quot;/g, '"').replace(/&amp;/g, "&").trim() : "";
    const description = typeof item.description === "string" ? item.description.trim() : "";
    const snippet = truncate([description, excerpt].filter(Boolean).join(" - "), SEARXNG_FIELD_MAX_CHARS);
    rows.push({ title: item.title, url: `${base}/wiki/${encodeURIComponent(item.key)}`, snippet: snippet || null });
  }
  return { text: rows.map((row, i) => `${i + 1}. ${row.title} (${row.url})${row.snippet ? ` - ${row.snippet}` : ""}`).join("\n"), rows };
}

interface SearxngEngine {
  name: string;
  enabled: boolean;
  safesearch: boolean;
  categories: string[];
}

// SEARCH-SAFE-01: SearXNG's own `/config` (verified live against a real
// household instance, 2026-09-24 - the shape a fixture, tests/fixtures/
// searxng-config.json, carries two real engine entries from that read).
// Cached per base URL: this never changes on its own (an admin edits
// settings.yml and restarts SearXNG to change it), so a child or teen's
// every search does not cost a second real request first - "never a
// live fetch in the request path" is this module's own standing rule
// (packageCache.ts's header) for exactly this reason.
const SEARXNG_ENGINES_CACHE_TTL_MS = 60 * 60 * 1000;
let searxngEnginesCache: { baseUrl: string; fetchedAt: number; engines: SearxngEngine[] } | null = null;
const searxngBenchedUntil = new Map<string, number>();
const SEARXNG_ENGINE_BENCH_MS = 5 * 60 * 1000;

/** Test-only reset, the same shape every other module-level cache here
 * gets (__resetRateLimiterForTests, __resetPackageCacheForTests): a
 * fake server's own port changes every test, so a cached engines list
 * from a prior test's own fake instance must never leak into the next. */
export function __resetSearxngEnginesCacheForTests(): void {
  searxngEnginesCache = null;
}

export const __searxngEngineBenchMsForTests = SEARXNG_ENGINE_BENCH_MS;
export const __pickSearchEnginesForTests = (pool: string[], exclude: readonly string[] = []): string[] => pickSearchEngines(pool, exclude);
export function __benchEngineForTests(name: string, until: number): void { searxngBenchedUntil.set(name, until); }

export function __resetSearchRotationForTests(): void {
  searxngBenchedUntil.clear();
  searxngEngineHealth.clear();
}

/** The engine names this instance's own `/config` marks `enabled` and
 * `safesearch`-capable for the given category, for a child or teen's
 * request to name explicitly (SearXNG's own `engines=` parameter) -
 * `safesearch=2` alone does not exclude an engine that simply has no
 * safe-search support of its own; verified against a real instance,
 * 2026-09-24. Returns `null` on any fetch or parse failure (a child's
 * search still runs, on the safesearch level alone, never blocked
 * outright over a filter this could not build) or an empty array when
 * the instance genuinely has no safe-search-capable engine for this
 * category - the caller treats both the same way. */
async function safesearchEnginesFor(baseUrl: string, category: "general" | "images", options: { signal?: AbortSignal; deadlineAt?: number } = {}, excludePrivacyFlagged = false): Promise<string[] | null> {
  const now = Date.now();
  if (!searxngEnginesCache || searxngEnginesCache.baseUrl !== baseUrl || now - searxngEnginesCache.fetchedAt > SEARXNG_ENGINES_CACHE_TTL_MS) {
    const url = `${baseUrl.replace(/\/+$/, "")}/config`;
    const remaining = options.deadlineAt === undefined ? SEARXNG_TIMEOUT_MS : Math.max(1, Math.min(SEARXNG_TIMEOUT_MS, options.deadlineAt - Date.now()));
    const result = await attemptHttpFetch(url, "GET", {}, undefined, remaining, undefined, { signal: options.signal, connectTimeoutMs: SEARXNG_CONNECT_LIMIT_MS });
    if (!result.ok) return null;
    let value: Record<string, unknown>;
    try {
      value = expectJsonObject(result.value, baseUrl, "SearXNG's /config didn't return JSON");
    } catch {
      return null;
    }
    const raw = Array.isArray(value.engines) ? value.engines : [];
    const engines: SearxngEngine[] = raw.flatMap((e: unknown) => {
      const entry = e as { name?: unknown; enabled?: unknown; safesearch?: unknown; categories?: unknown };
      if (typeof entry.name !== "string" || typeof entry.enabled !== "boolean" || typeof entry.safesearch !== "boolean" || !Array.isArray(entry.categories)) return [];
      return [{ name: entry.name, enabled: entry.enabled, safesearch: entry.safesearch, categories: entry.categories.filter((c): c is string => typeof c === "string") }];
    });
    searxngEnginesCache = { baseUrl, fetchedAt: now, engines };
  }
  return searxngEnginesCache.engines.filter((e) => e.enabled && e.safesearch && e.categories.includes(category) && (!excludePrivacyFlagged || !isPrivacyFlaggedSearchEngine(e.name))).map((e) => e.name);
}

async function webRotationPool(baseUrl: string, safeLevel: SafeSearchLevel, options: { signal?: AbortSignal; deadlineAt?: number } = {}, excludePrivacyFlagged = false): Promise<string[] | null> {
  const now = Date.now();
  if (!searxngEnginesCache || searxngEnginesCache.baseUrl !== baseUrl || now - searxngEnginesCache.fetchedAt > SEARXNG_ENGINES_CACHE_TTL_MS) {
    await safesearchEnginesFor(baseUrl, "general", options, excludePrivacyFlagged);
  }
  const engines = searxngEnginesCache?.baseUrl === baseUrl ? searxngEnginesCache.engines : null;
  if (!engines) return null;
  // THIN-GROUND-01: an engine is a text-search engine only when SearXNG files it
  // under "general" as well as "web". "bing images" and "bing videos" carry "web"
  // as a second category, and a pool built on "web" alone sorted them in beside
  // "bing", so a fresh process's first search asked "bing,bing images" and the
  // model got picture rows whose snippet is the title and which carry no dates.
  const textEngine = (e: SearxngEngine): boolean => e.enabled && e.categories.includes("web") && e.categories.includes("general");
  const safe = safeLevel === "strict" || safeLevel === "moderate" ? new Set(engines.filter((e) => textEngine(e) && e.safesearch).map((e) => e.name)) : null;
  const pool = engines.filter((e) => textEngine(e) && (!safe || safe.has(e.name)) && (!excludePrivacyFlagged || !isPrivacyFlaggedSearchEngine(e.name))).map((e) => e.name).sort();
  return pool.length > 0 ? pool : null;
}

function availableRotationPool(pool: string[]): string[] {
  const now = Date.now();
  return pool.filter((name) => (searxngBenchedUntil.get(name) ?? 0) <= now);
}

/** When fewer than 2 engines are available, one benched engine (the one whose bench ends first) joins as a probe, so a pool
 * emptied by benching still tests whether an engine answers again. */
const MIN_ENGINE_POOL = 2;
function poolWithProbe(pool: string[]): string[] {
  const available = availableRotationPool(pool);
  if (available.filter((name) => name !== "wikipedia").length >= MIN_ENGINE_POOL) return available;
  const probe = pool.filter((name) => !available.includes(name) && name !== "wikipedia").sort((a, b) => (searxngBenchedUntil.get(a) ?? 0) - (searxngBenchedUntil.get(b) ?? 0))[0];
  return probe ? [...available, probe] : available;
}

/** SEARCH-EMPTY-FAST-01: every text engine of the pool, bench ignored, for the one retry of a search that came back with nothing.
 * A bench is a guess that an engine is down; when everything else gave nothing, asking it once is better than answering "no
 * results". Engines never benched come first, then the benched ones whose bench ends soonest. wikipedia is never one of them. */
function lastResortEngines(pool: string[], count = SEARCH_ENGINE_COUNT): string[] {
  return pool
    .filter((name) => name !== "wikipedia")
    .map((name, order) => ({ name, order, until: searxngBenchedUntil.get(name) ?? 0 }))
    .sort((a, b) => a.until - b.until || a.order - b.order)
    .slice(0, count)
    .map((entry) => entry.name);
}

const callerAborted = (opts: { fallbackSignal?: AbortSignal }): boolean => opts.fallbackSignal?.aborted === true;

/** The short, jittered wait before that retry (at most 1.5 s), so a throttled upstream is not hit again in the same instant. */
let emptyRetryDelay: () => number = () => 400 + Math.random() * 1100;
export function __setEmptyRetryDelayForTests(ms: number | null): void { emptyRetryDelay = ms === null ? () => 400 + Math.random() * 1100 : () => ms; }
export const __lastResortEnginesForTests = (pool: string[]): string[] => lastResortEngines(pool);
const pauseBeforeRetry = (signal?: AbortSignal): Promise<void> => new Promise((resolve) => {
  const ms = Math.min(1500, Math.max(0, emptyRetryDelay()));
  if (ms <= 0 || signal?.aborted) return resolve();
  const timer = setTimeout(resolve, ms);
  signal?.addEventListener("abort", () => { clearTimeout(timer); resolve(); }, { once: true });
});

/** THIN-GROUND-01 part 2: one search names this many engines. It is still ONE
 * request to SearXNG, which fans out, so Home's request count and page-read
 * budget are unchanged. */
const SEARCH_ENGINE_COUNT = 3;
/** The last this-many searches an engine was asked in are its health. */
const ENGINE_HEALTH_WINDOW = 10;
const searxngEngineHealth = new Map<string, { ok: boolean; count: number }[]>();

/** A small in-memory health score: the share of recent searches the engine
 * answered with results (smoothed, so one miss does not sink an engine and an
 * untried one starts in the middle at 0.5), plus a tie-break on how many
 * results it gave. No word or query rule: only what SearXNG reported back. */
function engineScore(name: string): number {
  const history = searxngEngineHealth.get(name);
  if (!history || history.length === 0) return 0.5;
  const successes = history.filter((h) => h.ok).length;
  const meanCount = history.reduce((sum, h) => sum + h.count, 0) / history.length;
  return (successes + 1) / (history.length + 2) + Math.min(meanCount, 20) / 1000;
}

/** Up to three engines from the pool, best recent health first, the ones
 * benched (searxngBenchedUntil) and any in `exclude` left out, ties broken by
 * the pool's own stable order. wikipedia is never one of the three: the caller
 * appends it when configured. */
function pickSearchEngines(pool: string[], exclude: readonly string[] = [], count = SEARCH_ENGINE_COUNT): string[] {
  return poolWithProbe(pool)
    .filter((name) => name !== "wikipedia" && !exclude.includes(name))
    .map((name, order) => ({ name, order, score: engineScore(name) }))
    .sort((a, b) => b.score - a.score || a.order - b.order)
    .slice(0, count)
    .map((entry) => entry.name);
}

/** Scores the engines one request asked for from what SearXNG answered, and
 * leaves the one debug line that makes the score observable. Each result names
 * the engines that returned it. A response whose results carry no engine names
 * at all says nothing about any engine, so it scores none. */
/** Scores the engines one request asked for from what SearXNG answered, and
 * leaves the one debug line that makes the score observable. Each result names
 * the engines that returned it. A response whose results carry no engine names
 * at all says nothing about any engine, so it scores none. */
function recordEngineHealth(asked: readonly string[] | null | undefined, value: Record<string, unknown>, unresponsive: readonly string[]): void {
  if (!asked || asked.length === 0) return;
  const results = Array.isArray(value.results) ? value.results : [];
  const counts = new Map<string, number>();
  let attributed = false;
  for (const raw of results) {
    const row = raw as { engine?: unknown; engines?: unknown };
    const names = Array.isArray(row.engines) ? row.engines.filter((n): n is string => typeof n === "string") : typeof row.engine === "string" ? [row.engine] : [];
    if (names.length > 0) attributed = true;
    for (const name of names) counts.set(name, (counts.get(name) ?? 0) + 1);
  }
  const answered = asked.filter((name) => (counts.get(name) ?? 0) > 0);
  console.debug(`[search] engines asked=${asked.join(",")} answered=${answered.join(",")} unresponsive=${unresponsive.filter((n) => asked.includes(n)).join(",")} results=${results.length}`);
  if (results.length > 0 && !attributed) return;
  for (const name of asked) {
    const count = counts.get(name) ?? 0;
    const history = [...(searxngEngineHealth.get(name) ?? []), { ok: count > 0 && !unresponsive.includes(name), count }];
    searxngEngineHealth.set(name, history.slice(-ENGINE_HEALTH_WINDOW));
  }
}

/** `host.integration.call("searxng", "search", { query })`'s real
 * implementation - SearXNG's own `/search?q=...&format=json` (its
 * documented JSON output format, opt-in in a household's own
 * settings.yml the same way a Home Assistant access token is opt-in on
 * their side). Verified 2026-09-06 against a real running SearXNG
 * instance - found and fixed two real gaps in the process (both covered
 * below): a URL sitting behind SSO returns its login page rather than
 * JSON, which `attemptHttpFetch` treats as a normal successful response
 * (a real API answering plain text is not a fetch failure); and Wikipedia
 * answers a direct-topic query via `infoboxes`, not `results` (see
 * `formatSearxngResults`). */
const SEARCH_CACHE_TTL_MS = 5 * 60 * 1000;
const SEARCH_CACHE_MAX_ENTRIES = 200;
const searchCache = new Map<string, { result: SearxngSearchResult; storedAt: number }>();
const searchInFlight = new Map<string, Promise<SearxngSearchResult>>();

export function __resetSearchCacheForTests(): void {
  searchCache.clear();
  searchInFlight.clear();
  __resetSearchBackendsForTests(); // SEARCH-ROTATE-01: the rotation's cache, cooldowns and page cache start empty too
}

type SearchOptions = { kMatched?: boolean; timeRange?: "month"; allowWikipediaFallback?: boolean; safeSearchLevel?: SafeSearchLevel; bypassCache?: boolean; minorBand?: MinorBand; speakerBand?: "child" | "teen" | "adult"; actor?: PersonRow; signal?: AbortSignal; deadlineAt?: number; attemptLimitMs?: number; fallbackSignal?: AbortSignal; fallbackDeadlineAt?: number; supplementary?: boolean };

/** SEARCH-RATING-02 (E): who a search is filtered for and how. The filter runs for every viewer whose band is not adult and for an adult whose own
 * web ceiling is below X; an adult at X (and a caller that names no person and no minor band) runs only the household's deny list, as before. The band
 * still decides which host lists are enabled (SEARCH-RATING-03 moves that to the ceiling). */
type SearchFilter = { band: AgeBand; mode: SafeSearchLevel; actor?: PersonRow };
function searchFilterOf(opts: Pick<SearchOptions, "minorBand" | "speakerBand" | "actor" | "safeSearchLevel">): SearchFilter | undefined {
  const band: AgeBand = opts.minorBand ?? opts.speakerBand ?? "adult";
  // SEARCH-RATING-03 (G): the viewer's web ceiling decides, for a minor band too (a teen raised to X runs no rater here either).
  const applies = searchFilterApplies(band, opts.actor);
  return applies ? { band, mode: searchModeFor(band, opts.safeSearchLevel), ...(opts.actor ? { actor: opts.actor } : {}) } : undefined;
}
/** The part of the search cache key that keeps a result filtered for one person from being served to a person with a different web ceiling or
 * unrated allowance (G, C1, C5). */
function searchFilterKey(opts: Pick<SearchOptions, "minorBand" | "speakerBand" | "actor">): string {
  if (!opts.actor) return "";
  const pass = passForSurface({ actor: opts.actor, band: opts.minorBand ?? opts.speakerBand ?? "adult" });
  return `${pass.ceiling.web}${pass.unrated.has("web") ? "u" : ""}`;
}

export async function searxngSearch(args: unknown, opts: SearchOptions = {}): Promise<SearxngSearchResult> {
  const parentSignal = opts.signal;
  const attemptController = new AbortController();
  const onParentAbort = () => attemptController.abort(parentSignal?.reason);
  if (parentSignal?.aborted) onParentAbort();
  else parentSignal?.addEventListener("abort", onParentAbort, { once: true });
  const fallbackDeadlineAt = opts.deadlineAt ?? Date.now() + ADULT_WRITTEN_WEBSEARCH_DEADLINE_MS;
  const attemptDeadlineAt = Math.min(fallbackDeadlineAt, Date.now() + (opts.attemptLimitMs ?? SEARXNG_ATTEMPT_LIMIT_MS));
  const attemptTimer = setTimeout(() => attemptController.abort(new DOMException("SearXNG attempt deadline exceeded", "TimeoutError")), Math.max(0, attemptDeadlineAt - Date.now()));
  const searchOptions: SearchOptions = { ...opts, signal: attemptController.signal, fallbackSignal: parentSignal, fallbackDeadlineAt, deadlineAt: attemptDeadlineAt };
  try {
    return await searxngSearchWithOptions(args, searchOptions);
  } finally {
    clearTimeout(attemptTimer);
    parentSignal?.removeEventListener("abort", onParentAbort);
  }
}

async function searxngSearchWithOptions(args: unknown, opts: SearchOptions = {}): Promise<SearxngSearchResult> {
  if (opts.bypassCache) return attachSearchPages(await searxngSearchUncached(args, opts), args, opts.minorBand, opts.fallbackSignal, true, searchFilterOf(opts));
  const input = args as { query?: unknown; category?: unknown; read_page?: unknown } | undefined;
  const query = input?.query;
  if (typeof query !== "string" || query.length === 0) return searxngSearchUncached(args, opts);
  const { baseUrl } = requireSearxngSettings();
  const isImages = input?.category === "images";
  const safeLevel = opts.safeSearchLevel ?? "off";
  const minorRequest = opts.speakerBand === "child" || opts.speakerBand === "teen" || opts.minorBand === "child" || opts.minorBand === "teen";
  const safeEngines = safeLevel === "strict" || safeLevel === "moderate" ? await safesearchEnginesFor(baseUrl, isImages ? "images" : "general", opts, minorRequest) : null;
  const rotationPool = !isImages && input?.category !== "videos" ? await webRotationPool(baseUrl, safeLevel, opts, minorRequest) : null;
  const rotated = rotationPool ? pickSearchEngines(rotationPool) : null;
  const wikipedia = rotationPool?.includes("wikipedia") ? ["wikipedia"] : [];
  // SEARCH-TIER-02: the first request asks the rotated web engines only. The
  // wikipedia engine joins the top-up or retry, and only when the first request
  // came back thin (fewer than 3 rows, a row count, no wording read).
  const requestEngines = rotated;
  const keyFor = (tier: "primary" | "widened"): string => [tier, baseUrl.replace(/\/+$/, ""), query, wantsPages(input) ? (wantsSpoken(input as { spoken?: unknown }) ? "page-spoken" : "page") : "", isImages ? "images" : "general", safeLevel, opts.minorBand ?? "adult", searchFilterKey(opts), siteBlockSignature(opts.minorBand ?? "adult"), opts.timeRange ?? "", opts.allowWikipediaFallback === false ? "no-live-fallback" : "", (requestEngines ?? safeEngines ?? []).join(",")].join("\u001f");
  const key = keyFor("primary");
  const widenedKey = keyFor("widened");
  const now = Date.now();
  // A primary entry exists only for a result that did not need widening; a
  // widened result lives under its own tier token, so neither answers for the other.
  for (const candidate of [key, widenedKey]) {
    const cached = searchCache.get(candidate);
    if (cached && now - cached.storedAt < SEARCH_CACHE_TTL_MS) return cached.result;
    if (cached) searchCache.delete(candidate);
  }
  const running = searchInFlight.get(key);
  if (running) return running;
  let widened = false;
  const searchRows = async (): Promise<SearxngSearchResult> => {
    const asked = (requestEngines ?? []).filter((name) => name !== "wikipedia");
    // THIN-GROUND-01 part 2: the one retry. Engines SearXNG reports unresponsive
    // are benched as the response is read; when nothing came back, the next
    // engines from the pool (never ones already asked) get one more request. The
    // first request leaves the Wikipedia fallback for the retry to try.
    const next = rotationPool && asked.length > 0 ? pickSearchEngines(rotationPool, asked) : [];
    let result: SearxngSearchResult;
    try {
      result = await searxngSearchUncached(args, { ...opts, safeEngines: requestEngines ?? safeEngines, ...(next.length > 0 ? { allowWikipediaFallback: false } : {}) });
    } catch (err) {
      if (!(err instanceof HostError && err.code === "search_unavailable") || next.length === 0) throw err;
      const retryNext = pickSearchEngines(rotationPool!, asked);
      widened = true;
      if (retryNext.length === 0) {
        // SEARCH-EMPTY-FAST-01: nothing unbenched is left, so the one retry asks the pool ignoring the bench, after a short wait.
        const last = lastResortEngines(rotationPool!);
        if (last.length > 0 && callerAborted(opts) === false) {
          await pauseBeforeRetry(opts.fallbackSignal);
          try {
            const again = await searxngSearchUncached(args, { ...opts, safeEngines: last, supplementary: true });
            if (again.rows.length > 0) return again;
          } catch (retryErr) {
            if (callerAborted(opts)) throw retryErr;
          }
        }
        // Benching during the request emptied the pool: the first request left the
        // Wikipedia fallback for a retry that cannot happen, so try it here.
        const fallback = (opts.allowWikipediaFallback ?? true) && opts.speakerBand === "adult" ? await tryWikipediaFallback(query, opts.fallbackSignal, opts.fallbackDeadlineAt ?? opts.deadlineAt, opts.speakerBand) : null;
        if (fallback) return fallback;
        throw err;
      }
      return searxngSearchUncached(args, { ...opts, safeEngines: [...retryNext, ...wikipedia] });
    }
    if (!rotationPool || !requestEngines || requestEngines.length === 0 || result.rows.length >= 3) return result;
    const more = pickSearchEngines(rotationPool, asked);
    widened = true;
    if (more.length === 0 && wikipedia.length === 0) {
      // SEARCH-EMPTY-FAST-01: an empty answer with no unasked engine left (the rest benched, or silently throttled) is not final:
      // one retry after a short jittered wait asks the pool ignoring the bench.
      if (result.rows.length === 0 && callerAborted(opts) === false) {
        const last = lastResortEngines(rotationPool);
        if (last.length > 0) {
          await pauseBeforeRetry(opts.fallbackSignal);
          try {
            const again = await searxngSearchUncached(args, { ...opts, safeEngines: last, supplementary: true });
            if (again.rows.length > 0) return again;
          } catch (retryErr) {
            if (callerAborted(opts)) throw retryErr;
          }
        }
      }
      const fallback = result.text === SEARXNG_NO_RESULTS_TEXT && (opts.allowWikipediaFallback ?? true) && opts.speakerBand === "adult" && next.length > 0 ? await tryWikipediaFallback(query, opts.fallbackSignal, opts.fallbackDeadlineAt ?? opts.deadlineAt, opts.speakerBand) : null;
      return fallback ?? result;
    }
    // SEARCH-HEALTH-02: a failed top-up never fails an answer that already has
    // rows, and a supplementary request records no service sample.
    let second: SearxngSearchResult;
    try {
      second = await searxngSearchUncached(args, { ...opts, safeEngines: [...more, ...wikipedia], supplementary: true });
    } catch (err) {
      if (err instanceof HostError && (err.code === "search_unavailable" || err.code === "network_unreachable") && opts.fallbackSignal?.aborted !== true) return result;
      throw err;
    }
    const rows = dedupeRows([...result.rows, ...second.rows]);
    return { text: [result.text, second.text].filter((value) => value !== SEARXNG_NO_RESULTS_TEXT && value !== NOTHING_SUITABLE_HINT).join("\n"), rows };
  };
  const promise = (async () => attachSearchPages(await searchRows(), args, opts.minorBand, opts.fallbackSignal, false, searchFilterOf(opts)))().then((result) => {
    // A search that wanted pages and got none (a rate limit, a timeout, a
    // robots decline) is not cached: a retry should try the pages again.
    if (result.rows.length > 0 && (!wantsPages(input) || (result.pages?.length ?? 0) > 0)) {
      if (searchCache.size >= SEARCH_CACHE_MAX_ENTRIES) searchCache.delete(searchCache.keys().next().value!);
      searchCache.set(widened ? widenedKey : key, { result, storedAt: Date.now() });
    }
    return result;
  }).finally(() => searchInFlight.delete(key));
  searchInFlight.set(key, promise);
  return promise;
}

// The same protocol/credential/hash stripping formatResult() and
// formatInfobox() never had to do (they only ever produce a string for
// the model to read, never a URL a client might navigate to) - `rows`
// ships a real url field a client can act on, so both row builders below
// reuse this rather than trusting whatever SearXNG sent back.
function safeRowUrl(value: unknown): string | null {
  if (typeof value !== "string") return null;
  try {
    const parsed = new URL(value);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
    parsed.username = "";
    parsed.password = "";
    parsed.hash = "";
    return parsed.toString();
  } catch {
    return null;
  }
}

// One row from an ordinary search result - the same title/url/content
// reads formatResult() uses for `text`, plus the image fields `rows`
// alone carries for an image search.
function resultToRow(raw: unknown, isImages: boolean): SearxngRow | null {
  const row = raw as { title?: unknown; url?: unknown; content?: unknown; category?: unknown; template?: unknown; img_src?: unknown; thumbnail_src?: unknown };
  if (typeof row.title !== "string" || typeof row.url !== "string") return null;
  const url = safeRowUrl(row.url);
  if (!url) return null;
  return {
    title: row.title,
    url,
    snippet: typeof row.content === "string" ? row.content : null,
    ...(typeof row.category === "string" ? { category: row.category } : {}),
    ...(typeof row.template === "string" ? { template: row.template } : {}),
    ...(isImages ? { image: safeRowUrl(row.img_src), thumbnail: safeRowUrl(row.thumbnail_src) } : {}),
  };
}

// SEARCH-ROWS-01 (#169): one row from an infobox, the same field reads
// formatInfobox() already uses for `text` (`infobox` for title, `id`
// then `urls[0].url` for url, `content` for snippet) rather than
// re-deriving them - `rows` used to never read `value.infoboxes` at all,
// so a direct-topic query SearXNG answers entirely through an infobox
// (the Wikipedia-knowledge-panel case formatInfobox()'s own doc comment
// describes) reached the model with nothing but whatever generic,
// usually snippet-less `results` came alongside it.
function infoboxToRow(raw: unknown): SearxngRow | null {
  const box = raw as SearxngInfobox;
  if (typeof box?.infobox !== "string" || box.infobox.length === 0) return null;
  const firstUrl = Array.isArray(box.urls) ? (box.urls[0] as { url?: unknown } | undefined)?.url : undefined;
  // #171 (verdict in docs/dev.md): an infobox with content but no usable
  // url survives as uncited context (url null, no [n]), never dropped.
  const url = safeRowUrl(typeof box.id === "string" ? box.id : firstUrl);
  const snippet = typeof box.content === "string" && box.content.length > 0 ? box.content : null;
  if (!url && !snippet) return null;
  return { title: box.infobox, url, snippet };
}

// Shared by both rows passes (infoboxes first, then results) - the same
// bounds-check/build/skip/push shape appendFormatted() already uses for
// `text`, so the 8-row cap is one counter shared across both passes, not
// a second one that could silently drift from it.
function appendRows(items: unknown, cap: number, n: number, out: SearxngRow[], build: (raw: unknown) => SearxngRow | null): number {
  if (!Array.isArray(items)) return n;
  for (const raw of items) {
    if (n >= cap) break;
    const row = build(raw);
    if (!row) continue;
    n += 1;
    out.push(row);
  }
  return n;
}

async function searxngSearchUncached(args: unknown, opts: SearchOptions & { safeEngines?: string[] | null } = {}): Promise<SearxngSearchResult> {
  // SEARCH-FALLBACK-01: `opts` is never part of the recipe's own public
  // `args` schema (a model can never set it) - the one caller that
  // needs to turn the fallback off is `searxngHealth.ts`'s own canary,
  // which calls this function directly, never through `integration.call`.
  // A review, 2026-09-24, caught the first cut always allowing the
  // fallback: the canary's own "Earth" query, chosen specifically
  // because it is "guaranteed to return something," meant a genuine
  // SearXNG outage got silently answered by Wikipedia instead, then
  // read back as `ok` and resolved the very issue this same call had
  // just raised one line earlier - defeating SEARCH-HEALTH-01's own
  // detection, built the same day, for the one caller whose whole job
  // is detecting exactly that.
  const allowWikipediaFallback = opts.allowWikipediaFallback ?? true;
  const input = args as { query?: unknown; category?: unknown; read_page?: unknown } | undefined;
  const query = input?.query;
  if (typeof query !== "string" || query.length === 0) {
    throw new HostError("invalid_input", `searxng search needs a string "query" argument`);
  }
  const { baseUrl } = requireSearxngSettings();
  const isImages = input?.category === "images";
  const category = isImages ? "&categories=images" : "";
  // SEARCH-SAFE-01 (Jesse's own ruling, 2026-09-24, superseding the
  // age-band-only first cut): today's request carried no safesearch
  // level at all, so a child's search ran exactly as unfiltered as an
  // adult's. The real level is `search.safe_search`, a per-person
  // setting (commons spec) resolved against the speaker's own band when
  // it is "default" - `createHost`'s own `actor` is the one source,
  // resolved there and threaded through as `opts.safeSearchLevel`
  // (never trusted from a package's own args, the same floor as
  // `category` above). Default by band: child strict, teen moderate,
  // adult off - an adult may choose their own; only an adult may change
  // a child's or teen's (settings.ts's own `assertCanSetSafeSearch`); a
  // child or teen can never loosen their own below their band default,
  // enforced at write time, not read time. No image floor: images
  // follow the person's own level like everything else, on the
  // owner's own instruction this session, withdrawing the first cut's
  // floor. An absent level (the health canary's own direct call, never
  // a household turn) defaults to off - it never resolves to a real
  // reply, so there is no household member to protect.
  const safesearchLevel = safeSearchNumericLevel(opts.safeSearchLevel ?? "off");
  // Only "strict" and "moderate" also name safe engines explicitly;
  // "off" is a real, deliberate choice for this person and gets no
  // engine filter at all. For strict/moderate, name only the engines
  // this instance's own /config marks safesearch-capable and enabled,
  // for the category this request actually runs (SearXNG excludes
  // nothing on its own when an enabled engine simply doesn't support
  // the level sent - verified against a real household instance's
  // /config, 2026-09-24: `engines` is an array of {name, enabled,
  // safesearch, categories, ...}, no other field names this). The
  // safesearch level above is still sent and still the floor even when
  // this list is empty or unavailable - never blocking a search
  // outright over a filter that couldn't be built.
  const safeEngines = opts.safeEngines !== undefined ? opts.safeEngines : opts.safeSearchLevel === "strict" || opts.safeSearchLevel === "moderate" ? await safesearchEnginesFor(baseUrl, isImages ? "images" : "general", opts) : null;
  const engines = safeEngines && safeEngines.length > 0 ? `&engines=${encodeURIComponent(safeEngines.join(","))}` : "";
  const url = `${baseUrl.replace(/\/+$/, "")}/search?q=${encodeURIComponent(query)}&format=json${category}&safesearch=${safesearchLevel}${engines}${opts.timeRange ? `&time_range=${opts.timeRange}` : ""}`;
  let searchToken = consumeSearxngRequestToken();
  // RESEARCH-TIER-01: a research run's next search waits for its turn at Home's own pace (a burst of three, then one about every
  // six seconds) instead of failing the round; a person doing this by hand would simply wait too.
  for (let waited = 0; !searchToken && currentResearchBudget() && waited < RESEARCH_SEARCH_WAIT_MS; waited += TIMEOUTS.researchSearchPaceStepMs) {
    await new Promise((resolve) => setTimeout(resolve, TIMEOUTS.researchSearchPaceStepMs));
    searchToken = consumeSearxngRequestToken();
  }
  if (!searchToken) {
    throw new HostError("rate_limited", "Web search is rate-limited - try again shortly");
  }
  // No retry, unlike getHomeAssistantState's own GET - a code review
  // (2026-09-06) found the retry doubled this call's own worst case to
  // ~20s (SEARXNG_TIMEOUT_MS twice plus the retry delay) on top of
  // `llm_complete`'s own real inference time, still ahead of it in the
  // same recipe. A slow SearXNG round trip (it fans out to several real
  // engines and waits on the slowest) is a real answer taking a while,
  // not the transient blip a retry is meant to paper over the way a
  // flaky LAN hop to Home Assistant is - retrying it just waits twice as
  // long for the identical result.
  // SEARCH-HEALTH-01 (docs/dev.md, docs/plans/search-resilience-
  // 2026-09-24.md): "the one choke point (packageHost.ts searxngSearch)
  // records [search's state] on each call" - wraps the real SearXNG
  // network work below (the search request and its response only) so
  // every real outcome, success or failure, updates the same Repairs
  // rows `searxngHealth.ts`'s own periodic canary already uses
  // (`searchHealthState.ts`'s shared `recordSearchHealth()`), never
  // waiting for the next scheduled probe to notice a live person's own
  // search just failed or just started working again. A self-imposed
  // `rate_limited` throw is never a health signal - it means WE chose
  // not to send the request, not that SearXNG itself is having
  // trouble - so it is excluded and rethrown unchanged. Deliberately
  // does NOT wrap the `read_page` fetch below: fetching an arbitrary
  // linked page can fail for reasons that have nothing to do with
  // SearXNG at all (the target site blocking the request, non-HTML
  // content, its own rate limit) - a review, 2026-09-24, caught the
  // first cut of this wrapping that fetch too, misreporting SearXNG as
  // down over a problem on some other site entirely.
  let text: string;
  let rows: SearxngRow[];
  try {
    const remaining = opts.deadlineAt === undefined ? SEARXNG_TIMEOUT_MS : Math.max(1, Math.min(SEARXNG_TIMEOUT_MS, opts.deadlineAt - Date.now()));
    const result = await attemptHttpFetch(url, "GET", {}, undefined, remaining, undefined, { signal: opts.signal, connectTimeoutMs: SEARXNG_CONNECT_LIMIT_MS });
    if (result.ok) {
      const value = expectJsonObject(
        result.value,
        baseUrl,
        "check the SearXNG URL in Settings (a URL that redirects to a login page, or an instance with JSON output disabled, both look like this)",
      );
      // SEARCH-ROWS-01 (#169): infoboxes first, then results, sharing
      // the one 8-row cap - the same order and shape formatSearxngResults()
      // already uses for `text` (appendFormatted(), just above it), so
      // the two can no longer silently diverge the way they did before
      // this fix (`text` read `value.infoboxes`, `rows` never did).
      rows = [];
      const rowsAfterInfoboxes = appendRows(value.infoboxes, 8, 0, rows, infoboxToRow);
      appendRows(value.results, 8, rowsAfterInfoboxes, rows, (raw) => resultToRow(raw, isImages));
      text = formatSearxngResults(value);
      // SEARCH-EMPTY-01 (docs/dev.md, docs/plans/search-resilience-
      // 2026-09-24.md): SearXNG already reports the problem on every
      // response - `unresponsive_engines`, an array of `[engine name,
      // reason]` pairs ("Suspended: too many requests", "Suspended:
      // CAPTCHA") for every upstream engine it could not use this
      // request. Genuinely nothing to answer from (the same
      // `SEARXNG_NO_RESULTS_TEXT` signal `formatSearxngResults` already
      // computes across BOTH `results` and `infoboxes` - never re-derived
      // narrower here, which would wrongly fail a real infobox-only answer
      // just because some other, unrelated engine was also suspended)
      // with at least one suspended engine is search actually failing,
      // not a real "nothing found". The exact gap the live household
      // conversation (conv-19awhetzdf, 2026-09-24) fell into: an empty
      // result read as a plain "succeeded" outcome, and the phrasing
      // round answered from its own knowledge instead, wrongly and
      // confidently. Thrown here, the one choke point every websearch
      // call already passes through, rather than checked per caller.
      const unresponsiveNames = Array.isArray(value.unresponsive_engines)
        ? value.unresponsive_engines.flatMap((raw: unknown) => Array.isArray(raw) && typeof raw[0] === "string" ? [raw[0]] : [])
        : [];
      for (const name of unresponsiveNames) {
        if ((searxngBenchedUntil.get(name) ?? 0) <= Date.now()) console.warn(`[search] engine ${name} benched for ${SEARXNG_ENGINE_BENCH_MS / 60000} minutes: it reported itself unavailable`);
        searxngBenchedUntil.set(name, Date.now() + SEARXNG_ENGINE_BENCH_MS);
      }
      recordEngineHealth(opts.safeEngines, value, unresponsiveNames);
      const unresponsiveEngines = unresponsiveNames.length > 0;
      // SEARCH-HEALTH-02: one suspended upstream engine among several is
      // routine and says nothing about whether search works; the service
      // sample is an access wall only when nothing usable came back (the
      // same SEARXNG_NO_RESULTS_TEXT signal, results and infoboxes both)
      // (rows returned means usable, even if every asked engine listed
      // as unresponsive). Engine-level
      // bench and health tracking above stay per engine, unchanged.
      const accessWall = unresponsiveEngines && text === SEARXNG_NO_RESULTS_TEXT;
      if (!opts.supplementary) void recordServiceOutcome("searxng", { ok: !accessWall, error: accessWall ? new Error("captcha or service access wall") : undefined });
      if (text === SEARXNG_NO_RESULTS_TEXT && unresponsiveEngines) {
        // THIN-1D: this message is the stored outcome's raw detail (read by
        // the admin indicator, THIN-1E). It never reaches the model or a
        // household member; the reply's note is the model's own words, told
        // only the code's failure kind (turnMachine/nodes/lookupFallback.ts).
        throw new HostError("search_unavailable", "Search isn't working right now.");
      }
      // SEARCH-FALLBACK-01: "when SearXNG is down or returns nothing" -
      // the "returns nothing" half. A genuinely empty result with no
      // engine trouble is never a health problem (SEARCH-EMPTY-01's own
      // distinction, unchanged) - it just, on its own, has nothing to
      // answer a household member's question from, and Wikipedia is
      // one more real chance to before giving up.
      if (text === SEARXNG_NO_RESULTS_TEXT && !allowWikipediaFallback && opts.kMatched && opts.speakerBand === "adult") {
        // KS-02: the library answered, so the live Wikimedia call that would have run is skipped.
        bumpReferenceCounter("wikimedia_live_skipped_k_match", "adult");
      }
      if (text === SEARXNG_NO_RESULTS_TEXT && allowWikipediaFallback) {
        const fallback = await tryWikipediaFallback(query, opts.fallbackSignal, opts.fallbackDeadlineAt ?? opts.deadlineAt, opts.speakerBand);
        if (fallback) {
          // A review, 2026-09-24, caught the first cut returning here
          // before this call - SearXNG really did just answer "ok"
          // (empty, but no engine trouble), and skipping this meant a
          // real recovery (an issue open from a PRIOR call) never got
          // resolved just because Wikipedia happened to have this
          // one query's own answer.
          await recordSearchHealth({ kind: "ok" });
          return fallback;
        }
      }
    } else {
      throw result.error;
    }
  } catch (err) {
    if (err instanceof HostError && err.code === "rate_limited") throw err;
    // SEARCH-HEALTH-02: our own cancelled turn or spent turn budget is not a
    // SearXNG failure: no sample, no issue, like rate_limited.
    const ownAbort = (opts.fallbackSignal?.aborted === true || (opts.fallbackDeadlineAt !== undefined && Date.now() >= opts.fallbackDeadlineAt - 50)) && /abort|timed out|timeout|deadline/i.test(`${(err as Error)?.name ?? ""} ${(err as Error)?.message ?? ""}`);
    if (ownAbort) throw err;
    if (opts.supplementary) throw err;
    if (err instanceof HostError && err.code === "search_unavailable") {
      await recordSearchHealth({
        kind: "degraded",
        detail: "SearXNG reports its own search engines are currently suspended (too many requests, or a CAPTCHA) - this usually clears on its own within a while. If it doesn't, check which engines are enabled in SearXNG's own settings.",
      });
    } else {
      await recordSearchHealth({
        kind: "down",
        detail: `${err instanceof Error ? err.message : String(err)} Check the SearXNG address in Settings, AI and media, Search and web.`,
      });
      void recordServiceOutcome("searxng", { ok: false, error: err });
    }
    // SEARCH-FALLBACK-01: "when SearXNG is down" - the other half. Tried
    // AFTER recording SearXNG's own real health (a household still needs
    // to know SearXNG itself is broken, whether or not Wikipedia happens
    // to answer this one question) and never for a self-imposed
    // rate_limited throw (excluded above, before this point - that means
    // WE chose not to send the request, not that SearXNG failed), and
    // never for any error OTHER than a confirmed network/availability
    // failure (`network_unreachable`, `search_unavailable`) - a review,
    // 2026-09-24, caught the first cut falling back for ANY thrown
    // error, including a genuine bug in the parsing above (a future
    // regression in `expectJsonObject`/`formatSearxngResults`/the row
    // mapping), which would have silently masked a real code defect as
    // a clean Wikipedia answer instead of the loud failure a bug needs.
    if (allowWikipediaFallback && err instanceof HostError && (err.code === "network_unreachable" || err.code === "search_unavailable")) {
      const fallback = await tryWikipediaFallback(query, opts.fallbackSignal, opts.fallbackDeadlineAt ?? opts.deadlineAt, opts.speakerBand);
      if (fallback) return fallback;
    }
    throw err;
  }
  await recordSearchHealth({ kind: "ok" });
  return { text, rows };
}

/** THIN-4A (docs/design/RULES.md rule 7): the pages budget. One search
 * reads at most this many result pages, in rank order, at the same moment
 * (each also goes through the per-host pace, robots check and SSRF guard
 * in searxngPageRead). The reasoning is in docs/dev.md. */
export const SEARCH_PAGES_MAX = 3;
/** GROUNDED-ANSWERS-01: extra sites a plain search may try, one wave at a time, when fewer than SEARCH_PAGES_MAX pages could be read. */
export const SEARCH_PAGES_BACKFILL = 2;
/** Characters of page text kept per page for the model (three pages stay
 * well inside the tool message's budget). */
const SEARCH_PAGE_TEXT_CHARS = 2_500;
/** THIN-4F (rule 13): a spoken turn's first word is due in 3 s, and the
 * answering round re-reads every character of evidence (about 4 to 5 s for
 * 1,000 to 1,800 tokens on the laptop engine), so a spoken search reads
 * fewer pages and keeps less of each. */
export const SEARCH_PAGES_MAX_SPOKEN = 2;
export const SEARCH_PAGE_TEXT_CHARS_SPOKEN = 500;

/** A recipe interpolates every argument to a string, so `read_page`
 * arrives from a package as "true" (an unset one stays the literal
 * "{read_page}"); a direct caller may pass the boolean. */
function wantsPages(input: { read_page?: unknown } | undefined): boolean {
  return input?.read_page === true || input?.read_page === "true";
}

/** One entry per url (a row with no url is keyed by its title and
 * snippet): an engine mix can return the same page several times, and
 * each copy would take a source number and a page fetch. */
export function dedupeRows(rows: SearxngRow[]): SearxngRow[] {
  const seen = new Set<string>();
  return rows.filter((row) => {
    const key = row.url ?? `${row.title}\u001f${row.snippet ?? ""}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/** The whole page-reading step of one search gives up after this long and
 * keeps whatever pages arrived, so a slow site costs the step's budget and
 * not the answer (the tool node still owns the final deadline). */
let searchPagesBudgetMs = 6_000;

export function __setSearchPagesBudgetForTests(ms: number | null): void {
  searchPagesBudgetMs = ms ?? 6_000;
}

/** With `read_page: true`, read the top result pages and attach them.
 * Runs after the SearXNG request is done and health is recorded, never
 * inside its try/catch: a page failing for its own reasons is never a
 * SearXNG health signal, and that row simply keeps its snippet. The
 * pages are requested together, at most one per site, at most
 * SEARCH_PAGES_MAX requests in all (a failed one still counts), and only
 * the ones that finish inside the step's time budget are kept. GROUNDED-
 * ANSWERS-01: a plain search that read fewer than SEARCH_PAGES_MAX pages
 * tries up to SEARCH_PAGES_BACKFILL more sites, one wave at a time. */
async function attachSearchPages(found: SearxngSearchResult, args: unknown, minorBand?: MinorBand, signal?: AbortSignal, temporary = false, filter?: SearchFilter): Promise<SearxngSearchResult> {
  const input = args as { category?: unknown; read_page?: unknown; spoken?: unknown } | undefined;
  // RESEARCH-CLOCK-01: a research run's first searches read only their top two pages (cheap first); later searches read three.
  const researchStart = currentResearchBudget();
  // RESEARCH-PAGES-01 (senior review, 2026-11-01): a research search reads up to four pages at once, each kept up to 8,000 characters
  // (the writer gets the chosen sections and the notes, not raw pages, so the length costs reading time only).
  const pagesMax = wantsSpoken(input) ? SEARCH_PAGES_MAX_SPOKEN : researchStart ? RESEARCH_PAGES_PER_SEARCH : SEARCH_PAGES_MAX;
  const pageChars = wantsSpoken(input) ? SEARCH_PAGE_TEXT_CHARS_SPOKEN : researchStart ? RESEARCH_PAGE_TEXT_CHARS : SEARCH_PAGE_TEXT_CHARS;
  const deduped = { ...found, rows: dedupeRows(found.rows) };
  const floor = (value: SearxngSearchResult): SearxngSearchResult => filter ? floorSearchResult(value, filter.band, { mode: filter.mode, ...(filter.actor ? { actor: filter.actor } : {}) }) : dropBlockedSites(value, minorBand ?? "adult");
  const result = floor(deduped);
  if (!wantsPages(input) || input?.category === "images" || input?.category === "videos") return result;
  const hosts = new Set<string>();
  const candidates: SearxngRow[] = [];
  const runBudget = currentResearchBudget();
  // GROUNDED-ANSWERS-01: a plain search that cannot read three pages tries up to two more sites, one wave at a time, so a refusing site, a
  // page with no readable text or a dead link does not leave the model on snippets. Never for a spoken or research search (own budgets).
  const backfillMax = !runBudget && !wantsSpoken(input) ? SEARCH_PAGES_BACKFILL : 0;
  for (const row of result.rows) {
    if (candidates.length >= pagesMax + backfillMax) break;
    if (!row.url) continue;
    let host: string;
    try {
      host = new URL(row.url).hostname;
    } catch {
      continue;
    }
    // A video page is never read: Home may not fetch a live video host, and it holds no article.
    if (isLiveVideoName(host)) continue;
    if (hosts.has(host)) continue;
    // RESEARCH-TIER-01: a research run shares one page budget across its searches (40 pages, 4 per site, a refusing site skipped).
    // Social and video hosts are never candidates of a research run (they refuse bots and hold no article).
    if (runBudget && (isUnreadableHost(host) || !researchPageAllowed(runBudget, host))) continue;
    hosts.add(host);
    candidates.push(row);
  }
  // Every search reads its pages at the same moment (SEARCH-PAGES-PARALLEL-01, below): they are all on different sites, so no site is asked
  // twice at once; a 403, a 429 or the pace running out ends that page only, and the step's time budget (a research run's cut-off time)
  // ends the reading wherever it is. A page already in flight at the budget is abandoned (it keeps its own 10 second timeout)
  // and that row keeps its snippet.
  const deadline = Math.min(Date.now() + (runBudget ? Math.max(searchPagesBudgetMs, RESEARCH_PAGE_STEP_MS) : searchPagesBudgetMs), runBudget?.deadlineAt ?? Infinity);
  const pages: SearxngPage[] = [];
  let first: PageReadResult | undefined;
  const readOne = async (row: SearxngRow): Promise<{ page: SearxngPage; doc: PageReadResult } | "stop" | null> => {
    if (signal?.aborted) return "stop";
    const remaining = deadline - Date.now();
    if (remaining <= 0) return "stop";
    // SEARCH-ROTATE-01: an adult's plain page read from the last hour is not fetched again (no pace, no site request).
    const cacheable = !minorBand && !filter && !temporary;
    const cachedDoc = cacheable ? pageCacheGet<PageReadResult>(row.url!) : undefined;
    if (cachedDoc) {
      const cachedText = cachedDoc.text.trim().slice(0, pageChars);
      if (!cachedText) return null;
      if (runBudget?.noteJob) runBudget.noteJob({ url: row.url!, title: cachedDoc.title || row.title || "", text: cachedDoc.text });
      return { page: { url: row.url!, title: cachedDoc.title || row.title, text: cachedText }, doc: cachedDoc };
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    const rowHost = runBudget ? new URL(row.url!).hostname : "";
    if (runBudget) {
      if (runBudget.declinedHosts.has(rowHost)) return null;
      await waitForHostPace(runBudget, rowHost);
      notePageRead(runBudget, rowHost);
    }
    try {
      const read = searxngPageRead({ url: row.url! }, signal, minorBand, { temporary, ...(filter ? { keepHtml: true } : {}) });
      read.catch(() => {}); // an abandoned read that fails later is not an unhandled rejection
      const rawDoc = await Promise.race([
        read,
        new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), Math.max(0, deadline - Date.now())); }),
      ]);
      if (!rawDoc) return "stop";
      // The start of the page's HTML is for the rater only (the page's own adult label); it is taken off before anything else sees the document.
      const { html_head: markup, ...doc } = rawDoc;
      if (cacheable) pageCachePut(row.url!, doc);
      const text = doc.text.trim().slice(0, pageChars);
      if (!text) return null;
      // RESEARCH-NOTES-01: a research run's light model starts reading the page's whole text now, beside the other pages and the next round.
      if (runBudget?.noteJob) runBudget.noteJob({ url: row.url!, title: doc.title || row.title || "", text: doc.text });
      const page: SearxngPage = { url: row.url!, title: doc.title || row.title, text };
      if (markup) pageMarkup.set(page, markup);
      return { page, doc };
    } catch (err) {
      if (err instanceof PageDeclinedError) {
        // A site refused: a research run reads no more pages from THAT site and goes on with the others (owner ruling 2026-11-01).
        if (runBudget) noteDeclined(runBudget, new URL(row.url!).hostname);
        return null;
      }
      if (err instanceof HostError && err.code === "rate_limited") return "stop"; // Home's own page pace ran out: this search stops reading, the run goes on
      return null; // Any other failure falls back to the row's own snippet.
    } finally {
      clearTimeout(timer);
    }
  };
  // SEARCH-PAGES-PARALLEL-01 (owner ask 2026-12-08): a plain search reads its pages at the same moment too. Measured the same day: three pages one
  // after another took about 1.4 s of a 2.7 s search (one page is 0.1 to 0.5 s). The candidates are on different sites (one per site above), the
  // pages still pass Home's own page pace and keep their own timeout and the step's time budget, and the request count is the same, so no site is
  // asked twice. A refusal or the pace running out ends that page only; the others are kept, in rank order.
  // Waves: the first `pagesMax` sites at once; each later wave asks for as many sites as pages are still missing, never past `pagesMax + backfillMax`
  // requests in all. The time budget or the page pace running out ("stop") ends the reading.
  let nextCandidate = 0;
  let attempts = 0;
  let halted = false;
  while (!halted && pages.length < pagesMax && nextCandidate < candidates.length && attempts < pagesMax + backfillMax) {
    const take = Math.min(pagesMax - pages.length, pagesMax + backfillMax - attempts, candidates.length - nextCandidate);
    const wave = candidates.slice(nextCandidate, nextCandidate + take);
    nextCandidate += take;
    attempts += take;
    const read = await Promise.all(wave.map((row) => readOne(row)));
    for (const item of read) {
      if (item === "stop") halted = true;
      if (item === null || item === "stop") continue;
      first ??= item.doc;
      pages.push(item.page);
    }
  }
  if (pages.length === 0) return result;
  const withPages = { ...result, ...(first ? { page: first } : {}), pages };
  return floor(withPages);
}

/** MINOR-SEARCH-01e-8: a grown-up's results drop only what the household's always-block list names (and any
 * adult list the household turned on). Lists still loading never hold an adult, so this fails open for them. */
function dropBlockedSites(result: SearxngSearchResult, band: AgeBand = "adult"): SearxngSearchResult {
  // SEARCH-RATING-03: reached only for a viewer the filter does not run for (a web ceiling of X). `siteBlocksActive` and `urlAllowedFor` read the
  // viewer from the block viewer (`runAsBlockViewer`, set around every package call), so a person below X gets their lists through the filter, never here.
  if (!siteBlocksActive(band)) return result;
  const rows = result.rows.filter((row) => urlAllowedFor(band, row.url));
  const pages = result.pages?.filter((page) => urlAllowedFor(band, page.url));
  const pageOk = !result.page || urlAllowedFor(band, (result.page as { url?: string }).url);
  const dropped = (result.rows.length - rows.length) + ((result.pages?.length ?? 0) - (pages?.length ?? 0));
  if (dropped === 0 && pageOk) return result;
  const { page: _page, pages: _pages, ...rest } = result;
  const text = rows.length === result.rows.length ? result.text : rows.length === 0 ? NOTHING_SUITABLE_HINT : rows.map((row, i) => `${i + 1}. ${row.title}${row.url ? ` (${row.url})` : ""}${row.snippet ? ` - ${row.snippet}` : ""}`).join("\n");
  return { ...rest, text, rows, ...(pageOk && result.page ? { page: result.page } : {}), ...(pages && pages.length > 0 ? { pages } : {}), ...(dropped > 0 ? { floor_dropped: (result.floor_dropped ?? 0) + dropped } : {}) };
}

/** THIN-4C (docs/design/RULES.md rules 0 and 7): everything fetched for a
 * child or teen passes the same deterministic floor the model's own output
 * passes (the spec's checkSafety with isMinor, which includes the prompt
 * injection detector) before it can reach their model call. A result row
 * whose title or snippet trips a detector is dropped; a page whose text
 * trips one is dropped and its row keeps the clean snippet. No learned
 * component, and the Wikipedia fallback's rows go through the same call.
 * `floor_dropped` counts the drops for the turn's trace. The check is
 * silent (no parent notice, no log of the text): it is about what we
 * fetched, not about what the person said. */
/** The household's picked web sources for one band, run and blended: the single place a web search (the websearch tool and
 * the search palette's Web tab) chooses sources, keeps a guest off ddgs and hands a minor's rows to the floor. WEB-TAB-01. */
export async function searchPickedWebSources(p: { args: unknown; band: AgeBand; role: string; spoken: boolean; temporary: boolean; searxOpts: SearchOptions; signal?: AbortSignal; deadlineAt?: number; imagesOrVideos?: boolean }): Promise<SearxngSearchResult> {
  const sources = p.imagesOrVideos ? (["searxng"] as WebSourceId[]) : webSourcesFor(p.band, p.temporary, p.spoken).filter((id) => !(id === "ddgs" && p.role === "guest")); // SEARCH-DDGS-01: a guest carries no age signal, so ddgs stays closed for them
  if (sources.length === 0) return { text: NO_SOURCE_FOR_BAND_TEXT, rows: [] };
  // SEARCH-RATING-02: each source floors its own rows (searxngSearch, ddgsSearch) and the blend is floored again, so a source whose list the filter
  // emptied is noted here and the blended answer, when nothing is left, carries the "nothing suitable" hint instead of "No web search results were found." (C10).
  const filter = searchFilterOf({ ...p.searxOpts, speakerBand: p.searxOpts.speakerBand ?? (p.band as SearchOptions["speakerBand"]), ...(isMinorBand(p.band) ? { minorBand: p.band as MinorBand } : {}) });
  let sawFiltered = false;
  const track = <T extends { text: string; floor_dropped?: number; filtered_empty?: true }>(found: T): T => {
    if (filter && (found.filtered_empty === true || (found.floor_dropped ?? 0) > 0 || found.text === NOTHING_SUITABLE_HINT)) sawFiltered = true;
    return found;
  };
  const finish = (found: SearxngSearchResult): SearxngSearchResult => (filter && sawFiltered && found.rows.length === 0 ? { ...found, text: NOTHING_SUITABLE_HINT, filtered_empty: true } : found);
  const rowsOnly = { ...(p.args as object), read_page: false };
  const asked = p.args as { query?: unknown; category?: unknown } | undefined;
  const plainQuery = typeof asked?.query === "string" && asked.query.trim() !== "" && (asked.category === undefined || asked.category === "general");
  // SEARCH-ROTATE-01: a plain household (one SearXNG, no research run) keeps its direct path while SearXNG is healthy; a research run,
  // a second picked source, or a SearXNG that is cooling down goes through the rotation so no one backend takes every search.
  const adultPlain = !p.imagesOrVideos && plainQuery && p.band === "adult" && p.role !== "guest";
  const wikimediaMode = adultPlain ? effectiveMode("wikimedia", "adult") : "closed";
  const hostedOn = adultPlain && Boolean(hostedSearchKey()) && hostedSearchAllowed("adult");
  const hasExtras = wikimediaMode === "live" || wikimediaMode === "mix" || hostedOn;
  const rotate = plainQuery && !p.imagesOrVideos && (sources.length > 1 || currentResearchBudget() !== undefined || (hasExtras && !backendAvailable("searxng")));
  // The extra backends an adult's search may turn to (the live Wikimedia search, a configured hosted key). They answer only when
  // another backend is thin, walled off or cooling down, never beside a healthy one that already gave enough rows.
  const extras: BackendAdapter[] = [];
  if (rotate && (wikimediaMode === "live" || wikimediaMode === "mix")) extras.push({ id: "wikimedia", search: (query) => wikimediaSearchRows(query, p.signal, p.deadlineAt) });
  if (rotate && hostedOn) {
    extras.push({ id: "hosted", search: async (query) => { const found = await hostedSearch(query, "adult", p.searxOpts.safeSearchLevel ?? "off", asked?.category, p.role, p.signal); return found ? { text: found.text, rows: found.rows } : { text: "", rows: [] }; } });
  }
  // RESEARCH-THROTTLE-01: a grown-up's research run whose picked sources leave out ddgs may still reach it as a fall-through when the picked
  // source is benched, empty or thin (one throttled upstream engine used to leave a Max turn with a single site). Never beside a healthy
  // source, never for a guest or a minor, never when ddgs is closed or offline for adults.
  if (rotate && currentResearchBudget() !== undefined && p.band === "adult" && p.role !== "guest" && !sources.includes("ddgs") && webSourceBuilt("ddgs") && !["closed", "offline"].includes(effectiveMode("ddgs", "adult", p.temporary))) {
    extras.push({ id: "ddgs", fallbackOnly: true, blockedCodes: ["search_unavailable"], search: (query) => {
      const search = webSourceSearch("ddgs");
      if (!search) return Promise.reject(new Error("web source ddgs is not available"));
      return search({ args: { ...rowsOnly, query }, band: p.band, signal: p.signal, deadlineAt: p.deadlineAt, role: p.role, spoken: p.spoken });
    } });
  }
  if (!rotate) {
    if (sources.length === 1 && sources[0] === "searxng") return searxngSearch(p.args, p.searxOpts);
    const blended = await runWebSources(sources.map((id) => (): Promise<WebRows> => {
      if (id === "searxng") return searxngSearch(rowsOnly, p.searxOpts).then(track);
      const search = webSourceSearch(id);
      if (!search) return Promise.reject(new Error(`web source ${id} is not available`));
      return search({ args: rowsOnly, band: p.band, signal: p.signal, deadlineAt: p.deadlineAt, role: p.role, spoken: p.spoken, ...(p.searxOpts.actor ? { actor: p.searxOpts.actor } : {}), ...(p.searxOpts.safeSearchLevel ? { safeSearchLevel: p.searxOpts.safeSearchLevel } : {}) }).then(track);
    }));
    return finish(await attachSearchPages(blended, p.args, p.band === "adult" ? undefined : p.band, p.signal, p.temporary, filter));
  }
  const adapters: BackendAdapter[] = sources.map((id): BackendAdapter => {
    if (id === "searxng") return { id: "searxng", blockedCodes: ["search_unavailable"], search: (query) => searxngSearch({ ...rowsOnly, query }, p.searxOpts).then(track) };
    return { id: "ddgs", blockedCodes: ["search_unavailable"], search: (query) => {
      const search = webSourceSearch(id);
      if (!search) return Promise.reject(new Error(`web source ${id} is not available`));
      return search({ args: { ...rowsOnly, query }, band: p.band, signal: p.signal, deadlineAt: p.deadlineAt, role: p.role, spoken: p.spoken, ...(p.searxOpts.actor ? { actor: p.searxOpts.actor } : {}), ...(p.searxOpts.safeSearchLevel ? { safeSearchLevel: p.searxOpts.safeSearchLevel } : {}) }).then(track);
    } };
  });
  const found = await rotateSearch({ query: (asked!.query as string), adapters: [...adapters, ...extras], scope: `${p.band}${p.temporary ? ":temporary" : ""}${filter && p.searxOpts.actor ? `:${searchFilterKey(p.searxOpts)}` : ""}`, signal: p.signal, ...(currentResearchBudget() !== undefined ? { wantHosts: 2 } : {}) });
  return finish(await attachSearchPages({ text: found.text, rows: found.rows }, p.args, p.band === "adult" ? undefined : p.band, p.signal, p.temporary, filter));
}

export type MinorBand = "child" | "teen";

/** The filter's search floor (SEARCH-RATING-02): every row and fetched page is rated by the door as it is built and compared with the viewer's web
 * ceiling (RULES.md C1, C4, C5, C6, C10; docs/design/search-rating-2026-11-17.md). `band` is the viewer's age group (an adult below X is filtered too);
 * `options.mode` is the engine mode the search ran with (default: the band's own) and `options.actor` the person asking (default: the block viewer).
 * A blocked image or thumbnail address is stripped from a row that is otherwise fine (MINOR-SEARCH-01e-5; counted by list id, never by site).
 * When the filter emptied a list that had rows, `text` is the shared "nothing suitable" hint and the result is marked `filtered_empty` (C10: the person is never
 * told they were filtered; "No web search results were found." stays for a search that truly returned nothing). `floor_dropped` counts every drop. */
export function floorSearchResult(result: SearxngSearchResult, band: AgeBand, options: { mode?: SafeSearchLevel; actor?: PersonRow | null } = {}): SearxngSearchResult {
  const audience = searchAudienceFor(band, options.actor);
  const mode = searchModeFor(band, options.mode);
  const viewerId = options.actor?.id ?? (audience.actor.id.startsWith("surface:") ? null : audience.actor.id);
  const rows = result.rows
    .filter((row) => minorRowAllowed(band, row, { mode, audience, ...(options.actor ? { actor: options.actor } : {}) }))
    .map((row) => {
      const imageOk = !row.image || urlAllowedFor(band, row.image);
      const thumbOk = !row.thumbnail || urlAllowedFor(band, row.thumbnail);
      if (imageOk && thumbOk) return row;
      const kept = { ...row };
      if (!imageOk) delete kept.image;
      if (!thumbOk) delete kept.thumbnail;
      return kept;
    });
  const pages = result.pages?.filter((page) => releaseSync({ surface: "search", audience, item: { kind: "page_text", title: page.title, text: page.text, url: page.url, html: pageMarkup.get(page) ?? null, mode, viewerId } }).verdict === "released");
  const dropped = (result.floor_dropped ?? 0) + (result.rows.length - rows.length) + ((result.pages?.length ?? 0) - (pages?.length ?? 0));
  // UNSEEN-01: the household count of what this floor held back (RULES.md 6a: a number, never the row or the person).
  bumpReferenceCounter("search_floor_dropped", band, (result.rows.length - rows.length) + ((result.pages?.length ?? 0) - (pages?.length ?? 0)));
  // A minor never gets the whole-document `page` (up to 32,000 characters,
  // of which only the excerpt in `pages` is checked); only the checked
  // excerpts go on. The plain `text` form is rebuilt when a row was dropped.
  const { page: _page, pages: _pages, ...rest } = result;
  const emptied = rows.length === 0 && result.rows.length > 0;
  const text = rows.length === result.rows.length ? result.text : emptied ? NOTHING_SUITABLE_HINT : rows.map((row, i) => `${i + 1}. ${row.title}${row.url ? ` (${row.url})` : ""}${row.snippet ? ` - ${row.snippet}` : ""}`).join("\n");
  return { ...rest, text, rows, ...(pages && pages.length > 0 ? { pages } : {}), ...(dropped > 0 ? { floor_dropped: dropped } : {}), ...(emptied ? { filtered_empty: true as const } : {}) };
}

/** KS-02: the live Wikimedia fallback's gate. KS-MODE-01: the search source mode
 * (sourceMode.ts) decides whether it may run at all: never for a child or teen,
 * never when the mode (or `search.source_mode.wikimedia`) is `offline`. Whether a
 * library match keeps it quiet is the caller's `allowWikipediaFallback`. It counts
 * every call, and `wikimedia-live` is a disclosed data source of the websearch
 * package. `null` on any failure, the identical "the caller falls back to what it
 * already had" contract `wikipediaFallback()` itself uses. */
async function tryWikipediaFallback(query: string, signal?: AbortSignal, deadlineAt?: number, speakerBand?: "child" | "teen" | "adult"): Promise<SearxngSearchResult | null> {
  if (speakerBand !== "adult") return null;
  if (wikimediaGate(speakerBand) !== "run") return null;
  bumpReferenceCounter("wikimedia_live_call", speakerBand);
  return wikipediaFallback(query, signal, deadlineAt);
}

export interface PageReadLink {
  title: string;
  href: string;
  rel: string | null;
  surrounding_text: string | null;
}

export interface PageReadSection {
  heading: string;
  text: string;
}

export interface PageReadResult {
  type: "document";
  file_id: string;
  url: string;
  title: string;
  text: string;
  chunks: { file_id: string; page: number; text: string }[];
  links: PageReadLink[];
  sections: PageReadSection[];
  /** The first 64 KB of the page's HTML, set only when the reader was asked to keep it (`keepHtml`, a filtered search) so the page-label rater can read
   * the page's own adult label. `attachSearchPages` takes it off before the document goes anywhere else; it is never part of an answer. */
  html_head?: string;
}

let pageReaderForTests: ((url: string) => Promise<PageReadResult>) | null = null;

export function __setPageReaderForTests(reader: ((url: string) => Promise<PageReadResult>) | null): void {
  pageReaderForTests = reader;
}

// STORE-SPEC-01: re-prefixed from `att-page-` to match the file record's
// new id prefix (file.schema.json's id pattern starts `file-`, not `att-`).
// The `-page-` mid-segment means this id has never actually matched
// composer.ts's own stricter `^(att|file)-[a-z0-9]{6,}$` id check (a
// pre-existing gap, not something this rename introduces or fixes).
function pageFileId(url: string): string {
  return `file-page-${createHash("sha256").update(url).digest("hex").slice(0, 12)}`;
}

async function validatePublicPageUrl(value: string): Promise<void> {
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    throw new HostError("invalid_input", "page.read needs a valid URL");
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") throw new HostError("invalid_input", "page.read only supports http and https URLs");
  try {
    await assertNotPrivateHost(parsed.hostname);
  } catch (err) {
    if (err instanceof SsrfBlockedError) throw new HostError("invalid_input", err.message);
    throw new HostError("network_unreachable", `could not resolve ${parsed.hostname}`);
  }
}

function robotsAllows(robots: string, target: URL): boolean {
  let applies = false;
  let allowed = true;
  for (const rawLine of robots.split(/\r?\n/)) {
    const line = rawLine.replace(/#.*/, "").trim();
    const separator = line.indexOf(":");
    if (separator < 0) continue;
    const name = line.slice(0, separator).trim().toLowerCase();
    const value = line.slice(separator + 1).trim();
    if (name === "user-agent") applies = value === "*";
    else if (applies && name === "disallow" && value && target.pathname.startsWith(value)) allowed = false;
    else if (applies && name === "allow" && value && target.pathname.startsWith(value)) allowed = true;
  }
  return allowed;
}

/** What a page read sends. An honest user agent, as every other outbound request of Home sends: without one some publishers (The Guardian)
 * refuse the page with HTTP 406, and a News story then shows only its feed's short summary. */
export const PAGE_REQUEST_HEADERS: Readonly<Record<string, string>> = { accept: "text/html,application/xhtml+xml", "user-agent": HOME_USER_AGENT };

async function pageFetch(url: string, countsAgainstPace = true, signal?: AbortSignal, minorBand?: MinorBand, background = false): Promise<AttemptResult> {
  // The pace counts pages, not the robots.txt check that goes with each
  // one (THIN-4A: with both counted, a three-page search spent six
  // tokens of a three-token burst and read one page).
  // RESEARCH-PAGES-01: a research run (40 pages, 4 per site, 3 seconds between one site's pages: researchBudget.ts) reads its pages from a
  // roomier bucket of its own, so a round that reads ten pages at once is not cut to the household's burst of three.
  const research = currentResearchBudget();
  const paceOk = research ? tryConsume(`${SEARXNG_PAGE_RATE_LIMIT_KEY}-research`, RESEARCH_PAGE_RATE_LIMIT) : tryConsume(SEARXNG_PAGE_RATE_LIMIT_KEY, SEARXNG_PAGE_RATE_LIMIT);
  if (countsAgainstPace && !paceOk) throw new HostError("rate_limited", "Web pages are rate-limited - try again shortly");
  await validatePublicPageUrl(url);
  try {
    const fetchOptions = { method: "GET", headers: PAGE_REQUEST_HEADERS, signal: signal ?? AbortSignal.timeout(SEARXNG_PAGE_TIMEOUT_MS) };
    let response: Response;
    if (background) {
      // A redirect needs its own robots and budget checks. Leave it for an explicit open.
      response = await fetchTryingEachAddress(url, { ...fetchOptions, redirect: "manual" });
    } else if (!minorBand && !siteBlocksActive("adult")) {
      response = await fetchTryingEachAddress(url, { ...fetchOptions, redirect: "follow", maxRedirects: MAX_FETCH_REDIRECTS });
    } else {
      const hopBand = minorBand ?? "adult";
      // MINOR-SEARCH-01e-5: a child or teen's page follows each redirect by hand so a hop onto a blocked site is
      // refused before it is fetched, not discovered afterwards.
      let current = url;
      for (let hop = 0; ; hop++) {
        response = await fetchTryingEachAddress(current, { ...fetchOptions, redirect: "manual" });
        const location = response.status >= 300 && response.status < 400 ? response.headers.get("location") : null;
        if (!location) break;
        if (hop >= MAX_FETCH_REDIRECTS) return { ok: false, networkFailure: false, error: new HostError("network_unreachable", `${url} redirected too many times`) };
        current = new URL(location, current).toString();
        if (!urlAllowedFor(hopBand, current)) return { ok: false, networkFailure: false, error: new HostError("network_unreachable", "That page isn't available.") };
        await validatePublicPageUrl(current);
      }
    }
    if (!response.ok) return { ok: false, status: response.status, error: new HostError("network_unreachable", `${errorUrlLabel(url)} returned HTTP ${response.status}`) };
    const text = await response.text();
    if (new TextEncoder().encode(text).byteLength > FETCH_MAX_RESPONSE_BYTES) return { ok: false, networkFailure: false, error: new HostError("network_unreachable", `${url}'s response exceeded the ${FETCH_MAX_RESPONSE_BYTES}-byte limit`) };
    return { ok: true, value: text, status: response.status };
  } catch (err) {
    if (err instanceof SsrfBlockedError) return { ok: false, networkFailure: false, error: new HostError("invalid_input", err.message) };
    return { ok: false, networkFailure: true, error: new HostError("network_unreachable", `could not reach ${url}: ${(err as Error).message}`) };
  }
}

/** A site answered a page request with 403 or 429: the first signal to
 * back off. A search stops requesting further pages the moment it sees one
 * (THIN-4D). */
export class PageDeclinedError extends HostError {
  constructor(message: string) {
    super("network_unreachable", message);
  }
}

function pageFailure(result: AttemptResult, url: string): never {
  if (result.status === 403 || result.status === 429) throw new PageDeclinedError(`The site declined the page request for ${url}.`);
  throw result.error ?? new HostError("network_unreachable", `could not reach ${url}`);
}

/** GROUNDED-ANSWERS-01: a minified page with no <head> or <body> tag (a Docusaurus wiki, seen live on a hardware datasheet) parses to two
 * body elements: `document.body` is an empty one and the page is in the other. When the first is empty, the fullest body is re-parsed as the
 * body of a well-formed document, so the reader, its text and its links see the page. Any other document is returned as it is. */
function repairedBody(document: any, parse: (html: string) => { document: any }): any {
  if (String(document.body?.textContent ?? "").trim().length > 0) return document;
  const bodies = Array.from(document.querySelectorAll("body")) as { textContent?: string | null; innerHTML: string }[];
  const fullest = bodies.reduce<{ size: number; html: string } | null>((best, body) => {
    const size = String(body.textContent ?? "").trim().length;
    return size > (best?.size ?? 0) ? { size, html: body.innerHTML } : best;
  }, null);
  return fullest ? parse(`<!doctype html><html><head></head><body>${fullest.html}</body></html>`).document : document;
}

/** Parse one fetched page without making another network request. Kept
 * separate so the bounded document and link contract can be tested with a
 * scripted page, independent of DNS and the public-host guard. */
export function parseReadablePage(html: string, url: string): PageReadResult {
  const sourceDocument = repairedBody(parseHTML(html).document as any, parseHTML);
  const article = new Readability(sourceDocument).parse();
  const readableDocument = article?.content ? parseHTML(article.content).document as any : sourceDocument;
  const fileId = pageFileId(url);
  const text = String(article?.textContent ?? readableDocument.body?.textContent ?? "").replace(/\s+/g, " ").trim().slice(0, 32_000);
  if (!text) throw new HostError("network_unreachable", `The page at ${url} did not contain readable text.`);
  const links: PageReadLink[] = Array.from(readableDocument.querySelectorAll("a")).slice(0, 64).flatMap((node: any) => {
    const rawHref = node.getAttribute("href");
    const title = String(node.textContent ?? "").replace(/\s+/g, " ").trim();
    if (!rawHref || !title) return [];
    try {
      const href = new URL(rawHref, url);
      if (href.protocol !== "http:" && href.protocol !== "https:") return [];
      href.username = "";
      href.password = "";
      href.hash = "";
      const parentText = String(node.parentElement?.textContent ?? "").replace(/\s+/g, " ").trim();
      return [{ title: title.slice(0, 300), href: href.toString(), rel: node.getAttribute("rel"), surrounding_text: parentText ? parentText.slice(0, 500) : null }];
    } catch {
      return [];
    }
  });
  const sections: PageReadSection[] = Array.from(readableDocument.querySelectorAll("h1,h2,h3")).slice(0, 8).flatMap((node: any) => {
    const heading = String(node.textContent ?? "").replace(/\s+/g, " ").trim();
    let sibling = node.nextElementSibling;
    while (sibling && !String(sibling.textContent ?? "").trim()) sibling = sibling.nextElementSibling;
    const sectionText = String(sibling?.querySelector?.("p")?.textContent ?? sibling?.textContent ?? "").replace(/\s+/g, " ").trim();
    return heading && sectionText ? [{ heading: heading.slice(0, 300), text: sectionText.slice(0, 1200) }] : [];
  });
  return {
    type: "document",
    file_id: fileId,
    url,
    title: String(article?.title ?? sourceDocument.title ?? url).trim().slice(0, 300),
    text,
    chunks: [{ file_id: fileId, page: 1, text: text.slice(0, 4_000) }],
    links,
    sections,
  };
}

/** Read one user-requested page through the same SearXNG service budget.
 * Linkedom is ISC-licensed and Mozilla Readability is Apache-2.0, both
 * compatible with this AGPL-3.0 package. Cheerio plus an HTML-to-text
 * helper was rejected because it would leave article extraction as a
 * second parser surface. */
export interface PageReadOptions {
  /** Background News reads never expand a missing page into Archive requests. */
  background?: boolean;
  /** A temporary chat: the fetch cache is neither read nor written (KS-07). */
  temporary?: boolean;
  /** SEARCH-RATING-02: keep the start of the HTML on the result (`html_head`) for the page-label rater. */
  keepHtml?: boolean;
}

let pageFetchForTests: ((url: string) => Promise<AttemptResult>) | null = null;

/** Test seam: replace the network fetch under searxngPageRead (the SSRF guard blocks a local fake server). */
export function __setPageFetchForTests(fetcher: ((url: string) => Promise<AttemptResult>) | null): void {
  pageFetchForTests = fetcher;
}

export async function searxngPageRead(args: unknown, signal?: AbortSignal, minorBand?: MinorBand, opts: PageReadOptions = {}): Promise<PageReadResult> {
  const url = (args as { url?: unknown } | undefined)?.url;
  if (typeof url !== "string" || url.length === 0) throw new HostError("invalid_input", "page.read needs a string \"url\" argument");
  try {
    new URL(url);
  } catch {
    throw new HostError("invalid_input", "page.read needs a valid URL");
  }
  if (pageReaderForTests) return pageReaderForTests(url);
  const page = await pageHtml(url, signal, minorBand, opts);
  const parsed = parseReadablePage(page.html, url);
  if (opts.keepHtml) parsed.html_head = page.html.slice(0, 64 * 1024);
  return page.wayback ? { ...parsed, title: `${parsed.title} (Wayback Machine copy of ${new URL(url).hostname}, ${page.wayback.captured})`.slice(0, 400) } : parsed;
}

/** One page's raw HTML through the shared guards: the band's blocked-site check, the fetch cache, robots.txt, the per-host pace,
 * the SSRF guard and (404, teen or adult) the Archive copy. `searxngPageRead` parses it for the model; News (NEWS-02) runs the
 * one reader over it. A page the site declines or cannot serve throws the same errors `searxngPageRead` always threw. */
export async function pageHtml(url: string, signal?: AbortSignal, minorBand?: MinorBand, opts: PageReadOptions = {}): Promise<{ html: string; wayback?: { captured: string } }> {
  const parsedUrl = new URL(url);
  const band: AgeBand = minorBand ?? "adult";
  const temporary = opts.temporary === true;
  // KS-07: the band's blocked-site check runs before the cache is consulted, so a cached body is never served
  // for an address the asker's band may not open.
  if (!urlAllowedFor(band, url)) throw new HostError("network_unreachable", "That page isn't available.");
  const fetchOne = pageFetchForTests ?? ((target: string) => pageFetch(target, true, signal, minorBand, opts.background));
  const cache = fetchCacheForRead(temporary);
  if (cache) {
    let hit: ReturnType<typeof cache.get> = null;
    try {
      hit = cache.get(fetchCacheKey(band, url), "page");
    } catch {
      hit = null; // the cache is disposable: a locked or full file means a fresh fetch
    }
    if (hit?.robotsOk) {
      bumpReferenceCounter("fetch_hit", band);
      return { html: hit.body };
    }
    bumpReferenceCounter("fetch_miss", band);
  }
  const origin = parsedUrl.origin;
  const robotsResult = await (pageFetchForTests ? pageFetchForTests(`${origin}/robots.txt`) : pageFetch(`${origin}/robots.txt`, false, signal, undefined, opts.background));
  if (!robotsResult.ok && robotsResult.status !== 404) pageFailure(robotsResult, `${origin}/robots.txt`);
  if (robotsResult.ok && typeof robotsResult.value === "string" && !robotsAllows(robotsResult.value, parsedUrl)) {
    throw new PageDeclinedError(`The site's robots.txt declined the page request for ${url}.`);
  }
  const result = await fetchOne(url);
  if (!result.ok) {
    // KS-07: a cited page that is gone (404) may be answered from the Internet Archive's copy, for a teen or an
    // adult only, with the household's switch on; the caller's floor runs on whatever comes back.
    if (result.status === 404 && !opts.background) {
      const copy = await waybackCopy(url, band, temporary, {
        cache,
        fetchText: async (target) => {
          // The Archive requests spend no page-rate tokens: only the cited page counts against the pace.
          const response = await (pageFetchForTests ? pageFetchForTests(target) : pageFetch(target, false, signal, minorBand));
          return { ok: response.ok && typeof response.value === "string", status: response.status, text: typeof response.value === "string" ? response.value : undefined };
        },
      });
      if (copy) {
        bumpReferenceCounter("wayback_served", band);
        return { html: copy.html, wayback: { captured: copy.captured } };
      }
    }
    pageFailure(result, url);
  }
  if (typeof result.value !== "string") throw new HostError("network_unreachable", `The site did not return readable HTML for ${url}.`);
  try {
    cache?.put({ url: fetchCacheKey(band, url), kind: "page", status: 200, contentType: "text/html", robotsOk: true, body: result.value, ttlS: ttlSecondsFor("page", url) });
  } catch {
    // the cache is disposable: a failed write never fails the read
  }
  return { html: result.value };
}

/** The settings lookup, rate limit, and real call shared by every real
 * caller of Home Assistant - createHost()'s own call_service (permission
 * and consequential already checked by then) and lib/commands.ts's
 * household-authored home_call_service commands (authorized differently -
 * at creation time, by requiring the creator be owner/admin for a
 * security domain - but needing the identical settings/rate-limit/call
 * plumbing once authorized). Pulled out specifically so that plumbing
 * lives in exactly one place, not two independently-maintained copies. */
export async function homeCallService(domain: string, service: string, target: unknown, data: unknown): Promise<void> {
  const { baseUrl, accessToken } = requireHomeAssistantSettings();
  await callHomeAssistantService(baseUrl, accessToken, domain, service, target, data);
}

const REMEMBER_TEXT_MAX_CHARS = 500;
const HOUSEHOLD_REMEMBER_MINOR_REFUSAL = "A household memory needs an adult's review. The adult review queue is not available yet, so nothing was saved.";
const HOUSEHOLD_REMEMBER_ADULT_REFUSAL = "A household memory needs an adult confirmation card. That card is not available yet, so nothing was saved.";

function mapWriteFailure(status: number, error: string): never {
  // A permission check above only proves the manifest declared the
  // right permission; memory.remember/forget still apply their own
  // caller/scope authorization (role, scope=self, another person's
  // record) that the manifest can't see in advance, and their own input
  // validation. Map each to the real catalogue code rather than
  // collapsing every failure into permission_denied.
  const code = status === 400 ? "invalid_input" : status === 404 ? "not_found" : "permission_denied";
  throw new HostError(code, error);
}

/** Builds a real host for one package invocation, scoped to the acting
 * person and that package's declared manifest (permissions gate what it
 * may call; `id` stamps provenance on anything it writes and every log
 * line). `secrets`: values to redact from any log() call, e.g. a
 * credential a future integration call resolved for this invocation.
 * `turnId` (session-a-intelligence.md step 2): when this invocation is
 * happening inside a conversation turn, `memory.remember()`'s own
 * `source` becomes this turn id (the spec's canonical provenance:
 * memory-record.schema.json's `source` is "e.g. a conversation turn
 * id... a package id"), not `package:<id>` - the memory-record shape has
 * no second field for the package id (checked: additionalProperties is
 * false and nothing else fits), so the package is logged instead of
 * stored when this happens. Omitted for an invocation with no turn (a
 * direct plugin run, a scheduled job): `source` falls back to
 * `package:<id>`, unchanged from before this parameter existed.
 * `turn.conversationId` rides along on the same object rather than as
 * its own positional parameter (a code review, 2026-09-21: two
 * adjacent same-typed optional strings have no runtime cross-check, so
 * a future call site could silently pass one turn's id with a
 * different turn's conversation) - every real caller already has both
 * together in scope (the conversation a turn belongs to), so building
 * one object at the call site is the natural shape, not friction added
 * for its own sake. */
interface RemindListCall { action: "add_items" | "show_list"; text: string }

/** `list:add_items:milk` or `list:show_list:shopping list`, as plugins.ts folds a list phrase into remind's op text. */
function parseRemindListCall(text: string): RemindListCall | null {
  const match = /^list:(add_items|show_list):([\s\S]*)$/.exec(text);
  return match ? { action: match[1] as RemindListCall["action"], text: match[2]!.trim() } : null;
}

const SAVE_OPENER_RE = /^(?:please\s+)?(?:(?:can|could|would)\s+you\s+)?(?:remember|make a note|note|keep in mind|don't forget|for future reference)(?:\s+that)?[:,]?\s+/i;
const CLAUSE_BREAK_RE = /[.!?;:]\s|\s(?:and|but|because|so)\s|,/i;
const CLAUSE_SKIP_WORDS = new Set(["my", "our", "your", "his", "her", "their", "the", "a", "an", "is", "are", "was", "were", "that", "this", "it", "its", "to", "of", "in", "on", "at", "for", "with", "and", "has", "have", "had", "be", "s"]);
function clauseWords(text: string): string[] {
  return (text.toLowerCase().match(/[\p{L}\p{N}]+(?:'[\p{L}]+)?/gu) ?? []).map((w) => w.replace(/'s$/, "")).filter((w) => w.length > 1 && !CLAUSE_SKIP_WORDS.has(w));
}
/** The person's own clause when it says the same thing as the model's
 * paraphrase: one clause (no sentence break, no "and"), at most 160
 * characters, with every content word of the paraphrase in it (the
 * speaker's possessives and function words aside). Otherwise the
 * paraphrase stands. Exported for its test. */
export function userClauseFor(modelText: string, userText: string): string {
  const clause = userText.trim().replace(SAVE_OPENER_RE, "").replace(/[.!?]+$/, "").trim();
  if (clause.length === 0 || clause.length > 160 || CLAUSE_BREAK_RE.test(clause)) return modelText;
  const said = new Set(clauseWords(clause));
  const wanted = clauseWords(modelText);
  if (wanted.length === 0 || !wanted.every((w) => said.has(w))) return modelText;
  return clause;
}

/** The household's one search: every gate (role, age band, safe search, minor detail check, site blocks, offline, temporary chat) and then
 * the sources. The websearch tool reaches it through `createHost`; other callers go through here too, so no path searches around a gate.
 * `kind` is the model-supplied subject kind (screen, music, book, product, general); source choice by kind lands next. */
export function householdSearch(input: Parameters<typeof searchAsViewer>[0]): Promise<unknown> {
  // SETTINGS-LAYERS-01c: site blocks are read as the person searching, whichever caller came in.
  return runAsBlockViewer(input.actor.id, () => searchAsViewer(input));
}

async function searchAsViewer({ actor, args, kind, webOnly = false, noLibraryLead = false, turn, runtime = {} }: { actor: PersonRow; args: unknown; kind?: string; webOnly?: boolean; noLibraryLead?: boolean; turn?: { id: string; conversationId?: string; userText?: string }; runtime?: { signal?: AbortSignal; deadlineAt?: number; spoken?: boolean; band?: AgeBand } }): Promise<unknown> {
  // SEARCH-SAFE-01: the real speaker's own person-scope setting,
  // resolved against their own band when it is "default" -
  // createHost's own actor is the one source of truth for who is
  // actually asking, never a package argument. getPersonSettingValue
  // reads the actor's OWN setting only (safe by construction), the
  // exact one this call needs - actor here always is the speaker.
  // ROBOT-COMPANION-01: the turn's own band (a robot's companion type, or child for an unknown speaker) can only tighten it.
  const actorBand = speakerAgeBand(actor, new Date());
  const band = runtime.band ? stricterBand(actorBand, runtime.band) : actorBand;
  // SEARCH-RATING-03: the mode follows the viewer's web ceiling (`searchAudienceFor` tightens it to this turn's band); the person's own setting only tightens.
  const safeSearchLevel = resolveSafeSearchLevel(passFor(actor.id).settings["search.safe_search"], searchAudienceFor(band, actor));
  // THIN-4H: an adult's query goes to the optional hosted provider when a key is set; null means SearXNG.
  const input = args as { query?: unknown; category?: unknown; kind?: unknown } | undefined;
  // THIN-INC row 4 (rule 12, Incognito): a temporary chat's query is not kept in the in-process
  // result cache either, so a later lookup of the same words, by anyone, is a fresh one.
  const temporary = turn?.conversationId !== undefined && isTemporaryConversation(turn.conversationId);
  const webSide = async (ctx: { kMatched: boolean; timeRange: "month" | undefined }) => {
    // MINOR-SEARCH-01f: a child's or teen's query with a closed personal detail never leaves the house
    // (the local library, which stays in the house, still sees it).
    if (typeof input?.query === "string" && input.query.length > 0 && minorQueryHit(input.query, band)) {
      return { text: MINOR_QUERY_PERSONAL_NOTE, rows: [] };
    }
    const hosted = typeof input?.query === "string" && input.query.length > 0 ? await hostedSearch(input.query, band, safeSearchLevel, input.category, actor.role, runtime.signal) : null;
    // SEARCH-RATING-02 (E): the hosted provider's rows (adult only) meet the same filter when this adult's own web ceiling is below X.
    if (hosted) return searchFilterApplies(band, actor) ? floorSearchResult(hosted, band, { mode: safeSearchLevel, actor }) : hosted;
    const searxOpts = { safeSearchLevel, signal: runtime.signal, deadlineAt: runtime.deadlineAt, speakerBand: band, actor, ...(band === "adult" ? {} : { minorBand: band }), ...(temporary ? { bypassCache: true } : {}), ...(ctx.kMatched ? { kMatched: true, ...(wikimediaAllowedAfterK(band) ? {} : { allowWikipediaFallback: false }) } : {}), ...(ctx.timeRange ? { timeRange: ctx.timeRange } : {}) };
    // SEARCH-SOURCES-01: several picked sources run at once and blend by rank; one source (the default) is the old path unchanged.
    // SEARCH-DDGS-TEEN-01: whether this is a spoken turn comes from the turn's own surface (`runtime.spoken`, set by the
    // tool node from the planned surface class), never from the model-visible args alone. A caller
    // that does not say (a direct API run) counts as spoken, so a minor stays on SearXNG there; the args flag is a second signal.
    const spokenTurn = runtime.spoken !== false || wantsSpoken(args as { spoken?: unknown } | undefined);
    return searchPickedWebSources({ args, band, role: actor.role, spoken: spokenTurn, temporary, searxOpts: { ...searxOpts, ...(noLibraryLead ? { allowWikipediaFallback: false } : {}) }, signal: runtime.signal, deadlineAt: runtime.deadlineAt, imagesOrVideos: input?.category === "images" || input?.category === "videos" });
  };
  // KS-02: the model's `scope` argument. An image search, or a call with no query, is the
  // old single path: the library has no pictures and nothing to look up.
  const scopeArg = (args as { scope?: unknown } | undefined)?.scope;
  if (webOnly || typeof input?.query !== "string" || input.query.length === 0 || input.category === "images") {
    // KS-MODE-01: with web search switched off for the household, an image or bare search is a policy refusal.
    if (webSideOff(band, temporary)) return { text: refuseWeb(band, temporary), rows: [] };
    return webSide({ kMatched: false, timeRange: undefined });
  }
  return federatedLookup({ query: input.query, band, scope: parseScope(scopeArg), kind: kind ?? input.kind, temporary, actor, web: webSide,
    }, { typedSources: { actor }, filterTyped: (result, resultBand, resultActor) => floorSearchResult(result as never, resultBand, { actor: resultActor }) });
}

export function createHost(actor: PersonRow, manifest: PackageManifest, secrets: readonly string[] = [], turn?: { id: string; conversationId?: string; userText?: string }, runtime: { signal?: AbortSignal; deadlineAt?: number; capture?: BlockCapture; spoken?: boolean; band?: AgeBand } = {}): Host {
  const hasPermission = (perm: string) => manifest.permissions?.includes(perm) ?? false;

  function requirePermission(perm: string): void {
    if (!hasPermission(perm)) {
      throw new HostError("permission_denied", `${manifest.id} did not declare permission ${perm}`);
    }
  }

  // ASSIST-LISTS-01: the shopping-list phrases reach `remind` as a structured action folded into the op text
  // ("list:add_items:milk", written by plugins.ts from the pattern's `action`), the way `alarm` folds its action.
  // The list action engine does the work; the reply wording stays remind's and remind's.
  function runRemindListCall(call: RemindListCall): { task: string; when_text: string; action: string } {
    const band = runtime.band ?? speakerAgeBand(actor, new Date());
    const list = findOrCreateStandingList("shopping");
    if (call.action === "add_items") {
      requirePermission("lists:write");
      const result = runListAction(actor, band, { action: "add_items", list: "shopping", items: [call.text] });
      if (!result.ok) throw new HostError("invalid_input", result.reply);
      recordToolAudit({ personId: actor.id, tool: "lists", action: "add_items", decision: "do", band });
      const itemId = result.itemIds?.[0];
      if (itemId) {
        recordUndo({ personId: actor.id, turnId: turn?.id, tool: manifest.id, action: "add_items", inverse: { kind: "remove_item", listId: list.id, itemId } });
      }
      if (runtime.capture) runtime.capture.listReply = `Added ${call.text} to your shopping list.${result.reply.includes(NOT_SAVED.trim()) ? NOT_SAVED : ""}`;
      return { task: "", when_text: "", action: "list" };
    }
    requirePermission("lists:read");
    const result = runListAction(actor, band, { action: "show_list", list: "shopping" });
    if (!result.ok) throw new HostError("invalid_input", result.reply);
    recordToolAudit({ personId: actor.id, tool: "lists", action: "show_list", decision: "do", band });
    const shown = findOrCreateStandingList("shopping");
    const items = (JSON.parse(shown.items) as { id: string; text: string; done: boolean }[]).filter((item) => !item.done);
    if (runtime.capture) {
      runtime.capture.listItems = items.map((item) => ({ id: item.id, text: item.text }));
      runtime.capture.listReply = items.length > 0 ? items.map((item) => item.text).join(", ") : "Your shopping list is empty.";
    }
    return { task: "", when_text: "", action: "list" };
  }

  // ASSIST-WIRE-01: every list action beyond the shopping-list patterns reaches `remind` as one private JSON payload after
  // the "lists:<action>:" prefix (built by plugins.ts from validated arguments, parsed here against a closed schema). The
  // list action engine resolves the person's words among their own and the household's lists only; this function adds the
  // permission, the audit row (counts only), the Undo receipt and the reply.
  const SHOPPING_WORDS = /^(?:my |the |our )?shopping(?: list)?$/i;

  function runStructuredListCall(call: ListCall): { task: string; when_text: string; action: string } {
    const done = { task: "", when_text: "", action: "list" };
    if (!call.ok) {
      if (runtime.capture) runtime.capture.listReply = call.reply;
      return done;
    }
    const reads = call.action === "show_list" || call.action === "find_list";
    requirePermission(reads ? "lists:read" : "lists:write");
    const band = runtime.band ?? speakerAgeBand(actor, new Date());
    for (const words of [call.payload.list, call.payload.to_list]) {
      if (words && SHOPPING_WORDS.test(words.trim())) findOrCreateStandingList("shopping");
    }
    const result = runListAction(actor, band, { action: call.action, ...call.payload, ...lastListContextFor(actor.id) });
    if (!result.ok) {
      if (result.reply === PARENT_CAN_DO_THAT) recordToolAudit({ personId: actor.id, tool: "lists", action: call.action, decision: "never", band });
      if (runtime.capture) runtime.capture.listReply = result.reply;
      return done;
    }
    recordToolAudit({ personId: actor.id, tool: "lists", action: call.action, decision: "do", band, count: Math.max(1, result.itemIds?.length ?? 1) });
    const capture = runtime.capture;
    if (!capture) return done;
    let reply = result.reply;
    const shown = result.listId ? getList(actor, result.listId) : undefined;
    if (shown?.ok && reads) {
      const open = shown.value.items.filter((item) => !item.done);
      if (call.action === "show_list") {
        reply = open.length > 0 ? `${shown.value.title}: ${open.map((item) => item.text).join(", ")}` : `${shown.value.title} is empty.`;
        capture.listItems = open.map((item) => ({ id: item.id, text: item.text }));
        capture.listTitle = shown.value.title;
      } else {
        reply = `I found the list: ${shown.value.title}.`;
      }
    }
    capture.listReply = reply;
    if (reads && result.listId) {
      recordListContext({
        personId: actor.id,
        turnId: turn?.id,
        tool: manifest.id,
        action: call.action,
        listId: result.listId,
        itemIds: call.action === "show_list" ? (capture.listItems ?? []).map((item) => item.id) : [],
      });
    }
    const inverses: UndoInverse[] = result.undo?.inverse ?? [];
    if (inverses.length > 0) {
      const inverse: UndoInverse = inverses.length === 1 ? inverses[0]! : { kind: "batch", inverses };
      capture.listUndoId = recordUndo({ personId: actor.id, turnId: turn?.id, tool: manifest.id, action: call.action, inverse }).id;
    }
    return done;
  }

  // ASSIST-REMIND-01: an alarm phrase reaches `timer` (a reminder cancel or list reaches `remind`) as a structured action
  // folded into the op text ("alarm:set:...", written by plugins.ts), the way the list phrases do. The alarm engine does
  // the work; its answer rides the capture so the reply and the card keep the old alarm wording.
  function runUndoCall(): void {
    const result = undoLatest(actor);
    if (runtime.capture) runtime.capture.alarm = { task: result.reply, when_text: "", action: result.done ? "undo" : "list" };
  }

  function runAlarmCall(call: AlarmCall): void {
    requirePermission("reminders:write");
    if (call.action === "undo") return runUndoCall();
    if (call.action === "list_timers") {
      const now = new Date();
      const rows = db.select().from(scheduledJobs)
        .where(and(eq(scheduledJobs.job, "timers.fire"), eq(scheduledJobs.status, "pending"), eq(scheduledJobs.personId, actor.id), gt(scheduledJobs.nextRunAt, now.toISOString())))
        .all()
        .sort((a, b) => a.nextRunAt.localeCompare(b.nextRunAt));
      const reply = timerStatusReply(rows, now);
      if (runtime.capture) runtime.capture.alarm = { task: reply, when_text: "", action: "list" };
      return;
    }
    const band = runtime.band ?? speakerAgeBand(actor, new Date());
    // ASSIST-WIRE-01: edit, turn on, turn off, skip and delete resolve among the person's own alarm records (alarmActions.ts).
    if ((ALARM_ACTION_NAMES as readonly string[]).includes(call.action)) {
      const outcome = runAlarmAction(actor, call.action as AlarmActionName, call.rest);
      // A question or a refusal changed nothing, so it writes no audit row and no Undo.
      if (outcome.done) recordToolAudit({ personId: actor.id, tool: manifest.id, action: call.action, decision: "do", band });
      const receipt = outcome.done && outcome.undo
        ? recordUndo({ personId: actor.id, turnId: turn?.id, tool: manifest.id, action: outcome.undo.action, inverse: outcome.undo.inverse })
        : undefined;
      if (runtime.capture) {
        runtime.capture.alarm = {
          task: outcome.reply,
          ...(outcome.schedule_task ? { schedule_task: outcome.schedule_task } : {}),
          when_text: outcome.when_text,
          action: outcome.done ? outcome.action : "list",
          ...(receipt ? { undo_id: receipt.id } : {}),
        };
      }
      return;
    }
    const result = handleAlarmChat(actor, call.chatText);
    recordToolAudit({ personId: actor.id, tool: manifest.id, action: call.action, decision: "do", band });
    const receipt = result.undo
      ? recordUndo({ personId: actor.id, turnId: turn?.id, tool: manifest.id, action: result.undo.action, inverse: result.undo.inverse })
      : undefined;
    if (runtime.capture) {
      const { undo: _undo, ...shown } = result;
      runtime.capture.alarm = { ...shown, ...(receipt ? { undo_id: receipt.id } : {}) };
    }
  }

  // ASSIST-REMIND-01 part B: every reminder action of `remind` (edit, snooze, complete, delete, show, and the older cancel
  // and list names) runs through one function. Which reminder is meant is resolved in code, among this person's own.
  function runReminderCall(call: AlarmCall): void {
    requirePermission("reminders:write");
    if (call.action === "undo") return runUndoCall();
    const band = runtime.band ?? speakerAgeBand(actor, new Date());
    const result = runReminderAction(actor, call.action, parseReminderPayload(call.rest), { lastReminderId: lastReminderIdFor(actor.id) });
    recordToolAudit({ personId: actor.id, tool: manifest.id, action: call.action, decision: "do", band });
    const receipt = result.undo
      ? recordUndo({ personId: actor.id, turnId: turn?.id, tool: manifest.id, action: result.undo.action, inverse: result.undo.inverse })
      : undefined;
    if (runtime.capture) {
      runtime.capture.alarm = {
        task: result.reply,
        ...(result.schedule_task ? { schedule_task: result.schedule_task } : {}),
        when_text: result.when_text,
        action: result.action,
        ...(receipt ? { undo_id: receipt.id } : {}),
      };
    }
  }

  // REMIND-OTHER: an adult's one-time reminder for another member. The policy node has already asked the sender.
  function runRemindForOther(payload: { for: string; expression: string }): { task: string; when_text: string; action: string; undo_id?: string } {
    requirePermission("reminders:write");
    const band = runtime.band ?? speakerAgeBand(actor, new Date());
    const say = (line: string) => {
      if (runtime.capture) runtime.capture.alarm = { task: line, when_text: "", action: "remind_other" };
      return { task: line, when_text: "", action: "remind_other" };
    };
    if (!isAdultBand(band) || !["owner", "admin", "adult"].includes(actor.role)) return say("Only an adult can set a reminder for someone else.");
    const target = remindTarget(actor, payload.for);
    if (target.kind === "unknown") return say(`I don't know anyone called ${target.name} in this household. Say their name as it shows in Home.`);
    if (target.kind === "ambiguous") return say(`More than one person here is called ${target.name}. Say their full name.`);
    if (target.kind === "self") return say("That reminder is for you. Ask again without a name.");
    const name = target.person.displayName;
    if (parseRepeatingReminder(payload.expression)) return say("I can't repeat a reminder for someone else yet. Ask for one time.");
    const parsed = parseReminder(payload.expression);
    // The recipient's own content floor applies to words another person puts in front of them.
    const checked = checkReply(target.person, speakerAgeBand(target.person, new Date()), { text: parsed.task });
    if (checked.effective.action === "refuse") return say(`I can't send that reminder to ${name}.`);
    const made = scheduleCoreJob(target.person, "reminders.fire", parsed.when, { task: parsed.task, from: actor.id });
    if (!made.ok) mapWriteFailure(made.status, made.error);
    if (!db.select().from(scheduledJobs).where(eq(scheduledJobs.id, made.value.id)).get()) throw new HostError("invalid_input", "The reminder could not be saved. Please try again.");
    recordToolAudit({ personId: actor.id, tool: manifest.id, action: "create_reminder", decision: "do", band });
    const receipt = recordUndo({ personId: actor.id, turnId: turn?.id, tool: manifest.id, action: "remind", inverse: { kind: "cancel_sent_reminder", id: made.value.id } });
    const line = `I'll remind ${name}: ${parsed.task} (${parsed.when_text}).`;
    if (runtime.capture) runtime.capture.alarm = { task: line, when_text: parsed.when_text, action: "remind_other", undo_id: receipt.id };
    return { task: line, when_text: parsed.when_text, action: "remind_other", undo_id: receipt.id };
  }

  // capability_missing is the closest fit errors.json has ("A required
  // capability... is not present on this node"), used here for "the
  // real host hasn't wired this RPC at all yet" too, which is a
  // platform-wide gap, not a per-node hardware one: the catalogue has
  // no code for that distinction (a review, 2026-09-04, flagged the
  // mismatch: capability_missing's spoken_fallback, "I can't do that on
  // this device," implies switching devices would help, which isn't
  // true here). Tracked as a real spec gap in docs/dev.md rather than
  // silently picking a code and moving on; none of these paths are
  // reachable through any real product surface yet (no turn engine
  // routes to them, and the one bundled package doesn't call them), so
  // the misleading copy has no live blast radius today.
  function notImplemented(method: string): never {
    throw new HostError("capability_missing", `host.${method} is not implemented on this host build yet, on any node (Tier 0 only, see docs/dev.md)`);
  }

  // Extracted from the returned `log()` method (below) so an internal
  // caller within createHost() - memory.remember()'s own turn-provenance
  // note, step 2 - can log through the same redacted, stamped path
  // docs/ENGINEERING.md's logging standard requires, instead of a raw
  // console.log a code review (2026-09-05) found bypassing it.
  function logEntry(level: string, message: string, fields: Record<string, unknown> = {}): void {
    const entry = {
      level,
      timestamp: new Date().toISOString(),
      package: manifest.id,
      message: redactSecrets(message, secrets),
      fields: redactSecrets(fields, secrets),
    };
    console.log(JSON.stringify(entry));
  }

  return {
    async fetch(url: string, opts?: FetchOptions): Promise<unknown> {
      let parsed: URL;
      try {
        parsed = new URL(url);
      } catch {
        throw new HostError("invalid_input", `not a valid url: ${url}`);
      }
      if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
        throw new HostError("invalid_input", `unsupported url scheme: ${parsed.protocol}`);
      }
      requirePermission(`net:${parsed.host}`);

      // SEC-3 (code review, 2026-09-06): the exact same two checks this
      // function just ran against the ORIGINAL url, re-run against every
      // redirect hop's own target by attemptHttpFetch()'s loop - a
      // package declaring `net:api.example.com` gets no more than that
      // one host, permission-wise, even through a redirect, and a
      // redirect landing on the household's LAN or the hub's own tailnet
      // address is refused the same way the original url would have
      // been.
      let reachedHost = parsed.host;
      const validateHop = async (hopUrl: string): Promise<void> => {
        let hopParsed: URL;
        try {
          hopParsed = new URL(hopUrl);
        } catch {
          throw new HostError("invalid_input", `redirected to an invalid url: ${hopUrl}`);
        }
        if (hopParsed.protocol !== "http:" && hopParsed.protocol !== "https:") {
          throw new HostError("invalid_input", `redirected to an unsupported url scheme: ${hopParsed.protocol}`);
        }
        requirePermission(`net:${hopParsed.host}`);
        reachedHost = hopParsed.host;
        if (declaredServiceHost(manifest, hopParsed.host)) checkServiceWall(hopParsed.host);
        try {
          await assertNotPrivateHost(hopParsed.hostname);
        } catch (err) {
          if (err instanceof SsrfBlockedError) throw new HostError("invalid_input", err.message);
          throw new HostError("network_unreachable", `could not resolve ${hopParsed.hostname}`);
        }
      };

      // The cache sits in front of the rate limiter and the SSRF check on
      // purpose (session-d-packages-and-store.md step 3): a cache hit is
      // not a network call at all, so it should cost neither a rate-limit
      // token nor a DNS lookup - only a real doFetch() (below) reaches
      // either. A package with no `cache` declared skips straight
      // through, unaffected.
      return cachedFetch(manifest.id, manifest.cache, url, opts, async (ctx) => {
        if (declaredServiceHost(manifest, parsed.host)) checkServiceWall(parsed.host);
        const now = Date.now();
        const quietUntil = packageQuietUntil.get(parsed.host) ?? 0;
        if (now < quietUntil) {
          const minutes = Math.max(1, Math.ceil((quietUntil - now) / 60_000));
          throw new HostError("rate_limited", `${parsed.host} asked Home to slow down. Home will try it again in about ${minutes} minute${minutes === 1 ? "" : "s"}.`);
        }
        // Rate limit BEFORE the SSRF/DNS check, not after: a package
        // hammering host.fetch against a host that turns out to be blocked
        // (or invalid) still costs a real DNS lookup and connection attempt
        // per call, and the household's own hub deserves protection from
        // that regardless of whether the target was ever going to be
        // allowed - not just the destination service's own budget.
        if (!tryConsume(parsed.host, HOST_RATE_LIMITS[parsed.host] ?? FETCH_RATE_LIMIT)) {
          throw new HostError("rate_limited", `host.fetch is rate-limited for ${parsed.host} - try again shortly`);
        }

        try {
          await assertNotPrivateHost(parsed.hostname);
        } catch (err) {
          if (err instanceof SsrfBlockedError) throw new HostError("invalid_input", err.message);
          throw new HostError("network_unreachable", `could not resolve ${parsed.hostname}`);
        }

        let responseMeta: any;
        try {
          const value = await performHttpFetch(url, { ...opts, revalidate: ctx }, validateHop, (meta) => { responseMeta = meta; });
          if (declaredServiceHost(manifest, parsed.host) && responseMeta) {
            recordServiceWallOutcome(reachedHost, responseMeta.status, Boolean(HOST_BLOCK_FLOOR_S[parsed.host]) && responseMeta.status >= 200 && responseMeta.status < 300 && typeof value === "string");
          }
          if (HOST_BLOCK_FLOOR_S[parsed.host] && responseMeta?.status >= 200 && responseMeta.status < 300 && typeof value === "string") {
            packageFailureCounts.set(parsed.host, 1);
            packageQuietUntil.set(parsed.host, Date.now() + HOST_BLOCK_FLOOR_S[parsed.host]! * 1000);
            await recordServiceOutcome(parsed.host, { ok: false, status: responseMeta.status, error: new Error("captcha or sign-in access wall") });
            throw new HostError("rate_limited", `${parsed.host} asked Home to slow down. Home will try it again in about 60 minutes.`);
          }
          if (responseMeta?.status === 304 || (responseMeta?.status >= 200 && responseMeta.status < 300)) {
            packageFailureCounts.delete(parsed.host); packageQuietUntil.delete(parsed.host);
          }
          await recordServiceOutcome(parsed.host, { ok: true });
          if (responseMeta?.status === 304) return { marker: CACHE_NOT_MODIFIED, meta: responseMeta };
          if (manifest.cache && (opts?.method ?? "GET").toUpperCase() === "GET" && responseMeta) return packageCacheResponse(value, { ...responseMeta, noStore: /\bno-store\b/i.test(responseMeta.cacheControl ?? "") });
          return value;
        } catch (err) {
          const status = err instanceof HostError ? Number(err.message.match(/returned HTTP (\d+)/)?.[1]) : undefined;
          const failureMeta = err instanceof HostError ? packageResponseMeta.get(err) : undefined;
          const actualStatus = failureMeta?.status ?? status;
          // A 429 that says when to come back keeps that time (the quiet window below); one that does not raises the wall.
          const saidWhen = actualStatus === 429 && parseRetryAfter(failureMeta?.retryAfter ?? null, Date.now()) !== null;
          if (declaredServiceHost(manifest, reachedHost) && !saidWhen) recordServiceWallOutcome(reachedHost, actualStatus);
          const blockFloor = HOST_BLOCK_FLOOR_S[parsed.host];
          if (actualStatus === 429 || actualStatus === 503 || (actualStatus !== undefined && actualStatus >= 500 && (packageFailureCounts.get(parsed.host) ?? 0) >= 1) || (blockFloor !== undefined && actualStatus === 403)) {
            const count = (packageFailureCounts.get(parsed.host) ?? 0) + 1;
            packageFailureCounts.set(parsed.host, count);
            const retryAfter = parseRetryAfter(failureMeta?.retryAfter ?? responseMeta?.retryAfter ?? null, Date.now());
            const wait = backoffSeconds(blockFloor ? blockFloor / 2 : 60, count, retryAfter, blockFloor ? blockFloor / 2 : 60, blockFloor ? 86_400 : 3600);
            packageQuietUntil.set(parsed.host, Date.now() + wait * 1000);
          } else if (actualStatus !== undefined && actualStatus >= 500) packageFailureCounts.set(parsed.host, (packageFailureCounts.get(parsed.host) ?? 0) + 1);
          const classified = classifyServiceOutcome(err, Number.isFinite(status) ? status : undefined);
          await recordServiceOutcome(parsed.host, { ok: false, status: Number.isFinite(status) ? status : undefined, error: classified.outcome === "limited" ? new Error("captcha or sign-in access wall") : err });
          throw err;
        }
      }, resolveDataSourceProvenance(manifest, url));
    },
    memory: {
      // Async as of step 5 (session-a-intelligence.md): a real embed()
      // call is real I/O, so this package-facing recall now genuinely
      // has something to await, the same justification host.fetch/
      // home.call_service already carry in this interface. Host.memory.
      // recall's own interface type stays widened to allow either shape
      // (spec/emulators/ts/host-emulator.ts's own comment) so the
      // deterministic test emulator doesn't need to change at all.
      async recall(query: string, opts?: { scope?: string; person?: string }): Promise<MemoryRecordLike[]> {
        requirePermission("memory:read");
        // Conversational package recall is turn-scoped: a person gets their
        // own person memories plus authorized household memories, while an
        // owner/admin does not accidentally pull a child's private facts
        // into ordinary chat. Explicit parental inspection uses the memory
        // routes, not this package port.
        const listOpts: memory.ListOptions = { selfOnly: true };
        if (opts?.scope === "household" || opts?.scope === "person" || opts?.scope === "self") {
          listOpts.scope = opts.scope;
        }
        if (opts?.person) {
          if (opts.person !== actor.id) {
            throw new HostError("permission_denied", "packages cannot recall another person's memories");
          }
          listOpts.person = actor.id;
        }
        const queryVector = await memory.embedQueryForRecall(query);
        return memory
          .recall(actor, query, { ...listOpts, queryVector })
          .map(({ record }) => ({ id: record.id, text: record.text, category: record.category, scope: record.scope, person: record.person }));
      },
      remember(text: string, category?: string, scope?: string, _person?: string | null): string {
        requirePermission("memory:write");
        if ([...text].length > REMEMBER_TEXT_MAX_CHARS) {
          mapWriteFailure(400, "Remembered text must be 500 characters or fewer.");
        }
        // Preserve the established credential refusal copy before the
        // household-scope refusal below.
        if (detectCredential(text).detected) mapWriteFailure(400, CREDENTIAL_SAFE_MESSAGE);
        // Household writes need a confirmation card for adults and a
        // review queue for minors. Neither exists yet, so nothing may be
        // widened beyond the speaking person's own memory.
        if (scope === "household") {
          const reason = speakerAgeBand(actor, new Date()) === "adult"
            ? HOUSEHOLD_REMEMBER_ADULT_REFUSAL
            : HOUSEHOLD_REMEMBER_MINOR_REFUSAL;
          mapWriteFailure(403, reason);
        }
        // The tool has one target: the speaking person's own scope. A
        // supplied person id is ignored so recipes cannot write for a
        // different household member.
        const resolvedScope = "person";
        const resolvedPerson = actor.id;
        // Provenance: the turn id when this call is happening inside a
        // turn (see createHost()'s own comment on why there's no second
        // field for the package id), package id otherwise.
        const source = turn?.id ?? `package:${manifest.id}`;
        if (turn?.id) logEntry("info", "remembered via turn", { turn_id: turn.id });
        // MEM-AUDIT-02 (the preview, 2026-10-31): the model's tool call
        // paraphrased "my daughter Nova loves horses" as "Nova's daughter
        // loves horses". When the person's own sentence carries every
        // content word of the paraphrase, their sentence is stored instead;
        // the judge's pass over the turn then resolves it ("Nova, Sage's
        // daughter, loves horses") and supersedes this row.
        const stored = nameTheSpeaker(turn?.userText ? userClauseFor(text, turn.userText) : text, actor.displayName);
        const result = memory.remember(actor, {
          text: stored,
          category: category ?? "fact",
          tier: "durable",
          scope: resolvedScope,
          person: resolvedPerson,
          source,
          importance: 0.5,
          evidence: toolWriteEvidence(turn?.userText),
        });
        if (!result.ok) mapWriteFailure(result.status, result.error);
        return result.value.id;
      },
    },
    // ARTIFACT-02: the sanctioned way a Tier 0 recipe writes a live chat
    // artifact-card/canvas-split document (docs/dev.md's "ARTIFACT-02,
    // designed"). Synchronous like memory.remember, not fetch: backed by
    // lib/artifacts.ts's own synchronous SQLite writer, nothing to await.
    artifact: {
      create(input: { title: string; kind: string; body: string }): { id: string; version: number } {
        requirePermission("artifact:write");
        // turn_id is a required FK on the Artifact record (artifact.schema.json)
        // - unlike memory.remember's own free-text `source`, there is no
        // fallback shape for "no turn": a live chat artifact always has
        // one. `turn.conversationId` is passed straight from the
        // caller's own in-flight turn context (the retired turn engine already
        // has it every place it calls runPlugin() with a turn id),
        // never looked up from conversationTurns: that row is written
        // by logTurn() only once the WHOLE turn finishes composing,
        // well after any tool outcome (including this one) has already
        // run - a DB lookup here always missed for a real live turn,
        // the only turn this ever runs on (found live, 2026-09-21,
        // verifying SHELL-02 slice 4: every test that passed before
        // this fix had pre-inserted the row itself,
        // packageHostArtifact.test.ts's own turnFor(), which no real
        // turn ever does up front). getmaipai/home#131 closed the
        // deeper gap this fix alone didn't: `createArtifact()` below
        // used to fail its own foreign-key constraint against
        // conversationTurns, since that row genuinely didn't exist yet
        // at this point in a real turn - the turn machine
        // now writes a real, minimal row for this exact turn id before
        // anything else runs (conversationHistory.ts's
        // `insertProvisionalTurn()`), so the FK this insert needs is
        // always satisfied by the time any tool outcome, this one
        // included, can possibly run.
        if (!turn?.id || !turn.conversationId) {
          throw new HostError("not_found", "host.artifact.create needs a conversation turn to attach to");
        }
        // TEMP-CHAT-01: turn.id/turn.conversationId are always populated
        // for a temporary turn too (runPlugin()'s callers pass them
        // unconditionally), but insertProvisionalTurn() is deliberately
        // never called for one, so there's no conversation_turns row for
        // createArtifact()'s own FK to attach to - an uncaught FK
        // violation, not the clean refusal the missing-turn case above
        // gets. A dormant gap before this feature (nothing routed
        // `ephemeral` here in practice); TEMP-CHAT-01 turns temporary
        // conversations into something people actually use, which
        // promotes it from a dormant crash to a routine one, so it's
        // fixed here rather than left for someone to rediscover.
        // Thrown the identical way the check above already does - one
        // shape of refusal, not two - so it travels the same normal
        // declined-tool-outcome path, never an unhandled exception
        // mid-stream.
        if (isTemporaryConversation(turn.conversationId)) {
          throw new HostError("permission_denied", "Documents aren't available in a temporary chat because nothing is saved.");
        }
        // The identical provenance FIELD memory.remember() already uses
        // for its own `source` (docs/dev.md's "Provenance" note) -
        // unlike remember()'s `turnId ?? package:${manifest.id}`, there
        // is no fallback branch to write here: the throw above already
        // guarantees turn.id is bound by this point (turn_id is a
        // required FK, not a free-text field with room for a package-id
        // shaped placeholder), so provenance is always exactly the turn
        // id, never a bare `??` expression that can't actually fall
        // through (a code review flagged the misleading dead branch an
        // earlier draft carried here).
        const value = createArtifact({
          conversationId: turn.conversationId,
          turnId: turn.id,
          kind: input.kind as ArtifactValue["kind"],
          title: input.title,
          body: input.body,
          createdBy: actor.id,
          provenance: turn.id,
        });
        return { id: value.id, version: value.version };
      },
      // `kind` is deliberately absent: an existing artifact's kind never
      // changes, and recipe.schema.json's own `kind` field on this step
      // stays required regardless so the templating layer never needs an
      // optional-on-update case.
      update(input: { artifact_id: string; title: string; body: string }): { id: string; version: number } {
        requirePermission("artifact:write");
        if (!turn?.id) {
          throw new HostError("not_found", "host.artifact.update needs a conversation turn to attach to");
        }
        // TEMP-CHAT-01 (code review, 2026-09-22): the identical gap
        // create() just above was fixed for - a new version still needs
        // a real conversation_turns row for THIS turn's own id to
        // attach to (updateArtifact()'s turnId FK), and one never
        // exists for a temporary turn, whatever conversation the
        // artifact being edited originally belonged to.
        if (turn.conversationId && isTemporaryConversation(turn.conversationId)) {
          throw new HostError("permission_denied", "Documents aren't available in a temporary chat because nothing is saved.");
        }
        // lib/artifacts.ts's own updateArtifact() has no actor check at
        // all (it isn't reachable any other way - routes/artifacts.ts is
        // read-only, this host method is the one write path), so a
        // household member editing THEIR OWN artifact from a real live
        // chat could otherwise supersede anyone else's by guessing an id.
        // not_found (never permission_denied), matching
        // routes/artifacts.ts's own "can't see it, so it doesn't exist"
        // convention for someone else's artifact.
        const owned = getArtifactRow(input.artifact_id);
        if (!owned || owned.createdBy !== actor.id) {
          throw new HostError("not_found", `no artifact version ${input.artifact_id}`);
        }
        // Same provenance field as create() above, and the same reason
        // there's no `?? package:${manifest.id}` fallback: turn.id is
        // guaranteed bound by the throw above.
        const result = updateArtifact({
          currentId: input.artifact_id,
          title: input.title,
          body: input.body,
          turnId: turn.id,
          createdBy: actor.id,
          provenance: turn.id,
        });
        if (!result.ok) {
          // lib/artifacts.ts's own updateArtifact(): 404 for an unknown
          // version, 409 for one that is no longer current (editing a
          // historical version is not a supported move) - mapped to the
          // EXISTING errors.json codes host-emulator.ts's own deterministic
          // implementation already uses, not a bespoke code.
          throw new HostError(result.status === 404 ? "not_found" : "invalid_input", result.error);
        }
        // OpResult (lib/entities.ts) types `ok` as plain boolean, not a
        // discriminated literal, so the check above doesn't narrow
        // `value` away from possibly-undefined - updateArtifact() always
        // sets it on ok:true (its own last line).
        const value = result.value!;
        return { id: value.id, version: value.version };
      },
    },
    action: {
      emit(kind: string, _payload?: unknown): void {
        requirePermission(`actions:${kind}`);
        notImplemented("action.emit");
      },
    },
    home: {
      async call_service(rawDomain: string, service: string, target: unknown, data?: unknown): Promise<void> {
        // Normalized once and used for every decision below (permission,
        // the security-domain check, and the real call) - the same
        // protection host.fetch's net:<host> gets for free from URL's own
        // hostname lowercasing. Without this, a manifest declaring
        // "home:Lock" and calling call_service("Lock", ...) would pass
        // requirePermission's exact-string match but miss
        // isHomeAssistantSecurityDomain's lowercase-only check, silently
        // skipping the consequential:true requirement this check exists
        // to enforce (found in review, 2026-09-05). Real Home Assistant
        // domains are canonically lowercase anyway, so this costs nothing
        // for a correctly-written package.
        const domain = rawDomain.toLowerCase();
        requirePermission(`home:${domain}`);
        if (isHomeAssistantSecurityDomain(domain) && manifest.consequential !== true) {
          throw new HostError(
            "permission_denied",
            `${manifest.id} must declare "consequential": true to call the security domain "${domain}"`,
          );
        }
        await homeCallService(domain, service, target, data ?? null);
      },
    },
    integration: {
      // Home Assistant (session-d-packages-and-store.md step 4) and
      // searxng (step 7, the websearch package's own case) are the two
      // integrations reachable through this generic path today - two
      // reads, neither with home.call_service's own dedicated,
      // domain-gated write shape to reuse. Every other id/method
      // combination stays capability_missing; this is deliberately not a
      // registry pattern for two entries.
      // SETTINGS-LAYERS-01c: every site-block check under a web search or page read is for this actor, so their own
      // overrides (a block they or an admin added) apply to results, page reads and the pictures taken from them.
      call(id: string, method: string, args?: unknown): Promise<unknown> {
        return runAsBlockViewer(actor.id, async () => {
        requirePermission(`integration:${id}`);
        if (id === "home_assistant" && method === "get_state") {
          return homeAssistantGetState(args);
        }
        if (id === "searxng" && method === "search") {
          return householdSearch({ actor, args, turn, runtime });
        }
        if (id === "searxng" && method === "page.read") {
          // KS-MODE-01: `search.source_mode.web = offline` turns page reads off with web search.
          // SEARCH-RATING-03 (F): the turn's own band can only tighten it, as in the search branch (chat rule 0: an unknown speaker on a shared surface gets the child result).
          const readSpeakerBand = speakerAgeBand(actor, new Date());
          const readBand = runtime.band ? stricterBand(readSpeakerBand, runtime.band) : readSpeakerBand;
          const readTemporary = turn?.conversationId !== undefined && isTemporaryConversation(turn.conversationId);
          if (webSideOff(readBand, readTemporary)) throw new HostError("permission_denied", refuseWeb(readBand, readTemporary));
          // MINOR-SEARCH-01f: an address carrying an email, phone or id number is not fetched for a minor.
          if (readBand !== "adult" && closedFormatHit(JSON.stringify(args ?? {}))) throw new HostError("invalid_input", MINOR_QUERY_PERSONAL_NOTE);
          // MINOR-SEARCH-01e-5: a blocked site is not fetched for a child or teen (each redirect hop is checked in pageFetch).
          const readUrl = (args as { url?: unknown } | undefined)?.url;
          const blockedRead = (): HostError => new HostError("network_unreachable", "That page isn't available.");
          if (typeof readUrl === "string" && !urlAllowedFor(readBand, readUrl)) throw blockedRead();
          const doc = await searxngPageRead(args, runtime.signal, readBand === "adult" ? undefined : readBand, { temporary: readTemporary });
          // THIN-4C: a page a child or teen asks for by address passes the
          // same floor before their model call can see it.
          if (readBand !== "adult" && checkSafety(`${doc.title}. ${doc.text}`, { isMinor: true }).flagged) {
            throw new HostError("network_unreachable", "That page isn't available.");
          }
          return doc;
        }
        notImplemented("integration.call");
        });
      },
    },
    speak: {
      sentence(_text: string): void {
        requirePermission("speak");
        notImplemented("speak.sentence");
      },
    },
    llm: {
      // The recipe interpreter's own llm_complete step (spec/interpreters/
      // ts/recipe-interpreter.ts) is the only caller today, always with a
      // single user-role message - but this reads whatever `messages`
      // array it's given, the same shape lib/llm.ts's own complete()
      // takes, so a future caller isn't boxed into a single-prompt shape.
      async complete(opts: unknown): Promise<unknown> {
        requirePermission("llm:complete");
        const messages = (opts as { messages?: unknown } | null)?.messages;
        // No shape check here beyond the cast: lib/llm.ts's own
        // complete() already validates messages (non-empty array, every
        // entry a real role/content pair) via its own validate() - a
        // second hand-maintained copy here (a code review, 2026-09-06,
        // found an earlier version doing exactly that) only had to drift
        // out of sync with it, since it checked array-non-emptiness but
        // not per-message shape the way validate() does.
        // MINOR-TOPICS-01c: a child or teen's package call carries the topic block first.
        const result = await llmComplete("chat", topicMessages(actor, (messages ?? []) as LlmMessage[]));
        if (!result.ok) {
          // lib/llm.ts's own error codes aren't errors.json's own
          // vocabulary - remapped to the closest real HostError code
          // rather than leaking a foreign one past this boundary (the
          // same "the host wraps errors" rule every other real method
          // here follows). `invalid_input` maps directly (identical
          // meaning); "chat" is the only role this call site ever passes
          // and lib/llm.ts's own IMPLEMENTED_ROLES has just that one
          // entry, so `unsupported_role` can't actually fire here today -
          // any other failure is a model that isn't loaded, exactly
          // errors.json's own `model_unavailable`.
          throw new HostError(result.code === "invalid_input" ? "invalid_input" : "model_unavailable", result.error);
        }
        return { text: result.value.text };
      },
    },
    camera: {
      still(): unknown {
        requirePermission("camera:still");
        notImplemented("camera.still");
      },
    },
    ocr: {
      async read(image: unknown): Promise<string> {
        requirePermission("ocr");
        const input = image as { bytes?: unknown; media_type?: unknown };
        const bytes = input instanceof Uint8Array ? input : input?.bytes instanceof Uint8Array ? input.bytes : null;
        if (!bytes || typeof input?.media_type !== "string") throw new HostError("invalid_input", "host.ocr.read needs image bytes and media_type");
        const result = await runRapidOcr(bytes, input.media_type);
        if (!result.ok) throw new HostError(result.code, result.error);
        return result.text;
      },
    },
    config: {
      // No permission exists in the vocab for a package's own declared
      // config: authorization is already the settings store's own
      // scope-read rule (household settings are readable by anyone
      // signed in), applied by listValues itself.
      get(key: string): unknown {
        const result = settings.listValues(actor, "household");
        if (!result.ok) return null;
        return result.value.find((v) => v.key === key)?.value ?? null;
      },
    },
    log: logEntry,
    // `inputs` (step 8) closes a real, previously-documented gap: this
    // used to always pass {}, so a job scheduled from a recipe's own
    // `schedule` step re-fired the package with an empty input scope.
    schedule(when: string, job: string, inputs: Record<string, unknown> = {}): string {
      requirePermission("schedule");
      const result = scheduleJob(actor, manifest.id, job, when, inputs);
      if (!result.ok) mapWriteFailure(result.status, result.error);
      return result.value.id;
    },
    reminders: {
      // The real natural-language time/task extraction (reminderParsing.ts,
      // chrono-node) and the real scheduling both happen here - a
      // declarative recipe step can do neither for itself. Schedules a
      // "core" job (scheduleCoreJob, lib/scheduler.ts), never a "plugin"
      // one: firing later raises `remind.due` directly (CORE_JOBS'
      // `reminders.fire`), it never re-runs this recipe.
      set(text: string): {
        task: string;
        schedule_task?: string;
        when_text: string;
        action: string;
        undo_id?: string;
      } {
        if (manifest.id === "remind") {
          if (text.startsWith(REMIND_FOR_PREFIX)) return runRemindForOther(JSON.parse(text.slice(REMIND_FOR_PREFIX.length)) as { for: string; expression: string });
          const listCall = parseRemindListCall(text);
          if (listCall) return runRemindListCall(listCall);
          const structuredList = parseListCall(text);
          if (structuredList) return runStructuredListCall(structuredList);
          const reminderCall = parseAlarmCall("remind", text);
          if (reminderCall) {
            runReminderCall(reminderCall);
            return { task: "", when_text: "", action: reminderCall.action };
          }
        }
        requirePermission("reminders:write");
        const untilDone = text.startsWith(REMIND_UNTIL_DONE_PREFIX);
        const words = untilDone ? text.slice(REMIND_UNTIL_DONE_PREFIX.length) : text;
        const repeating = parseRepeatingReminder(words);
        const parsed = repeating ?? parseReminder(words);
        let jobId: string;
        let whenTextOfSet = parsed.when_text;
        if (repeating) {
          // The same hub clock the one-time path reads the words in.
          const first = new Date(repeating.when);
          const time = `${String(first.getHours()).padStart(2, "0")}:${String(first.getMinutes()).padStart(2, "0")}`;
          const made = createRepeatingReminder(actor.id, repeating.task, { time, days: repeating.days, zone: Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC" }, undefined, untilDone);
          if (!made) throw new HostError("invalid_input", "The reminder could not be saved. Please try again.");
          jobId = made.jobId;
          whenTextOfSet = `${daysPhrase(repeating.days)} at ${clockText(time)}`;
        } else {
          const result = scheduleCoreJob(actor, "reminders.fire", parsed.when, { task: parsed.task, ...(untilDone ? { untilDone } : {}) });
          if (!result.ok) mapWriteFailure(result.status, result.error);
          jobId = result.value.id;
        }
        if (!db.select().from(scheduledJobs).where(eq(scheduledJobs.id, jobId)).get()) {
          throw new HostError("invalid_input", "The reminder could not be saved. Please try again.");
        }
        const receipt = recordUndo({
          personId: actor.id,
          turnId: turn?.id,
          tool: manifest.id,
          action: "remind",
          inverse: { kind: "cancel_reminder", id: jobId },
        });
        // The reply reads from when_text, so the person hears that this one repeats.
        const said = untilDone ? `${whenTextOfSet}, then every 10 minutes until you mark it done` : whenTextOfSet;
        return { task: parsed.task, when_text: said, action: "set", undo_id: receipt.id };
      },
    },
    timers: {
      // Deterministic duration parsing (reminderParsing.ts), not a
      // language model - see that file's own header for why a timer's
      // precision needs exact arithmetic. Same core-job shape as
      // reminders.set above; firing raises `timer.done` directly.
      set(text: string): {
        label: string;
        when_text: string;
        undo_id?: string;
      } {
        const alarmCall = manifest.id === "timer" ? parseAlarmCall("timer", text) : null;
        if (alarmCall) {
          runAlarmCall(alarmCall);
          return { label: "", when_text: "" };
        }
        requirePermission("timers:write");
        const parsed = parseTimerDuration(text);
        const result = scheduleCoreJob(actor, "timers.fire", parsed.when, { label: parsed.label });
        if (!result.ok) mapWriteFailure(result.status, result.error);
        if (!db.select().from(scheduledJobs).where(eq(scheduledJobs.id, result.value.id)).get()) {
          throw new HostError("invalid_input", "The timer could not be saved. Please try again.");
        }
        const receipt = recordUndo({
          personId: actor.id,
          turnId: turn?.id,
          tool: manifest.id,
          action: "timer",
          inverse: { kind: "cancel_reminder", id: result.value.id },
        });
        return { label: parsed.label, when_text: parsed.when_text, undo_id: receipt.id };
      },
    },
    files: {
      read(path: string): unknown {
        requirePermission(`files:${path}`);
        notImplemented("files.read");
      },
      write(path: string, _data: unknown): void {
        requirePermission(`files:${path}`);
        notImplemented("files.write");
      },
      list(_prefix: string): string[] {
        notImplemented("files.list");
      },
    },
    data: {
      // Not a Tier 0 recipe op (no `forget` step exists in recipe.schema.
      // json) and not in the permissions vocab: this is a privileged
      // erasure call a Tier 1 package or an admin flow would make, backed
      // directly by memory.forget()'s own authorization
      // (assertCanForgetOrExport), not a package permission.
      forget(person: string): number {
        const result = memory.forget(actor, person);
        if (!result.ok) mapWriteFailure(result.status, result.error);
        deleteAttachmentsForPerson(person);
        return result.value.deleted;
      },
    },
    // Real as of session-d-packages-and-store.md step 4: a package's own
    // self-diagnostic snapshot - id, version, tier, and the permissions
    // it actually declared (not whether each is currently working; a
    // real health check per permission, e.g. "is net:api.open-meteo.com
    // reachable right now," is F's Health/Repairs surface's job, not
    // this method's). Genuinely useful today even with nothing else
    // behind it: "what does this package think it is" is a real,
    // answerable question a support flow can already ask.
    diagnostics(): unknown {
      return {
        id: manifest.id,
        version: manifest.version,
        tier: manifest.tier,
        permissions: manifest.permissions ?? [],
      };
    },
  } as unknown as Host;
}
