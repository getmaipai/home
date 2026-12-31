// The diary of notable moments. It adds no sensing: it rereads the urgent log and the service outages Home already keeps and writes
// one plain line per event for the day before. No names, words, audio or pictures. Self-harm cues and false alarms are left out.
import { and, desc, eq, gte, isNull, lt, lte, ne } from "drizzle-orm";
import { db } from "@/db";
import { diaryEntries, statusEvents, urgentEvents } from "@/db/schema";
import { nextHlc } from "@/lib/hlc";

const KEEP_DAYS = 7;
const MAX_LINES = 30;
const URGENT_WORDS: Record<string, string> = {
  smoke: "Smoke alert",
  child_danger: "Child safety alert",
  fall: "Fall alert",
  crying: "Crying heard",
  stranger: "Stranger alert",
  injury: "Injury alert",
};

const two = (n: number) => String(n).padStart(2, "0");
const dayOf = (date: Date) => `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())}`;
const clock = (date: Date) => `${two(date.getHours())}:${two(date.getMinutes())}`;
const daysBefore = (now: Date, days: number) => new Date(now.getFullYear(), now.getMonth(), now.getDate() - days);

function pruneDiary(now: Date): void {
  db.delete(diaryEntries).where(lte(diaryEntries.day, dayOf(daysBefore(now, KEEP_DAYS + 1)))).run();
}

/** Writes yesterday's entry, if yesterday had anything, and deletes entries older than a week. Safe to run again. */
export function writeDiary(now: Date = new Date()): void {
  pruneDiary(now);
  const from = daysBefore(now, 1), to = daysBefore(now, 0);
  const events: Array<{ at: Date; text: string }> = [];
  for (const row of db.select().from(urgentEvents).where(and(gte(urgentEvents.firstCueAtMs, from.getTime()), lt(urgentEvents.firstCueAtMs, to.getTime()), isNull(urgentEvents.falseAlarmAt), ne(urgentEvents.kind, "self_harm"))).all()) {
    const words = URGENT_WORDS[row.kind];
    if (words) events.push({ at: new Date(row.firstCueAtMs), text: `${words}${row.area ? ` in the ${row.area}` : ""}.` });
  }
  for (const row of db.select().from(statusEvents).where(and(eq(statusEvents.state, "outage"), gte(statusEvents.at, from.toISOString()), lt(statusEvents.at, to.toISOString()))).all()) {
    const name = row.component.replaceAll("_", " ");
    events.push({ at: new Date(row.at), text: `${name[0]!.toUpperCase()}${name.slice(1)} was down.` });
  }
  if (events.length === 0) return;
  const lines = JSON.stringify(events.sort((a, b) => a.at.getTime() - b.at.getTime()).slice(0, MAX_LINES).map((event) => `${clock(event.at)} ${event.text}`));
  db.insert(diaryEntries).values({ day: dayOf(from), lines, createdAt: now.toISOString(), hlc: nextHlc() }).onConflictDoUpdate({ target: diaryEntries.day, set: { lines } }).run();
}

export function listDiary(now: Date = new Date()): Array<{ day: string; lines: string[] }> {
  pruneDiary(now);
  return db.select().from(diaryEntries).orderBy(desc(diaryEntries.day)).all().map((row) => ({ day: row.day, lines: JSON.parse(row.lines) as string[] }));
}
