import { makingStateOf } from "./plainLine";

/** The shape of a failed Stack reply that this file reads (a `StackFailureResult`, kept loose so a test can hand in a plain object). */
export interface StackFailureLike {
  failureKind?: string;
  facts?: { http_status?: number; stack_error?: string; raw_body?: string; refusal_kind?: string; state?: string };
  error?: string;
}

const PAUSE_WORDS = /paused for a moment|making room|makes room|retry[-_ ]after/i;

/**
 * True when the Stack says it is only pausing for a moment: its memory governor making room (503 or 429 with the known pause words, or a
 * memory or restart code the Stack states), or the connection refused while it restarts. A refusal of the picture is never this. Read from
 * the Stack's own words and codes, the same codes `makingStateOf` uses for the making lines.
 */
export function isStackPause(failure: StackFailureLike | null | undefined): boolean {
  if (!failure) return false;
  if (failure.failureKind === "unreachable") return true;
  const facts = failure.facts;
  const status = facts?.http_status;
  if (status !== undefined && status !== 503 && status !== 429) return false;
  const text = `${facts?.stack_error ?? ""} ${facts?.raw_body ?? ""} ${failure.error ?? ""}`;
  if (PAUSE_WORDS.test(text)) return true;
  const codes = [facts?.refusal_kind, ...[...text.matchAll(/"(?:code|reason)"\s*:\s*"([a-z_]+)"/g)].map((m) => m[1])];
  return codes.some((code) => { const state = makingStateOf(code); return state === "memory" || state === "restarting"; });
}

/** Thrown by the picture reader's transport when the Stack is only pausing; the checks turn it into a `paused` result. */
export class VisionPausedError extends Error {
  constructor(message = "The Stack is making room.") { super(message); this.name = "VisionPausedError"; }
}
