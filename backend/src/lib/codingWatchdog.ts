// P2 gap C: one watchdog and one set of caps for every Code worker (the local coder, Claude Code, Codex, Claude API, a paired computer).
// Nothing here knows a worker: a turn is quiet when no event reached the host, an ask expires to a no, a session lives for a bounded time.
// Reuse check (checked before writing this file): `withTimeout` with `STREAM_IDLE_TIMEOUT_MS` in lib/modelDownload.ts bounds one stream read, so it has no pause for an ask, no longer limit for a tool call
// and no session table; `checkStalledSidecarStarts` and `expireStalledStart` in lib/sidecars.ts judge an engine start that never became ready, not a running turn; `AbortSignal.timeout` is one fixed deadline that
// activity cannot reset and the test clock cannot drive; the per-message budget (`budgetMs`) and `expirePausedSessions` in lib/codingTurns.ts and the computer-ask timer in lib/codingBridge.ts are each one fixed
// deadline. None can be the quiet watch, the stop grace or the session caps, so this file adds them once; the ask timer and the message budget keep their own code and now read this clock.
// Time comes from one injectable clock so tests drive it without waiting. Rule 6a: log lines carry ids and reason codes only.
import { getHouseholdSettingValue } from "@/lib/settings";

/** The clock every watchdog timer reads. Tests swap it for a fake that advances by hand. */
export interface WatchClock { now(): number; setTimer(fn: () => void, ms: number): unknown; clearTimer(handle: unknown): void }
const realClock: WatchClock = {
  now: () => Date.now(),
  setTimer: (fn, ms) => { const handle = setTimeout(fn, ms); (handle as { unref?: () => void }).unref?.(); return handle; },
  clearTimer: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
};
let clock: WatchClock = realClock;
export function __setWatchClockForTests(next: WatchClock | null): void { clock = next ?? realClock; }
export const watchNow = (): number => clock.now();
export const watchTimer = (fn: () => void, ms: number): unknown => clock.setTimer(fn, ms);
export const watchClear = (handle: unknown): void => clock.clearTimer(handle);

/** Defaults and minimums match the spec keys `coding.turn_quiet_seconds`, `coding.ask_expire_minutes`, `coding.session_max_hours`, `coding.session_idle_minutes`. */
export const DEFAULT_TURN_QUIET_SECONDS = 300;
export const DEFAULT_ASK_EXPIRE_MINUTES = 30;
export const DEFAULT_TOOL_QUIET_MINUTES = 30;
export const DEFAULT_SESSION_MAX_HOURS = 8;
export const DEFAULT_SESSION_IDLE_MINUTES = 30;
/** After a stop is asked, an agent that has not returned in this long is given up on: the turn ends, the slot and the process are released. */
export const STOP_GRACE_MS = 20_000;
/** How often the session caps are checked. */
export const SESSION_SWEEP_MS = 60_000;

function limit(key: string, fallback: number, min: number): number {
  let value: unknown;
  try { value = getHouseholdSettingValue(key); } catch { value = undefined; }
  return typeof value === "number" && Number.isFinite(value) && value >= min ? value : fallback;
}
export const turnQuietMs = (): number => limit("coding.turn_quiet_seconds", DEFAULT_TURN_QUIET_SECONDS, 30) * 1000;
/** While a tool call is in flight (a build, a test run) the agent is silent by nature: the longer `coding.tool_quiet_minutes` applies instead, never less than the plain quiet limit. */
export const toolQuietMs = (): number => Math.max(limit("coding.tool_quiet_minutes", DEFAULT_TOOL_QUIET_MINUTES, 1) * 60_000, turnQuietMs());
export const askExpireMs = (): number => limit("coding.ask_expire_minutes", DEFAULT_ASK_EXPIRE_MINUTES, 1) * 60_000;
export const sessionMaxMs = (): number => limit("coding.session_max_hours", DEFAULT_SESSION_MAX_HOURS, 1) * 3_600_000;
export const sessionIdleMs = (): number => limit("coding.session_idle_minutes", DEFAULT_SESSION_IDLE_MINUTES, 1) * 60_000;

/** Why the watchdog or a cap stopped something. Each is a reason code the person reads as a plain sentence (lib/codingFailureCopy.ts); never an error text. */
export type WatchStop = "quiet_stop" | "session_max_time" | "session_idle_stop";

/**
 * A quiet-turn watch: `touch()` on every sign of life; when nothing touches for `quietMs`, `onQuiet` runs once. While `paused()` is true (a person is being asked something)
 * the clock does not run: waiting for an answer is the ask's own expiry, not silence. One timer, re-armed for the time left, so a busy turn costs nothing per event.
 */
export function quietWatch(opts: { quietMs: number | (() => number); paused?: () => boolean; onQuiet: () => void }): { touch(): void; recheck(): void; stop(): void } {
  const limitMs = (): number => (typeof opts.quietMs === "function" ? opts.quietMs() : opts.quietMs);
  let last = clock.now(); let handle: unknown = null; let done = false;
  const arm = (ms: number): void => { if (handle !== null) clock.clearTimer(handle); handle = clock.setTimer(check, ms); };
  function check(): void {
    if (done) return;
    if (opts.paused?.()) { last = clock.now(); arm(limitMs()); return; }
    const left = limitMs() - (clock.now() - last);
    if (left > 0) { arm(left); return; }
    done = true; opts.onQuiet();
  }
  arm(limitMs());
  return {
    touch: () => { last = clock.now(); },
    /** The limit changed (a tool call started or ended): re-arm from the last sign of life so a shorter limit is not missed. */
    recheck: () => { if (done) return; last = clock.now(); arm(limitMs()); },
    stop: () => { done = true; if (handle !== null) clock.clearTimer(handle); },
  };
}

/** The agent did not come back after its stop was asked. */
export class StopGraceExpired extends Error { constructor() { super("stop_grace_expired"); this.name = "StopGraceExpired"; } }

/** Settles like `work`, except that once `signal` aborts the work has `graceMs` to finish; after that this rejects with `StopGraceExpired` and the caller moves on. */
export function raceAfterAbort<T>(work: Promise<T>, signal: AbortSignal, graceMs: number = STOP_GRACE_MS): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    let handle: unknown = null;
    const onAbort = (): void => { handle = clock.setTimer(() => reject(new StopGraceExpired()), graceMs); };
    if (signal.aborted) onAbort(); else signal.addEventListener("abort", onAbort, { once: true });
    work.then(resolve, reject).finally(() => { if (handle !== null) clock.clearTimer(handle); signal.removeEventListener("abort", onAbort); });
  });
}

/** For an agent that owns a process: once `signal` aborts, `close` runs after `graceMs` unless the returned `dispose` ran first (the turn returned on its own). */
export function closeAfterAbort(signal: AbortSignal, close: () => void | Promise<void>, graceMs: number = STOP_GRACE_MS): () => void {
  let handle: unknown = null;
  const onAbort = (): void => { handle = clock.setTimer(() => { void Promise.resolve(close()).catch(() => undefined); }, graceMs); };
  if (signal.aborted) onAbort(); else signal.addEventListener("abort", onAbort, { once: true });
  return () => { if (handle !== null) clock.clearTimer(handle); signal.removeEventListener("abort", onAbort); };
}

/** One session's live window: from the first turn that started its agent until the agent is released. */
interface Live { startedAt: number; lastActiveAt: number }
const live = new Map<string, Live>();
/** A turn of this session starts (or restarts) its agent: opens the live window when there is none. */
export function sessionWentLive(sessionId: string): void {
  const now = clock.now(); const known = live.get(sessionId);
  if (known) known.lastActiveAt = now; else live.set(sessionId, { startedAt: now, lastActiveAt: now });
}
export function sessionActive(sessionId: string): void { const known = live.get(sessionId); if (known) known.lastActiveAt = clock.now(); }
export function sessionReleased(sessionId: string): void { live.delete(sessionId); }
export function liveSessionIds(): string[] { return [...live.keys()]; }
/** Sessions whose cap is reached: the wall-clock cap applies always, the idle cap only while no turn is running. Pure over the live table. */
export function dueSessions(isWorking: (sessionId: string) => boolean, now: number = clock.now()): { sessionId: string; why: WatchStop }[] {
  const max = sessionMaxMs(); const idle = sessionIdleMs(); const due: { sessionId: string; why: WatchStop }[] = [];
  for (const [sessionId, row] of live) {
    if (now - row.startedAt >= max) due.push({ sessionId, why: "session_max_time" });
    else if (!isWorking(sessionId) && now - row.lastActiveAt >= idle) due.push({ sessionId, why: "session_idle_stop" });
  }
  return due;
}
export function __resetWatchdogForTests(): void { live.clear(); clock = realClock; }
