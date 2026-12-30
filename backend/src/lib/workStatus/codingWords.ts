// PREP-31: what a coding session's stored state means, in one place. The progress read, the chat's `code` tool and the handoff copy all word it from here.
import type { WorkStatus } from "@maipai/spec/gen/ts/work-status.js";

const STANDS: Record<string, string> = {
  queued: "The agent has not started yet; the session is queued.",
  starting: "The agent is getting ready to start.",
  working: "The agent is working on it right now.",
  idle: "The agent finished its last turn and is waiting for your next message.",
  paused: "The session is paused. Resume it to carry on.",
  done: "The session is finished.",
  failed: "The last turn stopped with an error. Send a message to try again.",
  blocked: "The session stopped after repeated failing test cycles and needs a person to look.",
  archived: "The session is archived.",
};
export const codingSentence = (state: string): string => STANDS[state] ?? "The session has no state to report.";

/** The word a stored state reads as. `stopped` says the newest turn ended on a Stop, a restart or the watchdog; `empty` that nothing was ever asked. */
export function codingWord(state: string, at: { stopped: boolean; empty: boolean }): WorkStatus["state"] {
  if (state === "queued" || state === "starting") return "waiting";
  if (state === "working" || state === "needs_you" || state === "paused") return state;
  if (state === "failed" || state === "blocked") return "problem";
  if (state === "done") return "finished";
  return at.stopped ? "stopped" : at.empty ? "quiet" : "finished";
}

/** What a session that waits for the person waits for, as the chat tool words it. */
export const codingNeedsWord = (asked: { question: boolean; approval: boolean }): string => (asked.question ? "; needs you: a question" : asked.approval ? "; needs you: an approval" : "; needs you");
