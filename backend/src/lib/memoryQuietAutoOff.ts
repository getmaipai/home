// MEM-05: quiet saving switches itself off, per person, when the person keeps deleting what it learned.
// forgetByIds() (memory.ts) calls noteQuietForget() for a fact the quiet judge saved from a chat turn
// (never a typed-in or "remember this" fact). Rows hold ids and dates only, never memory text.
//
// Rule: in the last 14 days, 5 or more quiet-saved facts were deleted within 7 days of saving, and they are at
// least half of the quiet-saved facts of that window. Then memory.learn_from_chats turns off for that person
// (an 'auto_off' row records the date) and one notice goes out. Turning it back on adds a 'reset' row
// (and clears the counted rows), so the window starts again from that moment.
import { randomUUID } from "node:crypto";
import { and, eq, inArray, lt } from "drizzle-orm";
import { db, sqlite } from "@/db";
import { memoryJudgeForgets } from "@/db/schema";
import type { PersonRow } from "@/types";
import { getSettingValueForPerson, setValue } from "@/lib/settings";
import { trigger } from "@/lib/notifications";

export const QUIET_WINDOW_DAYS = 14;
export const QUIET_QUICK_DAYS = 7;
export const QUIET_MIN_DELETED = 5;
export const QUIET_OFF_MESSAGE = "Turned off because you kept deleting what I learned. Turn it back on any time.";
const DAY = 86_400_000;
const KEY = "memory.learn_from_chats";

/** The start of the counting window: 14 days back, or the last time the person turned saving back on. */
function windowStart(personId: string): string {
  const cutoff = new Date(Date.now() - QUIET_WINDOW_DAYS * DAY).toISOString();
  const reset = db.select({ at: memoryJudgeForgets.forgottenAt }).from(memoryJudgeForgets)
    .where(and(eq(memoryJudgeForgets.personId, personId), eq(memoryJudgeForgets.kind, "reset"))).all().map((r) => r.at).sort().pop();
  return reset && reset > cutoff ? reset : cutoff;
}

export interface QuietCounts { deleted: number; saved: number }

/** Counts for the current window. Dates only; no memory text is read. */
export function quietCounts(personId: string): QuietCounts {
  const start = windowStart(personId);
  const rows = db.select().from(memoryJudgeForgets).where(and(eq(memoryJudgeForgets.personId, personId), eq(memoryJudgeForgets.kind, "forget"))).all();
  let deleted = 0, saved = 0;
  for (const row of rows) {
    if (!row.savedAt) continue; // saved before MEM-05 recorded the date: unknown, not counted
    const quick = new Date(row.forgottenAt).getTime() - new Date(row.savedAt).getTime() <= QUIET_QUICK_DAYS * DAY;
    const inWindow = row.savedAt >= start || (row.forgottenAt >= start && quick);
    if (!inWindow) continue;
    saved++;
    if (quick && row.forgottenAt >= start) deleted++;
  }
  // Quiet-saved facts still kept: their source is a turn of this person's own conversation.
  const kept = sqlite.query(
    `SELECT count(*) AS n FROM memory_records m JOIN conversation_turns t ON t.id = m.source AND t.person_id = ?1
     WHERE m.person = ?1 AND m.record_kind = 'memory' AND m.deleted_at IS NULL AND m.created_at >= ?2`,
  ).get(personId, start) as { n: number };
  return { deleted, saved: saved + kept.n };
}

/** Record one deletion of a quiet-saved fact and switch quiet saving off when the rule is met. */
export function noteQuietForget(actor: PersonRow, fact: { id: string; savedAt: string }): void {
  const personId = actor.id;
  const now = new Date().toISOString();
  db.insert(memoryJudgeForgets).values({ id: fact.id, personId, forgottenAt: now, savedAt: fact.savedAt, kind: "forget" }).onConflictDoNothing().run();
  const cutoff = new Date(Date.now() - 2 * QUIET_WINDOW_DAYS * DAY).toISOString();
  db.delete(memoryJudgeForgets).where(and(eq(memoryJudgeForgets.personId, personId), eq(memoryJudgeForgets.kind, "forget"), lt(memoryJudgeForgets.forgottenAt, cutoff))).run();
  if (getSettingValueForPerson(personId, KEY) === false) return;
  const counts = quietCounts(personId);
  if (counts.deleted < QUIET_MIN_DELETED || counts.deleted * 2 < counts.saved) return;
  if (!setValue(actor, `person:${personId}`, KEY, false).ok) return;
  db.insert(memoryJudgeForgets).values({ id: randomUUID(), personId, forgottenAt: now, kind: "auto_off" }).run();
  void trigger("memory.quiet_off", {}, { personId });
}

/** The person turned quiet saving back on: the counting starts again from now. */
export function resetQuietWindow(personId: string): void {
  const rows = db.select({ id: memoryJudgeForgets.id }).from(memoryJudgeForgets).where(eq(memoryJudgeForgets.personId, personId)).all();
  if (rows.length > 0) db.delete(memoryJudgeForgets).where(and(eq(memoryJudgeForgets.personId, personId), inArray(memoryJudgeForgets.id, rows.map((r) => r.id)))).run();
  db.insert(memoryJudgeForgets).values({ id: randomUUID(), personId, forgottenAt: new Date().toISOString(), kind: "reset" }).run();
}

/** What Memory settings show: the date and the plain line while saving is off because of this rule. */
export function quietAutoOffState(personId: string): { autoOffAt: string | null; message: string | null } {
  if (getSettingValueForPerson(personId, KEY) !== false) return { autoOffAt: null, message: null };
  const rows = db.select().from(memoryJudgeForgets).where(and(eq(memoryJudgeForgets.personId, personId), inArray(memoryJudgeForgets.kind, ["auto_off", "reset"]))).all();
  const latest = rows.sort((a, b) => a.forgottenAt.localeCompare(b.forgottenAt)).pop();
  return latest?.kind === "auto_off" ? { autoOffAt: latest.forgottenAt, message: QUIET_OFF_MESSAGE } : { autoOffAt: null, message: null };
}
