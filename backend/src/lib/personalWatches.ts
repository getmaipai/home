import { and, eq, inArray, lte } from "drizzle-orm";
import { db } from "@/db";
import { people, personalWatches } from "@/db/schema";
import { newJobId } from "@/lib/id";
import { carriedCompanionId } from "@/lib/taskCompanion";
import { watchNoticeAllowed } from "@/lib/watchNoticeAllowed";
import { listAccounts, defaultAccountFor, secretFor } from "@/lib/accounts/store";
import { openMailSessionFor, openCalendarSessionFor } from "@/lib/accounts/sessions";
import { MailError } from "@/lib/accounts/mailSession";
import { CalendarError } from "@/lib/accounts/calendarSession";
import { trigger } from "@/lib/notifications";
import { isAdultRole } from "@/lib/audience";
import { wallClockParts } from "@/lib/wallClock";
import { getSettingValueForPerson } from "@/lib/settings";
import type { PersonRow } from "@/types";

export type PersonalWatchInput = { source: "mail" | "calendar"; about: string; from: string | null; title?: string; whatToCheck?: string; everyHours?: number; dailyCap?: number; companionId?: string | null };
export type PersonalWatchReadDeps = {
  now?: () => Date;
  openMail?: typeof openMailSessionFor;
  openCalendar?: typeof openCalendarSessionFor;
  notify?: typeof trigger;
};
const HOUR = 60 * 60_000;
/** Daytime on the person's own clock (their time zone setting, else the host's). */
function isDaytime(date: Date, personId: string): boolean {
  const { hour } = wallClockParts(date, getSettingValueForPerson(personId, "time.time_zone") as string);
  return hour >= 8 && hour < 21;
}
const NOTICES_MAX = 200;
const NOTICES_MAX_AGE_MS = 90 * 24 * HOUR;
/** The notices that still matter: nothing older than 90 days, at most the newest 200. */
export function pruneNotices(notices: readonly { finding: string; at: string }[], now: Date): { finding: string; at: string }[] {
  return notices.filter((n) => now.getTime() - Date.parse(n.at) < NOTICES_MAX_AGE_MS).slice(-NOTICES_MAX);
}
const COULD_NOT_CHECK = "could not check";

export function addPersonalWatch(personId: string, input: PersonalWatchInput): string | null {
  const person = db.select().from(people).where(eq(people.id, personId)).get();
  if (!person || !isAdultRole(person.role) || !input.about.trim()) return null;
  const id = newJobId(); const now = new Date();
  const everyHours = input.everyHours ?? 3; const dailyCap = input.dailyCap ?? 3;
  db.insert(personalWatches).values({ id, personId, source: input.source, about: input.about.trim(), from: input.from, status: "active", createdAt: now.toISOString(), nextCheckAt: new Date(now.getTime() + everyHours * HOUR).toISOString(), authNoticeSentAt: null, notices: [], title: input.title?.trim() || null, whatToCheck: input.whatToCheck?.trim() || null, everyHours, dailyCap, companionId: carriedCompanionId(personId, input.companionId) }).run();
  return id;
}
export function listPersonalWatches(personId: string) { return db.select().from(personalWatches).where(eq(personalWatches.personId, personId)).all(); }
/** Delete: a watch that is running or paused stops for good. */
export function removePersonalWatch(personId: string, id: string): boolean { const row = db.update(personalWatches).set({ status: "stopped" }).where(and(eq(personalWatches.id, id), eq(personalWatches.personId, personId), inArray(personalWatches.status, ["active", "paused"]))).returning({ id: personalWatches.id }).get(); return row !== undefined; }
/** Hold a watch (no checks, no notices) or let it run again; it checks again one interval after it resumes. */
export function pausePersonalWatch(personId: string, id: string, paused: boolean): boolean {
  const row = db.select().from(personalWatches).where(and(eq(personalWatches.id, id), eq(personalWatches.personId, personId), inArray(personalWatches.status, ["active", "paused"]))).get();
  if (!row) return false;
  db.update(personalWatches).set(paused ? { status: "paused" } : { status: "active", nextCheckAt: new Date(Date.now() + row.everyHours * HOUR).toISOString() }).where(eq(personalWatches.id, id)).run();
  return true;
}
export type PersonalWatchEdit = { title?: string; whatToCheck?: string; about?: string; from?: string | null; everyHours?: number; dailyCap?: number };
/** Change the words, the keyword, the sender, how often it checks or its daily notice cap. The person's own watch only. */
export function updatePersonalWatch(personId: string, id: string, edit: PersonalWatchEdit): boolean {
  const set: Partial<typeof personalWatches.$inferInsert> = {};
  if (edit.title !== undefined) set.title = edit.title.trim() || null;
  if (edit.whatToCheck !== undefined) set.whatToCheck = edit.whatToCheck.trim() || null;
  if (edit.about !== undefined && edit.about.trim()) set.about = edit.about.trim();
  if (edit.from !== undefined) set.from = edit.from?.trim() || null;
  if (edit.everyHours !== undefined) set.everyHours = edit.everyHours;
  if (edit.dailyCap !== undefined) set.dailyCap = edit.dailyCap;
  if (Object.keys(set).length === 0) return false;
  return db.update(personalWatches).set(set).where(and(eq(personalWatches.id, id), eq(personalWatches.personId, personId), inArray(personalWatches.status, ["active", "paused"]))).returning({ id: personalWatches.id }).get() !== undefined;
}
/** When the last notice for this watch went out, from its own record. */
export const lastNoticeAt = (watch: { notices: readonly { at: string }[] }): string | null => watch.notices.reduce<string | null>((latest, entry) => (latest === null || entry.at > latest ? entry.at : latest), null);

export async function checkDuePersonalWatches(deps: PersonalWatchReadDeps = {}): Promise<void> {
  const now = (deps.now ?? (() => new Date()))();
  const due = db.select().from(personalWatches).where(and(eq(personalWatches.status, "active"), lte(personalWatches.nextCheckAt, now.toISOString()))).all();
  for (const watch of due) {
    const person = db.select().from(people).where(eq(people.id, watch.personId)).get();
    if (!person || !isAdultRole(person.role) || !isDaytime(now, person.id)) continue;
    // "the school" is how a person says it; a sender line rarely has the article.
    const from = watch.from?.replace(/^(?:the|my|our) /i, "") ?? null;
    let findings: string[] = [];
    try {
      if (watch.source === "mail") {
        const account = defaultAccountFor(person.id, "mail_read"); if (!account) throw new MailError("not_connected");
        const session = await (deps.openMail ?? openMailSessionFor)(person, account, "mail_read");
        try { const rows = await session.search({ from: from ?? undefined, subject: watch.about }); findings = rows.filter((r) => r.subject.toLowerCase().includes(watch.about.toLowerCase()) && (!from || r.from.toLowerCase().includes(from.toLowerCase()))).map((r) => `${r.date}|${r.from}|${r.subject}`); } finally { await session.close().catch(() => {}); }
      } else {
        const account = defaultAccountFor(person.id, "calendar_read"); if (!account) throw new CalendarError("not_connected");
        const session = await (deps.openCalendar ?? openCalendarSessionFor)(person, account, "calendar_read");
        try { const from = now.toISOString().slice(0, 10); const to = new Date(now.getTime() + 7 * 86_400_000).toISOString().slice(0, 10); findings = (await session.list({ from, to })).filter((e) => e.title.toLowerCase().includes(watch.about.toLowerCase())).map((e) => `${e.start}|${e.title}`); } finally { await session.close().catch(() => {}); }
      }
      for (const finding of findings) {
        const sent = watch.notices.map((entry) => ({ watchId: watch.id, finding: entry.finding, at: entry.at }));
        if (!watchNoticeAllowed({ now: now.getTime(), dailyCap: watch.dailyCap, sent, watchId: watch.id, finding })) continue;
        await (deps.notify ?? trigger)("personal_watch.found", { finding: finding.split("|").slice(1).join(", ") }, { personId: person.id, repeatKey: `${watch.id}:${finding}`, senderCompanionId: watch.companionId });
        watch.notices.push({ finding, at: now.toISOString() });
        break;
      }
      db.update(personalWatches).set({ notices: pruneNotices(watch.notices, now), lastCheckedAt: now.toISOString(), nextCheckAt: new Date(now.getTime() + watch.everyHours * HOUR).toISOString() }).where(eq(personalWatches.id, watch.id)).run();
    } catch (error) {
      const auth = watch.source === "mail" ? error instanceof MailError && error.kind === "not_connected" : error instanceof CalendarError && error.kind === "not_connected";
      if (auth) {
        db.update(personalWatches).set({ status: "stopped", authNoticeSentAt: now.toISOString() }).where(eq(personalWatches.id, watch.id)).run();
        if (watch.authNoticeSentAt === null) await (deps.notify ?? trigger)("personal_watch.auth", {}, { personId: person.id, repeatKey: `${watch.id}:auth`, senderCompanionId: watch.companionId });
      } else {
        db.update(personalWatches).set({ nextCheckAt: new Date(now.getTime() + watch.everyHours * HOUR).toISOString() }).where(eq(personalWatches.id, watch.id)).run();
        // Not silent: the person hears once a day that this watch could not check, and what to do.
        const day = now.toISOString().slice(0, 10);
        await (deps.notify ?? trigger)("personal_watch.error", { next: "Check that the account still works in Settings, then it tries again on its own." }, { personId: person.id, repeatKey: `${watch.id}:${COULD_NOT_CHECK}:${day}`, senderCompanionId: watch.companionId }).catch(() => undefined);
      }
    }
  }
}
