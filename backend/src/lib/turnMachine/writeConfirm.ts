// A false "done" must not get through: after a write, the person reads the sentence the tool wrote in code from its
// receipt (read back where the service allows it), never the model's own account of what it did.
import { ASSISTANT_TOOL_ID } from "@/lib/assistant/tool";
import { CALENDAR_TOOL_ID } from "@/lib/accounts/calendarTool";
import { CODE_TOOL_ID } from "@/lib/coding/chatTool";
import type { ToolExecutionOutcome } from "@/lib/turnContext";
import { receiptEffects } from "./effectClaim";
import type { ClaimJudge } from "./research";
import { REPEATED_WRITE_NOTE } from "./repeatedWrite";

/** Writes with no effect family of their own in receiptEffects(). */
const OTHER_WRITES: Record<string, ReadonlySet<string>> = {
  [ASSISTANT_TOOL_ID]: new Set(["translate_mode", "errand_start", "errand_answer", "errand_stop", "task_add", "task_update", "task_pause", "task_stop", "schedule_update",
    "watch_add", "watch_confirm", "watch_stop", "watch_words", "watch_create", "tracker_create", "tracker_add_row", "tracker_tick", "note_add", "goal_add",
    "routine_create", "personal_watch_confirm", "personal_watch_stop", "media_move", "rule_set", "rule_remove"]),
  [CALENDAR_TOOL_ID]: new Set(["rsvp", "undo"]),
  [CODE_TOOL_ID]: new Set(["send", "stop", "record"]),
};

function isWrite(outcome: ToolExecutionOutcome): boolean {
  if (outcome.status !== "succeeded") return false;
  const action = typeof outcome.args?.action === "string" ? outcome.args.action : "";
  if (OTHER_WRITES[outcome.packageId]?.has(action)) return true;
  // code_ran is a read of what a session already did, not a write.
  return [...receiptEffects([outcome])].some((effect) => effect !== "code_ran");
}

/** The receipt's own sentence for a write the person confirmed with a card and that succeeded, else null. */
export function confirmedReceipt(outcome: ToolExecutionOutcome): string | null {
  return outcome.callId.startsWith("resumed:") && isWrite(outcome) ? outcome.result?.reply?.text?.trim() || null : null;
}

/** A turn that ran no tool but answered with an earlier write's own receipt, word for word, did nothing: the model copied it from
 * the conversation. The same text is kept, behind a line that says so. An exact match only, never a reading of the words. */
export function markRepeatedReceipt(text: string, outcomes: readonly ToolExecutionOutcome[], earlier: readonly ToolExecutionOutcome[]): string {
  const said = text.trim();
  if (outcomes.length > 0 || !said || !earlier.some((outcome) => isWrite(outcome) && outcome.result?.reply?.text?.trim() === said)) return text;
  return `I didn't do anything new just now. Earlier I told you: ${said}`;
}

/** Whether the model's text says anything beyond confirming the action; judged by meaning. Unknown counts as no. */
async function saysMore(text: string, receipts: string, judge: ClaimJudge): Promise<boolean> {
  try {
    const raw = await judge(`An action was carried out and the person is already told this: "${receipts.replace(/"/g, "'").slice(0, 1_000)}"
The assistant also wrote: "${text.replace(/"/g, "'").slice(0, 4_000)}"
Does what the assistant wrote answer or ask something besides saying the action was done? Answer with one JSON object and nothing else: {"more": true} or {"more": false}.`);
    return (JSON.parse(raw?.match(/\{[\s\S]*\}/)?.[0] ?? "{}") as { more?: unknown }).more === true;
  } catch {
    return false;
  }
}

/** The reply for a turn that wrote something: the receipts' own sentences. The model's text follows only when the
 * turn also did something else (a read, a failed call) or says something beyond the confirmation. A turn with no
 * successful write keeps its text. */
export async function confirmWrites(text: string, outcomes: readonly ToolExecutionOutcome[], judge: ClaimJudge): Promise<string> {
  const writes = outcomes.filter(isWrite);
  const receipts = [...new Set(writes.map((outcome) => outcome.result?.reply?.text?.trim() ?? "").filter((line) => line && line !== REPEATED_WRITE_NOTE))].join("\n");
  if (!receipts) return text;
  const rest = text.trim();
  if (!rest || rest === receipts) return receipts;
  // A turn that is only the person's yes to a card asked nothing else, so whatever follows the receipt is unasked for.
  if (writes.length === outcomes.length && writes.every((outcome) => outcome.callId.startsWith("resumed:"))) return receipts;
  const keep = writes.length < outcomes.length || await saysMore(rest, receipts, judge);
  return keep ? `${receipts}\n\n${rest}` : receipts;
}
