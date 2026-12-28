// CALENDAR-CLASH: alert a person when two things on their calendar overlap, no model involved. One check per adult who turned on
// calendar.clash_alerts and has an active account with a calendar read grant. Each run opens a session per account, lists the next
// seven days, finds any two timed (not all-day) events that overlap, and fires at most one "calendar.clash" alert per person per
// 24 hours. Sessions always close; logs carry counts only.
import { and, eq, gte, isNull } from "drizzle-orm";
import { db } from "@/db";
import { notificationDeliveries, people } from "@/db/schema";
import { audienceBand } from "@/lib/audience";
import { trigger } from "@/lib/notifications";
import { proactivePaused } from "@/lib/proactivePause";
import { getPersonSettingValue } from "@/lib/settings";
import type { PersonRow } from "@/types";
import { briefPersonAllowed } from "./briefReadonly";
import type { CalendarEvent, CalendarSession } from "./calendarSession";
import type { ProactiveCheck } from "./proactiveScheduler";
import { openCalendarSessionFor } from "./sessions";
import { listAccounts } from "./store";

/** Sixty minutes: how often Home looks at the week ahead while the switch is on. */
const EVERY_MS = 60 * 60_000;

/** Seven days: the window each run lists. */
const WINDOW_MS = 7 * 24 * 60 * 60_000;

/** Twenty-four hours: the quiet gap before the same person hears the same line again. */
const QUIET_MS = 24 * 60 * 60_000;

export type CalendarClashDeps = {
  /** Replaced in tests; defaults to opening the account's real calendar session. */
  openSession?: (person: PersonRow, account: ReturnType<typeof listAccounts>[number]) => Promise<CalendarSession>;
  /** Read time through this and nowhere else, so tests can move the clock. */
  now?: () => Date;
};

/** True when two timed events share any moment. All-day events never clash: they cover whole days by design. */
function overlaps(a: CalendarEvent, b: CalendarEvent): boolean {
  if (a.allDay || b.allDay) return false;
  const aStart = Date.parse(a.start);
  const aEnd = Date.parse(a.end);
  const bStart = Date.parse(b.start);
  const bEnd = Date.parse(b.end);
  if ([aStart, aEnd, bStart, bEnd].some(Number.isNaN)) return false;
  return aStart < bEnd && bStart < aEnd;
}

/** Whether this person already heard the clash line in the last 24 hours, from the delivery record itself. */
function alertedRecently(personId: string, sinceIso: string): boolean {
  return db.select({ id: notificationDeliveries.id }).from(notificationDeliveries)
    .where(and(
      eq(notificationDeliveries.typeId, "calendar.clash"),
      eq(notificationDeliveries.recipientId, personId),
      gte(notificationDeliveries.createdAt, sinceIso),
    )).get() !== undefined;
}

/** A check per switched-on adult with a calendar grant. Same adult test as the morning note: owner, admin or adult over the adult band. */
export async function calendarClashChecks(deps: CalendarClashDeps = {}): Promise<ProactiveCheck[]> {
  const rows = db.select().from(people).where(isNull(people.deletedAt)).all() as PersonRow[];
  const now = deps.now ?? (() => new Date());
  const openSession = deps.openSession ?? ((person: PersonRow, account: ReturnType<typeof listAccounts>[number]) => openCalendarSessionFor(person, account, "calendar_read"));
  return rows
    .filter((person) => person.enabled && briefPersonAllowed({ role: person.role, band: audienceBand(person) }) && getPersonSettingValue(person, "calendar.clash_alerts") === true && !proactivePaused(person.id))
    // A person only gets a check when they have an active account with a calendar read grant right now.
    .filter((person) => listAccounts(person.id).some((account) => account.status === "active" && account.verbs.includes("calendar_read")))
    .map((person) => ({
      id: `calendar-clash:${person.id}`,
      personId: person.id,
      mailboxLabel: "your calendar",
      everyMs: EVERY_MS,
      async run(): Promise<void> {
        const accounts = listAccounts(person.id).filter((account) => account.status === "active" && account.verbs.includes("calendar_read"));
        if (accounts.length === 0) return;
        const from = now();
        const to = new Date(from.getTime() + WINDOW_MS);
        const events: CalendarEvent[] = [];
        for (const account of accounts) {
          const session = await openSession(person, account);
          try {
            events.push(...await session.list({ from: from.toISOString(), to: to.toISOString() }));
          } finally {
            await session.close();
          }
        }
        let clashes = 0;
        outer: for (let i = 0; i < events.length; i += 1) {
          for (let j = i + 1; j < events.length; j += 1) {
            if (overlaps(events[i]!, events[j]!)) {
              clashes += 1;
              break outer; // one alert covers the whole run, so the first pair found is enough
            }
          }
        }
        console.log(`[calendar-clash] accounts=${accounts.length} events=${events.length} clashes=${clashes}`);
        if (clashes === 0) return;
        if (alertedRecently(person.id, new Date(from.getTime() - QUIET_MS).toISOString())) return;
        await trigger("calendar.clash", {}, { personId: person.id });
      },
    }));
}