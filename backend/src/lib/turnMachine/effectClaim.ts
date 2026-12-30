// EFFECT-CLAIM-01: a reply on a mail or calendar turn may say something already happened (sent, moved,
// deleted, scheduled). checkEffects asks the light model which effects the reply claims, compares them with
// this turn's receipts (successful tool outcomes), and gives one repair round before falling back to a
// code-written "Nothing was X." line. A judge that is unavailable or unreadable leaves the text as written.
import { ASSISTANT_TOOL_ID } from "@/lib/assistant/tool";
import { CALENDAR_TOOL_ID } from "@/lib/accounts/calendarTool";
import { MAIL_TOOL_ID } from "@/lib/accounts/mailTool";
import { MAIL_LISTS_TOOL_ID } from "@/lib/accounts/mailListsTool";
import { CODE_TOOL_ID } from "@/lib/coding/chatTool";
import type { ToolExecutionOutcome } from "@/lib/turnContext";
import type { ClaimJudge } from "./research";
import { ACTION_FAMILIES } from "@/lib/guards";
import { EFFECT_NOTHING_LINES } from "./effectNothingLines";
export { EFFECT_NOTHING_LINES } from "./effectNothingLines";

export type Effect = "sent" | "moved" | "deleted" | "scheduled" | "drafted" | "found_mail" | "found_calendar" | "code_started" | "code_applied" | "code_ran" | "list_changed" | "reminder_set" | "alarm_set" | "device_changed" | "memory_saved" | "memory_forgotten";
export type WriteEffect = Extract<Effect, "list_changed" | "reminder_set" | "alarm_set" | "device_changed" | "memory_saved" | "memory_forgotten">;
const WRITE_EFFECTS = new Set<WriteEffect>(["list_changed", "reminder_set", "alarm_set", "device_changed", "memory_saved", "memory_forgotten"]);
const isWriteEffect = (effect: unknown): effect is WriteEffect => typeof effect === "string" && WRITE_EFFECTS.has(effect as WriteEffect);

export const EFFECTS: readonly Effect[] = ["sent", "moved", "deleted", "scheduled", "drafted", "found_mail", "found_calendar", "code_started", "code_applied", "code_ran", "list_changed", "reminder_set", "alarm_set", "device_changed", "memory_saved", "memory_forgotten"];
const KNOWN_EFFECTS = new Set<string>(EFFECTS);

/** The code-written line for an effect the reply claimed but no receipt backs. */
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

Answer with one JSON object and nothing else: {"effects": [...]} - use only effect names listed above, or [] when the reply claims none.`;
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
    if (outcome.packageId === MAIL_LISTS_TOOL_ID && found && action === "senders") receipts.add("found_mail");
    // A saved rule reads back the mail it matches, so a reply naming that mail is backed.
    if (outcome.packageId === MAIL_LISTS_TOOL_ID && found && action === "rule_add"
      && Number((outcome.result?.data as { count?: unknown } | undefined)?.count ?? 0) > 0) receipts.add("found_mail");
    // "I saved the rule" reads as a memory claim to the judge; the saved rule or VIP sender backs it.
    if (outcome.packageId === MAIL_LISTS_TOOL_ID && (action === "rule_add" || action === "vip_add")) receipts.add("memory_saved");
    if (outcome.packageId === MAIL_LISTS_TOOL_ID && action === "unsubscribe"
      && Number((outcome.result?.data as { count?: unknown } | undefined)?.count ?? 0) > 0) receipts.add("sent");
    if (outcome.packageId === CODE_TOOL_ID) {
      if (action === "start") receipts.add("code_started");
      else if (action === "read" || action === "status") receipts.add("code_ran");
    }
    if (outcome.packageId === ASSISTANT_TOOL_ID && action === "task_add") receipts.add("scheduled");
    if (outcome.packageId === CALENDAR_TOOL_ID) {
      if (action === "add") { receipts.add("scheduled"); receipts.add("reminder_set"); }
      else if (action === "change") receipts.add("moved");
      else if (action === "remove") receipts.add("deleted");
      else if (found) receipts.add("found_calendar");
    }
    if (outcome.packageId === "remind") {
      if (["add_items", "remove_items", "check_items", "uncheck_items", "edit_item", "move_items", "create_list", "rename_list", "delete_list", "copy_list", "reorder", "clear_done"].includes(action)) receipts.add("list_changed");
      if (["create_reminder", "edit_reminder", "snooze_reminder", "complete_reminder", "cancel_reminder"].includes(action) || (!action && !!outcome.args && typeof outcome.args === "object" && "expression" in outcome.args)) receipts.add("reminder_set");
      if (action === "undo") { receipts.add("list_changed"); receipts.add("reminder_set"); }
    }
    if (outcome.packageId === "timer") {
      if (["set_alarm", "edit_alarm", "enable_alarm", "disable_alarm", "skip_next_alarm", "cancel_alarm", "delete_alarm"].includes(action) || (!action && outcome.args && typeof outcome.args === "object" && "expression" in outcome.args)) { receipts.add("alarm_set"); receipts.add("reminder_set"); }
      if (action === "undo") receipts.add("alarm_set");
    }
    if (outcome.packageId === "house" && ["turn_on", "turn_off", "set_brightness", "set_color", "set_speed", "open", "close", "lock", "unlock", "activate", "set_temperature"].includes(action)) receipts.add("device_changed");
    if (["lights-on", "lights-off", "lock-doors"].includes(outcome.packageId)) receipts.add("device_changed");
    if (outcome.packageId === "remember" && outcome.args && typeof outcome.args === "object" && "fact" in outcome.args) receipts.add("memory_saved");
    if (outcome.packageId === "forget" || outcome.packageId === "remember" && outcome.args === null) receipts.add("memory_forgotten");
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
  const unbacked: Effect[] = claimed.filter((effect) => !receipts.has(effect));
  if (unbacked.length === 0) return { text, claimed, unbacked: [], repaired: false };
  if (opts.repair) {
    let rewritten: string | null = null;
    try { rewritten = await opts.repair(text, unbacked); } catch { rewritten = null; }
    if (rewritten !== null) {
      const recheck = await judgeEffects(judge, rewritten, opts.code === true);
      if (recheck === null || recheck.every((effect) => receipts.has(effect))) return { text: rewritten, claimed, unbacked, repaired: true };
    }
  }
  const lines = EFFECTS.filter((effect) => unbacked.includes(effect)).map((effect) => EFFECT_NOTHING_LINES[effect]);
  if (unbacked.every((effect) => effect === "drafted")) return { text: `${lines.join(" ")}\n\n${text}`, claimed, unbacked, repaired: false };
  return { text: lines.join(" "), claimed, unbacked, repaired: false };
}

function writeClaimShaped(text: string): boolean {
  const s = text.trim();
  if (/^(?:done|okay,? noted|noted)[.!?…]*$/i.test(s)) return true;
  if (/\b(?:i(?:'ll|’ll) remember|i(?:'|’)?\s*(?:ve|have)?\s+(?:\w+\s+)?(?:added|set|saved|updated|turned|removed|forgot|changed|dimmed|locked)|(?:is|are)\s+on\s+(?:the|your)\s+[^.!?\n]+?\s+list|(?:is|are)\s+(?:dimmed|off|on)|your\s+(?:alarm|reminder)\s+(?:is|has been)\s+set|\d{1,2}(?::\d{2})?\s*am\s+alarm\s+is\s+set|\b(?:saved|added)\b)/i.test(s)) return true;
  if (/\bi\s*(?:'|’)?\s*(?:ve|have)?\s+(?:deleted|cleared|emptied|wiped|cancelled|canceled)\b/i.test(s)) return true;
  if (/\b(?:list|reminders?|alarms?)\s+(?:is|are)\s+(?:now\s+)?(?:empty|gone|cleared|deleted|cancelled|canceled)\b/i.test(s)) return true;
  if (/\b(?:list|reminders?|alarms?)\s+(?:has|have)\s+been\s+(?:cleared|deleted|emptied|cancelled|canceled)\b/i.test(s)) return true;
  if (/\b(?:is|are)\s+gone\b/i.test(s)) return true;
  if (/^(?:deleted|cleared|emptied|cancelled|canceled)\b/i.test(s)) return true;
  return /^(?:got it|yes)\b.*(?:again|too|also|done|set|added|saved|changed|off|on|remember|forgot)/i.test(s);
}

/** Judge effects are useful only when the reply itself names the effect's subject. */
function effectMentioned(text: string, effect: WriteEffect): boolean {
  switch (effect) {
    case "list_changed": return /\b(?:list|shopping|eggs?|bread|milk|groceries)\b/i.test(text);
    case "reminder_set": return /\breminders?\b/i.test(text);
    case "alarm_set": return /\balarms?\b/i.test(text);
    case "device_changed": return /\b(?:lights?|devices?|brightness|living room|kitchen|thermostat|temperature)\b/i.test(text);
    case "memory_saved": return /\b(?:remember|memory|saved that|keep that in mind|saved:)\b/i.test(text);
    case "memory_forgotten": return /\b(?:forget|forgot|memory)\b/i.test(text);
  }
}

export function isReadOrQuestion(utterance: string): boolean {
  return /\?\s*$/.test(utterance.trim()) || /^(?:what|which|who|when|where|why|how|is|are|am|do|does|did|can|could|should|would|will|has|have)\b/i.test(utterance.trim()) || /^(?:show|list|read|tell me)\b/i.test(utterance.trim());
}

export function actionClaimShaped(text: string): boolean {
  return /\b(?:i\s+(?:\w+\s+)?(?:added|set|saved|updated|turned|removed|forgot|changed|dimmed|locked|deleted|cleared|emptied|wiped|cancelled|canceled)|i(?:'|’)ve\s+(?:added|set|saved|turned|removed|forgotten|changed|dimmed|locked|deleted|cleared|emptied|wiped|cancelled|canceled)|(?:has|have) been\s+(?:added|set|saved|removed|deleted|cleared|turned|changed)|(?:added|set|removed|turned|deleted|cleared|saved)\s+for you|^(?:done|added|set|removed|turned|deleted|cleared|saved)\b)/i.test(text);
}

export function writeClaimPrompt(reply: string): string {
  return `You read a reply from a household assistant. Decide which of these six actions the assistant claims already happened: list_changed, reminder_set, alarm_set, device_changed, memory_saved, memory_forgotten. Count only completed actions, not offers, plans, refusals, research results or command output. Describing the current state (for example, that something is on a list, an alarm is set, or a light is off or dimmed) is a state report, not an action claim.\nThe reply: "${reply.replace(/["“”]/g, "'").slice(0, 4_000)}"\nAnswer with one JSON object and nothing else. Format: {"effects": []}.`;
}

function stateFamily(text: string): WriteEffect | null {
  if (/\b(?:list|shopping)\s+list\b|\bon your list\b/i.test(text)) return "list_changed";
  if (/\b(?:alarm|reminder)\b/i.test(text)) return /\balarm\b/i.test(text) ? "alarm_set" : "reminder_set";
  if (/\b(?:light|lights|living room|kitchen|brightness)\b/i.test(text)) return "device_changed";
  return null;
}

function successfulStateRead(outcome: ToolExecutionOutcome, family: WriteEffect): boolean {
  if (outcome.status !== "succeeded") return false;
  const action = typeof outcome.args?.action === "string" ? outcome.args.action : "";
  if (family === "list_changed") return outcome.packageId === "remind" && ["show_list", "find_list"].includes(action);
  if (family === "alarm_set") return outcome.packageId === "timer" && action === "list_alarms";
  if (family === "device_changed") return outcome.packageId === "house" && ["status", "list"].includes(action);
  return outcome.packageId === "remind" && ["show_reminders", "find_reminders", "list_reminders"].includes(action);
}

/** True when any string inside outcome.args names something the reply text mentions. Strings under the keys
 * "action", "list", "list_name" and "listName" are skipped. A string holding a clock time is matched by that
 * time; otherwise by the whole trimmed string plus each part split on commas, "&" and the word "and".
 * Needles shorter than three characters are ignored. */
function receiptMatchesText(outcome: ToolExecutionOutcome, text: string): boolean {
  const skipKeys = new Set(["action", "list", "list_name", "listName"]);
  const strings: string[] = [];
  const collect = (value: unknown, key?: string): void => {
    if (typeof value === "string") { if (key === undefined || !skipKeys.has(key)) strings.push(value); return; }
    if (Array.isArray(value)) { for (const item of value) collect(item); return; }
    if (value !== null && typeof value === "object") { for (const [k, v] of Object.entries(value)) collect(v, k); }
  };
  collect(outcome.args);
  const escape = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  for (const raw of strings) {
    const trimmed = raw.trim();
    const timeMatch = trimmed.match(/\b\d{1,2}:\d{2}\b/);
    const needles = timeMatch ? [timeMatch[0]] : [trimmed, ...trimmed.split(/\s*(?:,|&|\band\b)\s*/i)];
    for (const needle of needles) {
      if (needle.trim().length < 3) continue;
      if (new RegExp(`(?:^|\\W)${escape(needle.trim())}(?=\\W|$)`, "i").test(text)) return true;
    }
  }
  return false;
}

export async function checkWriteClaims(text: string, outcomes: readonly ToolExecutionOutcome[], judge: ClaimJudge, opts: { automaticMemory?: boolean; earlierOutcomes?: readonly ToolExecutionOutcome[]; personOutcomes?: readonly ToolExecutionOutcome[]; utterance?: string } = {}): Promise<EffectCheckResult> {
  if (!writeClaimShaped(text)) return { text, claimed: [], unbacked: [], repaired: false };
  if (opts.utterance && isReadOrQuestion(opts.utterance) && !actionClaimShaped(text)) return { text, claimed: [], unbacked: [], repaired: false };
  let raw: string | null;
  try { raw = await judge(writeClaimPrompt(text)); } catch { return { text, claimed: [], unbacked: [], repaired: false }; }
  if (raw === null) return { text, claimed: [], unbacked: [], repaired: false };
  let claimed: WriteEffect[];
  try {
    const value = JSON.parse(raw.match(/\{[\s\S]*\}/)?.[0] ?? "{}") as { effects?: unknown };
    if (!Array.isArray(value.effects)) return { text, claimed: [], unbacked: [], repaired: false };
    const parsed = [...new Set(value.effects.filter(isWriteEffect))];
    claimed = parsed.filter((effect) => effectMentioned(text, effect) || !parsed.some((other) => other !== effect && effectMentioned(text, other)));
  } catch { return { text, claimed: [], unbacked: [], repaired: false }; }
  const refersBack = /\b(?:already|earlier|before|yes|as i said)\b/i.test(text);
  const receipts = receiptEffects([...(refersBack ? opts.earlierOutcomes ?? [] : []), ...[...(opts.personOutcomes ?? []), ...(opts.earlierOutcomes ?? [])].filter((o) => receiptMatchesText(o, text)), ...outcomes]);
  const family = stateFamily(text);
  const stateReport = family !== null && /\b(?:is|are|was|were|has been|have been)\b|\bon your list\b/i.test(text) && !actionClaimShaped(text) && !(family === "reminder_set" && /\bset\b/i.test(text));
  if (stateReport && family && [...(opts.earlierOutcomes ?? []), ...outcomes].some((outcome) => successfulStateRead(outcome, family))) receipts.add(family);
  if (opts.automaticMemory && /\b(?:i(?:'|’)ll|i will)\s+(?:remember|keep that in mind)\b/i.test(text)) receipts.add("memory_saved");
  const unbacked: WriteEffect[] = claimed.filter((effect): effect is WriteEffect => !receipts.has(effect));
  return unbacked.length ? { text: unbacked.map((effect) => EFFECT_NOTHING_LINES[effect]).join(" "), claimed, unbacked, repaired: false } : { text, claimed, unbacked: [], repaired: false };
}
