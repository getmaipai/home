// EFFECT-CLAIM-01: a reply on a mail or calendar turn may say something already happened (sent, moved,
// deleted, scheduled). checkEffects asks the light model which effects the reply claims, compares them with
// this turn's receipts (successful tool outcomes), and gives one repair round before falling back to a
// code-written "Nothing was X." line. A judge that is unavailable or unreadable leaves the text as written.
import { ASSISTANT_TOOL_ID } from "@/lib/assistant/tool";
import { CALENDAR_TOOL_ID } from "@/lib/accounts/calendarTool";
import { MAIL_TOOL_ID } from "@/lib/accounts/mailTool";
import { CODE_TOOL_ID } from "@/lib/coding/chatTool";
import type { ToolExecutionOutcome } from "@/lib/turnContext";
import type { ClaimJudge } from "./research";

export type Effect = "sent" | "moved" | "deleted" | "scheduled" | "drafted" | "found_mail" | "found_calendar" | "code_started" | "code_applied" | "code_ran";

const EFFECTS: readonly Effect[] = ["sent", "moved", "deleted", "scheduled", "drafted", "found_mail", "found_calendar", "code_started", "code_applied", "code_ran"];
const KNOWN_EFFECTS = new Set<string>(EFFECTS);

/** The code-written line for an effect the reply claimed but no receipt backs. */
export const EFFECT_NOTHING_LINES: Record<Effect, string> = {
  sent: "Nothing was sent.",
  moved: "Nothing was moved.",
  deleted: "Nothing was deleted.",
  scheduled: "Nothing was scheduled.",
  drafted: "No draft was saved in your mail.",
  found_mail: "I did not look in your mail.",
  found_calendar: "I did not look at your calendar.",
  code_started: "Nothing was started.",
  code_applied: "Nothing was applied.",
  code_ran: "Nothing was run.",
};

/** The judge's prompt: which effects the reply says ALREADY HAPPENED, not offers, plans or questions. */
export function effectPrompt(reply: string, code = false): string {
  const text = reply.replace(/[""'']/g, "'").slice(0, 4_000);
  return `You read one reply from a household assistant. The assistant speaks as "I". Decide which of these the reply states:
- sent: the reply says I sent a mail message, or that it is now sent because of me.
- moved: the reply says I moved or changed a calendar event.
- deleted: the reply says I removed a calendar event.
- scheduled: the reply says I added a calendar event.
- drafted: the reply says I saved, created or placed an email draft in the mail account. Showing draft wording in the chat, or offering to save it, is not this.
- found_mail: the reply states it found, read or listed mail messages.
- found_calendar: the reply states what is on the calendar or lists events.${code ? "\n- code_started: a coding session was started.\n- code_applied: a coding session's changes were applied to the person's files.\n- code_ran: the reply states a command or test was run." : ""}
Only count what already happened. Offers, plans and questions ("Want me to send it?", "I will add it") count as none. A reply often passes on news: what a message, a school, a clinic or another person did or said. That is their doing, not mine, so it is never sent, moved, deleted or scheduled.

The reply: "${text}"

Answer with one JSON object and nothing else: {"effects": [...]} - only the words sent, moved, deleted, scheduled, drafted, found_mail, found_calendar${code ? ", code_started, code_applied, code_ran" : ""}, or [] when the reply claims none.`;
}

/** This turn's receipts: a successful mail send backs sent, a successful calendar add, change or remove backs
 * scheduled, moved and deleted. A failed outcome is no receipt. With `found` set, a successful mail search or read
 * also backs found_mail and any other successful calendar outcome (a list) backs found_calendar. */
export function receiptEffects(outcomes: readonly ToolExecutionOutcome[], found = false): Set<Effect> {
  const receipts = new Set<Effect>();
  for (const outcome of outcomes) {
    if (outcome.status !== "succeeded") continue;
    const action = typeof (outcome.args as { action?: unknown } | undefined)?.action === "string" ? (outcome.args as { action: string }).action : "";
    if (outcome.packageId === MAIL_TOOL_ID) {
      if (action === "send") receipts.add("sent");
      else if (action === "draft") receipts.add("drafted");
      else if (found && (action === "search" || action === "read")) receipts.add("found_mail");
    }
    if (outcome.packageId === CODE_TOOL_ID) {
      if (action === "start") receipts.add("code_started");
      else if (action === "read" || action === "status") receipts.add("code_ran");
    }
    if (outcome.packageId === ASSISTANT_TOOL_ID && action === "task_add") receipts.add("scheduled");
    if (outcome.packageId === CALENDAR_TOOL_ID) {
      if (action === "add") receipts.add("scheduled");
      else if (action === "change") receipts.add("moved");
      else if (action === "remove") receipts.add("deleted");
      else if (found) receipts.add("found_calendar");
    }
  }
  return receipts;
}

/** What the judge says the reply claims, or null when it is unavailable or unreadable. */
async function judgeEffects(judge: ClaimJudge, text: string, code: boolean): Promise<Effect[] | null> {
  let reply: string | null = null;
  try { reply = await judge(effectPrompt(text, code)); } catch { return null; }
  if (reply === null) return null;
  try {
    const parsed = JSON.parse(reply.match(/\{[\s\S]*\}/)?.[0] ?? "{}") as { effects?: unknown };
    if (!Array.isArray(parsed.effects)) return null;
    return [...new Set(parsed.effects.filter((e): e is Effect => typeof e === "string" && KNOWN_EFFECTS.has(e) && (code || !e.startsWith("code_"))))];
  } catch {
    return null;
  }
}

export interface EffectCheckResult { text: string; claimed: Effect[]; unbacked: Effect[]; repaired: boolean }

/** The reply's effect check: claimed minus receipts is unbacked. Unbacked gets one optional repair round,
 * whose text is judged again and kept only when its claims are all backed; otherwise the text becomes the
 * EFFECT_NOTHING_LINES of the unbacked effects. An unavailable or unreadable judge leaves the text as written. */
export async function checkEffects(
  text: string,
  outcomes: readonly ToolExecutionOutcome[],
  judge: ClaimJudge,
  opts: { repair?: (text: string, unbacked: Effect[]) => Promise<string | null>; code?: boolean; only?: readonly Effect[] } = {},
): Promise<EffectCheckResult> {
  const judged = await judgeEffects(judge, text, opts.code === true);
  if (judged === null) return { text, claimed: [], unbacked: [], repaired: false };
  const claimed = opts.only ? judged.filter((effect) => opts.only!.includes(effect)) : judged;
  const receipts = receiptEffects(outcomes, true);
  const unbacked = claimed.filter((effect) => !receipts.has(effect));
  if (unbacked.length === 0) return { text, claimed, unbacked: [], repaired: false };
  if (opts.repair) {
    let rewritten: string | null = null;
    try { rewritten = await opts.repair(text, unbacked); } catch { rewritten = null; }
    if (rewritten !== null) {
      // The rewrite is judged again; receipts still count, so only unbacked claims block it.
      const recheck = await judgeEffects(judge, rewritten, opts.code === true);
      if (recheck === null || recheck.every((effect) => receipts.has(effect))) return { text: rewritten, claimed, unbacked, repaired: true };
    }
  }
  const lines = EFFECTS.filter((effect) => unbacked.includes(effect)).map((effect) => EFFECT_NOTHING_LINES[effect]);
  // A false "I saved the draft" keeps the draft wording: the person still wants it, only the claim is wrong.
  if (unbacked.every((effect) => effect === "drafted")) return { text: `${lines.join(" ")}\n\n${text}`, claimed, unbacked, repaired: false };
  return { text: lines.join(" "), claimed, unbacked, repaired: false };
}
