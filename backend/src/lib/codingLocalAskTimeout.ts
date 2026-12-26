// The local coder's gate: silence is a no. A card that asks the person for a command or a file change and gets no answer closes as denied after the same
// period a paired computer's card does, says so in plain words and leaves a line on the person's trail. An unattended run keeps asking, as it always has.
import { recordCodingEvent } from "@/lib/codingEvents";
import type { CodingPart } from "@/lib/codingTranscript";

export const LOCAL_ASK_TIMEOUT_MS = 10 * 60_000;
let override: number | null = null;
/** Tests only: a short period in place of ten minutes, so no test waits in real time. */
export const __setLocalAskTimeoutForTests = (ms: number | null): void => { override = ms; };

/** The tests-only period, when one is set (the real period is then the household's `coding.ask_expire_minutes`, read by the caller). */
export const askTimeoutOverride = (): number | null => override;

export const ASK_TIMED_OUT_NOTICE = "No answer came in time, so this was declined and nothing ran. Ask again when you want it to run.";

/** The period for one ask: a paired computer's own, none for an unattended run, else the hub's. */
export function askTimeoutMs(input: { computerMs: number | null; unattended: boolean }): number | null {
  if (input.computerMs !== null) return input.computerMs;
  if (input.unattended) return null;
  return override ?? LOCAL_ASK_TIMEOUT_MS;
}

/** Starts the clock for one held ask; `expire` runs when nobody answered. Null when the ask never times out. */
export function startAskTimer(input: { computerMs: number | null; unattended: boolean }, expire: () => void): ReturnType<typeof setTimeout> | null {
  const ms = askTimeoutMs(input);
  return ms === null ? null : setTimeout(expire, ms);
}

/** Called just before the held ask settles as denied: the card gets a plain line under it and the trail an `approval` line saying it timed out. */
export function noteAskTimedOut(held: { sessionId: string; personId: string; effect: string; parts: CodingPart[] }): void {
  held.parts.push({ type: "notice", text: ASK_TIMED_OUT_NOTICE });
  recordCodingEvent({ sessionId: held.sessionId, personId: held.personId, kind: "approval", detail: { what: held.effect, answer: "timed_out", scope: "once" } });
}
