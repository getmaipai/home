import { and, eq, lte } from "drizzle-orm";
import { db } from "@/db";
import { people, personalWatches } from "@/db/schema";
import { newJobId } from "@/lib/id";
import { watchNoticeAllowed } from "@/lib/watchNoticeAllowed";
import { listAccounts, defaultAccountFor, secretFor } from "@/lib/accounts/store";
import { openMailSessionFor, openCalendarSessionFor } from "@/lib/accounts/sessions";
import { MailError } from "@/lib/accounts/mailSession";
import { CalendarError } from "@/lib/accounts/calendarSession";
import { trigger } from "@/lib/notifications";
import { isAdultRole } from "@/lib/audience";
import type { PersonRow } from "@/types";

export type PersonalWatchInput = { source: "mail" | "calendar"; about: string; from: string | null };
export type PersonalWatchReadDeps = {
  now?: () => Date;
  openMail?: typeof openMailSessionFor;
  openCalendar?: typeof openCalendarSessionFor;
  notify?: typeof trigger;
};
const THREE_HOURS = 3 * 60 * 60_000;
const DAILY_CAP = 3;
const isDaytime = (date: Date) => date.getHours() >= 8 && date.getHours() < 21;

export function addPersonalWatch(personId: string, input: PersonalWatchInput): string | null {
  const person = db.select().from(people).where(eq(people.id, personId)).get();
  if (!person || !isAdultRole(person.role) || !input.about.trim()) return null;
  const id = newJobId(); const now = new Date();
  db.insert(personalWatches).values({ id, personId, source: input.source, about: input.about.trim(), from: input.from, status: "active", createdAt: now.toISOString(), nextCheckAt: new Date(now.getTime() + THREE_HOURS).toISOString(), authNoticeSentAt: null, notices: [] }).run();
  return id;
}
export function listPersonalWatches(personId: string) { return db.select().from(personalWatches).where(eq(personalWatches.personId, personId)).all(); }
export function removePersonalWatch(personId: string, id: string): boolean { const row = db.update(personalWatches).set({ status: "stopped" }).where(and(eq(personalWatches.id, id), eq(personalWatches.personId, personId), eq(personalWatches.status, "active"))).returning({ id: personalWatches.id }).get(); return row !== undefined; }

export async function checkDuePersonalWatches(deps: PersonalWatchReadDeps = {}): Promise<void> {
  const now = (deps.now ?? (() => new Date()))(); if (!isDaytime(now)) return;
  const due = db.select().from(personalWatches).where(and(eq(personalWatches.status, "active"), lte(personalWatches.nextCheckAt, now.toISOString()))).all();
  for (const watch of due) {
    const person = db.select().from(people).where(eq(people.id, watch.personId)).get();
    if (!person || !isAdultRole(person.role)) continue;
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
        if (!watchNoticeAllowed({ now: now.getTime(), dailyCap: DAILY_CAP, sent, watchId: watch.id, finding })) continue;
        await (deps.notify ?? trigger)("personal_watch.found", { finding: finding.split("|").slice(1).join(", ") }, { personId: person.id, repeatKey: `${watch.id}:${finding}` });
        watch.notices.push({ finding, at: now.toISOString() });
        break;
      }
      db.update(personalWatches).set({ notices: watch.notices, nextCheckAt: new Date(now.getTime() + THREE_HOURS).toISOString() }).where(eq(personalWatches.id, watch.id)).run();
    } catch (error) {
      const auth = watch.source === "mail" ? error instanceof MailError && error.kind === "not_connected" : error instanceof CalendarError && error.kind === "not_connected";
      if (auth) {
        db.update(personalWatches).set({ status: "stopped", authNoticeSentAt: now.toISOString() }).where(eq(personalWatches.id, watch.id)).run();
        if (watch.authNoticeSentAt === null) await (deps.notify ?? trigger)("personal_watch.auth", {}, { personId: person.id, repeatKey: `${watch.id}:auth` });
      } else {
        db.update(personalWatches).set({ nextCheckAt: new Date(now.getTime() + THREE_HOURS).toISOString() }).where(eq(personalWatches.id, watch.id)).run();
      }
    }
  }
}
