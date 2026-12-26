// The local coder's idle watchdog (R16). The wall-clock cap in codingTurns.ts ends a turn that runs too long; this ends one that has gone quiet: the agent
// round is alive but has produced no event for the idle period (a hung model, a stuck process). It ends the turn as FAILED (not as a person's stop), aborts the
// exec so nothing keeps running, closes any held ask, writes one plain line for the person, and returns, so the turn's normal failure path frees the household
// queue slot. A held ask pauses the clock: a person thinking about a card is not an idle agent (the ask has its own timeout).
// Rule 6a: the log line and the thrown error carry a reason code only.
import { appendLogLine } from "@/lib/log";
import { appendCodingMessage } from "@/lib/codingTranscript";
import { denyPendingFor } from "@/lib/codingBridge";
import type { CodingHost } from "@/lib/codingBridge";

/** Reason code on the failed turn (the stopped part's `code`). */
export const IDLE_REASON = "agent_idle";
/** An agent that has produced nothing for this long is stopped. Shorter than the 30 minute wall clock, long enough for a slow first reply from a large model. */
export const DEFAULT_IDLE_MINUTES = 10;

/** Starts a timer and returns how to cancel it. Injectable so a test moves the clock by hand. */
export interface IdleScheduler { set(fn: () => void, ms: number): () => void }
const realScheduler: IdleScheduler = { set(fn, ms) { const t = setTimeout(fn, ms); t.unref?.(); return () => clearTimeout(t); } };
let override: { ms?: number; scheduler?: IdleScheduler } = {};
export function __setIdleWatchForTests(next: { ms?: number; scheduler?: IdleScheduler } | null): void { override = next ?? {}; }
export const idleMs = (): number => override.ms ?? DEFAULT_IDLE_MINUTES * 60_000;

/** The one plain line the person reads: what went wrong, what to do. */
export function idleLine(ms: number): string {
  const minutes = Math.max(1, Math.round(ms / 60_000));
  return `The coding agent went quiet for ${minutes} ${minutes === 1 ? "minute" : "minutes"}, so Home stopped this step. Send your message again to try once more, or stop the session.`;
}

/** Only agents that say so are watched (the Pi agent, on the hub and on a paired computer). Other workers keep their own watchdogs and are never ended here. */
const watchedAgents = new WeakSet<object>();
export function idleWatched<T extends object>(agent: T): T { watchedAgents.add(agent); return agent; }
/** The host a watched agent gets: `beat` says "still alive" for output that maps to no event (a tool starting, thinking, a helper's own steps). */
export type WatchedHost = CodingHost & { beat(): void };
/** Called by the agent for every line of its own output. A no-op on a host that is not watched. */
export function beat(host: CodingHost): void { (host as Partial<WatchedHost>).beat?.(); }

export interface IdleWatchInput<T> {
  /** The agent about to run; one that never called idleWatched runs unwatched. */
  agent: object;
  sessionId: string; personId: string; turnId: string;
  /** The turn's own signal (the person's Stop, the wall clock, the kill switch). */
  signal: AbortSignal;
  host: CodingHost;
  /** Runs the agent with the watched signal and host. */
  run(signal: AbortSignal, host: CodingHost): Promise<T>;
}

/** Runs the agent under the idle watch. Throws an error whose `reason` is `agent_idle` when the agent went quiet; otherwise returns the agent's result. */
export async function runWithIdleWatch<T>(input: IdleWatchInput<T>): Promise<T> {
  if (!watchedAgents.has(input.agent)) return input.run(input.signal, input.host);
  const scheduler = override.scheduler ?? realScheduler; const period = idleMs();
  const watched = new AbortController();
  const forward = () => watched.abort();
  if (input.signal.aborted) watched.abort(); else input.signal.addEventListener("abort", forward, { once: true });
  let cancel: () => void = () => undefined; let holds = 0; let over = false;
  let rejectIdle: (e: Error) => void = () => undefined;
  const idle = new Promise<never>((_, reject) => { rejectIdle = reject; });
  idle.catch(() => undefined);
  const arm = (): void => {
    cancel(); if (over || holds > 0 || watched.signal.aborted) return;
    cancel = scheduler.set(() => {
      if (over || watched.signal.aborted) return;
      over = true;
      denyPendingFor(input.sessionId);
      appendCodingMessage({ sessionId: input.sessionId, personId: input.personId, role: "agent", parts: [{ type: "text", text: idleLine(period) }] });
      appendLogLine(`coding turn_idle turn=${input.turnId} session=${input.sessionId} person=${input.personId} reason=${IDLE_REASON}`);
      rejectIdle(Object.assign(new Error(IDLE_REASON), { reason: IDLE_REASON })); // first, so the failure wins the race against an agent that returns on abort
      watched.abort(); // ends the exec: the sandbox client cancels the Stack request
    }, period);
  };
  const host: WatchedHost = {
    ...input.host,
    beat() { arm(); },
    emit(event) { arm(); input.host.emit(event); },
    async permit(request) { holds++; cancel(); try { return await input.host.permit(request); } finally { holds--; arm(); } },
  };
  arm();
  const running = input.run(watched.signal, host); running.catch(() => undefined);
  try { return await Promise.race([running, idle]); }
  finally { over = true; cancel(); input.signal.removeEventListener("abort", forward); }
}
