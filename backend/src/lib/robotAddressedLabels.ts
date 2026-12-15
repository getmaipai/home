// Talk timing, step 4: label each addressed decision from the next few seconds, for free. Pure code, no storage.
// A reply the person pushed back on (a dismissal, "not you", talking over it) is a false reply. A silence the person
// repeated through (the same words again, the robot's name, "I was talking to you") is a miss. Anything else is nothing.
// Dismissals reuse step 1's isDismissal; this file adds no second dismissal list.
import { isDismissal, nameUse } from "@/lib/robotAddressed";

export type DecisionLabel = "false_reply" | "miss";
/** How long after a decision the next line still counts as a reaction to it. */
export const LABEL_WINDOW_MS = 8_000;

const NOT_YOU = /\b(?:not you|not talking to you|wasn't talking to you|wasnt talking to you|not for you)\b/u; // rule: closed vocabulary, talk-timing step 4
const TALKING_TO_YOU = /\b(?:i was talking to you|i'm talking to you|im talking to you|i said|did you hear me)\b/u; // rule: closed vocabulary, talk-timing step 4

export interface PendingDecision {
  verdict: "answer" | "notice" | "offer" | "ignore";
  atMs: number;
  /** Held in memory only, until the next line arrives. Never stored. */
  text: string;
}
export interface NextLine { text: string; atMs: number; names: string[]; /** True when the line began while the robot was still replying. */ overRobot?: boolean }

const words = (text: string): Set<string> => new Set(text.toLowerCase().replace(/[^a-z0-9'\s]/gu, " ").split(/\s+/).filter((w) => w.length > 0));

/** Share of the words of the shorter line found in the other, 0 to 1. */
export function overlap(a: string, b: string): number {
  const wa = words(a);
  const wb = words(b);
  const small = Math.min(wa.size, wb.size);
  if (small === 0) return 0;
  let shared = 0;
  for (const w of wa) if (wb.has(w)) shared += 1;
  return shared / small;
}

export function labelFromNextLine(previous: PendingDecision, next: NextLine): DecisionLabel | null {
  if (next.atMs - previous.atMs > LABEL_WINDOW_MS || next.atMs < previous.atMs) return null;
  const clean = next.text.toLowerCase().replace(/[‘’]/gu, "'");
  if (previous.verdict === "answer") {
    if (next.overRobot === true) return "false_reply";
    if (isDismissal(next.text, next.names)) return "false_reply";
    if (NOT_YOU.test(clean)) return "false_reply";
    return null;
  }
  if (NOT_YOU.test(clean)) return null;
  if (TALKING_TO_YOU.test(clean)) return "miss";
  if (nameUse(next.text, next.names) === "address") return "miss";
  if (words(previous.text).size >= 3 && overlap(previous.text, next.text) >= 0.7) return "miss";
  return null;
}
