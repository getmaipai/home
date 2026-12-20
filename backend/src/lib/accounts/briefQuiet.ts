// BRIEF-QUIET-01 (for BRIEF-READONLY-01): the brief speaks only when there is something to say. The turn answers
// with schema JSON (bare or inside a ```json fence, nothing else); `nothing_new` sends no notification at all; the
// "needs you" lines are built from fixed words keyed by tool and action, never from model text, so an untrusted
// answer cannot put words in the household's mouth. An unattended run has no schedule tool and may never park an ask.
import { z } from "zod";

/** The tools an unattended brief may name: mail and calendar, nothing else. No schedule, reminder, alarm, memory or job tool. */
export const BRIEF_TOOLS = ["mail", "calendar"] as const;

/** One audit row handed to needsYouLines: what a tool did in this run and what policy decided about it. */
export type BriefAuditRow = { tool: string; action: string; decision: string; count: number };

/** The shape of a brief turn's answer: a note or a silence, plus at most ten short items. Strict: extra keys fail. */
const briefOutputSchema = z.object({
  nothing_new: z.boolean(),
  summary: z.string().max(600),
  items: z.array(z.object({ text: z.string().max(200), needs_reply: z.boolean().optional() }).strict()).max(10),
}).strict();

export type BriefOutput = z.infer<typeof briefOutputSchema>;

/** Parse a turn's text as the brief schema: bare JSON or JSON inside a ```json fence, nothing else. */
export function parseBriefOutput(text: string): { ok: true; value: BriefOutput } | { ok: false } {
  const trimmed = text.trim();
  // Strip a ```json fence if present; anything that is not fenced stays as it is.
  const fenced = /^```json\s*\n?([\s\S]*?)\n?\s*```$/.exec(trimmed);
  const body = fenced !== null ? fenced[1]!.trim() : trimmed;
  let data: unknown;
  try {
    data = JSON.parse(body);
  } catch {
    return { ok: false };
  }
  const parsed = briefOutputSchema.safeParse(data);
  return parsed.success ? { ok: true, value: parsed.data } : { ok: false };
}

/** One line per "ask" row, in fixed words keyed by tool and action; model text never leaks into these lines. */
export function needsYouLines(rows: readonly BriefAuditRow[]): string[] {
  const lines: string[] = [];
  for (const row of rows) {
    if (row.decision !== "ask") continue;
    // Fixed wording per case; the count is the only variable. Plural on the counted noun, never on model text.
    const n = row.count;
    const plural = n === 1 ? "" : "s";
    const isAre = n === 1 ? "is" : "are";
    if (row.tool === "mail" && row.action === "send") {
      lines.push(`${n} mail message${plural} ${isAre} waiting for your yes`);
    } else if (row.tool === "calendar" && (row.action === "add" || row.action === "change" || row.action === "remove")) {
      lines.push(`${n} calendar change${n === 1 ? "" : "s"} ${isAre} waiting for your yes`);
    } else {
      lines.push(`Something (${n}) is waiting for your yes`);
    }
  }
  return lines;
}

/** Links, mail addresses and phone numbers taken out of the note: a mail that steers the model could plant them, and the note may reach a phone. */
export function scrubNote(text: string): string {
  return text
    .replace(/\b(?:https?:\/\/|www\.)\S+/gi, "[link]")
    .replace(/[^\s@<>]+@[^\s@<>]+\.[^\s@<>.,;:]+/g, "[address]")
    .replace(/\b[a-z0-9-]+(?:\.[a-z0-9-]+)*\.(?:com|net|org|io|co|info|biz|ru|cn|xyz|top)(?:\/\S*)?(?![\w.])/gi, "[link]")
    .replace(/\+?\(?\d[\d\s().-]{7,}\d/g, (match) => (match.replace(/\D/g, "").length >= 9 ? "[number]" : match));
}

/** The note's items flagged as needing an answer, scrubbed like the note itself, at most three. */
export function replyOffers(output: BriefOutput): string[] {
  return output.items.filter((item) => item.needs_reply === true).slice(0, 3).map((item) => scrubNote(item.text));
}

/** Say the note once, or stay silent. Text = summary, then each item, then the needs-you lines, joined by newlines. */
export async function deliverBrief(
  output: BriefOutput,
  auditRows: readonly BriefAuditRow[],
  personId: string,
  notify: (typeId: string, vars: Record<string, string>, personId: string) => Promise<void>,
  openLoops: readonly { text: string; due_at: string | null }[] = [],
  waitingErrands: readonly { text: string }[] = [],
  calendarClashes: readonly { text: string }[] = [],
): Promise<{ sent: boolean }> {
  if (output.nothing_new && openLoops.length === 0 && waitingErrands.length === 0 && calendarClashes.length === 0) return { sent: false };
  const loopItems = openLoops.slice(0, 3).map((loop) => `${loop.text}${loop.due_at ? ` (due ${loop.due_at.slice(0, 10)})` : ""}. You can set a reminder.`);
  const parts = [...(output.nothing_new ? [] : [output.summary, ...output.items.map((item) => item.text)]), ...needsYouLines(auditRows), ...loopItems, ...waitingErrands.slice(0, 3).map((item) => scrubNote(item.text)), ...calendarClashes.slice(0, 3).map((item) => scrubNote(item.text))];
  // DRAFT-OFFER-01: the items the note says need an answer ride along as data, so the screen can offer "Draft a reply" on the person's tap.
  // The offer only names the item; the draft itself is an attended turn behind the approval card, never part of this unattended run.
  const replyItems = output.nothing_new ? [] : replyOffers(output);
  // OPENLOOP-01: a due commitment is its own offer (set a reminder), never a mail reply.
  const reminderItems = openLoops.slice(0, 3).map((loop) => scrubNote(loop.text));
  await notify("brief.ready", { text: scrubNote(parts.join("\n")), ...(replyItems.length > 0 ? { reply_items: JSON.stringify(replyItems) } : {}), ...(reminderItems.length > 0 ? { reminder_items: JSON.stringify(reminderItems) } : {}) }, personId);
  return { sent: true };
}
