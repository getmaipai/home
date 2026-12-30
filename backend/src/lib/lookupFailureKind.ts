// Kept apart from the turn machine so the stored-turn readers can use it without loading the turn (docs/dev/ratchets.md).
import type { FailureKind } from "@/lib/turnContext";
import type { ToolExecutionOutcome } from "@/lib/turnMachine/contract";

/** The failure kind of a missed lookup, read from the outcome's status and
 * fixed code only, never from its error text. */
export function lookupFailureKind(outcome: ToolExecutionOutcome): FailureKind {
  if (outcome.status === "succeeded") return "found_nothing";
  if (outcome.failureKind) return outcome.failureKind;
  if (outcome.errorCode === "search_unavailable") return "unavailable";
  if (outcome.errorCode === "deadline_exceeded") return "timed_out";
  return "errored";
}
