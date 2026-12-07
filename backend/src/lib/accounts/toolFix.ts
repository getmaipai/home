// TOOL-FIX-01: one fixed next-step line per failure kind, appended to every account-tool failure sentence so the
// model knows what to do next. Plus a per-run no-retry memo: after a not_connected failure the same run never
// opens that tool's account again; a different conversation may try again.
import { sharedKeyFor } from "./runMemory";

export type FixKind = "not_connected" | "timed_out" | "failed" | "bad_address" | "unknown_outcome" | "conflict" | "has_guests" | "read_only" | "unavailable";

/** One fixed sentence per failure kind, written for the model; all distinct, plain English. */
export const FIX_LINES: Record<FixKind, string> = {
  not_connected: "Tell the person this account is not connected, point them to Settings to reconnect it, and do not try again.",
  timed_out: "Say it took too long; you may try once more, then tell the person.",
  failed: "Say you could not reach it; do not retry more than once.",
  bad_address: "Ask the person for the correct address; do not guess one.",
  unknown_outcome: "Say you could not tell whether it went through, tell the person to check the account, and do not send it again.",
  conflict: "List the calendar again before changing anything.",
  has_guests: "Say you cannot change an event that has guests; the person must do it.",
  read_only: "Say that calendar is read only and offer another calendar.",
  unavailable: "Say it is not available right now and do not try again this conversation.",
};

/** The fixed next-step line for one failure kind. */
export function fixLine(kind: FixKind): string {
  return FIX_LINES[kind];
}

/** A failure sentence with its next-step line appended: the sentence first, the fix line second. */
export function withFix(sentence: string, kind: FixKind): string {
  return `${sentence} ${fixLine(kind)}`;
}

/** Per-run no-retry memo: which tools this run already found not connected. Keyed by the conversation key, like
 * the short-id maps, so a blocked mail account stays blocked across turns of the same conversation. */
const blockedByRun = new WeakMap<object, Map<string, true>>();

/** Remember that this run's account for `tool` is not connected; later calls in the same run skip it entirely. */
export function markBlocked(run: object, tool: string): void {
  const key = sharedKeyFor(run);
  let tools = blockedByRun.get(key);
  if (tools === undefined) { tools = new Map<string, true>(); blockedByRun.set(key, tools); }
  tools.set(tool, true);
}

/** Whether this run already hit not_connected for `tool`. */
export function isBlocked(run: object, tool: string): boolean {
  return blockedByRun.get(sharedKeyFor(run))?.get(tool) === true;
}
