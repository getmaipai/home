// CALENDAR-CLASH: the scheduler side of the calendar clash alert. One check per switched-on adult with a calendar grant;
// a run lists the next seven days, alerts once when two timed events overlap, stays quiet for a day after, and always closes
// the session. Fakes only, no network.
import { beforeEach, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { notificationDeliveries, people } from "@/db/schema";
import { nextHlc } from "@/lib/hlc";
import { newPersonId } from "@/lib/id";
import { setValue } from "@/lib/settings";
import { linkAccount } from "@/lib/accounts/store";
import { calendarClashChecks } from "@/lib/accounts/calendarClash";
import type { CalendarEvent, CalendarSession } from "@/lib/accounts/calendarSession";
import { resetDb } from "./reset-db";
import type { PersonRow } from "@/types";

function person(role = "owner"): PersonRow {
  const id = newPersonId();
  const at = new Date().toISOString();
  return db.insert(people).values({ id, displayName: role === "owner" ? "Sage" : "Marlow", role, avatarSeed: id, source: "hub", createdAt: at, updatedAt: at, hlc: nextHlc() }).returning().get() as PersonRow;
}

/** Writes the switch straight to the store, the way the settings routes do it for a person-scope boolean. */
function setClashAlerts(p: PersonRow, on: boolean): void {
  expect(setValue(p, `person:${p.id}`, "calendar.clash_alerts", on).ok).toBe(true);
}

function calAccount(p: PersonRow, accountName: string) {
  return linkAccount(p.id, { provider: "caldav.example.com", account: accountName, auth: "password", verbs: ["calendar_read"], secret: "token-value", provenance: "test" });
}

const ev = (start: string, end: string, over: Partial<CalendarEvent> = {}): CalendarEvent => ({
  id: "e1", calendar: "cal-1", title: "Topic", start, end, allDay: false, readOnly: false, uid: "uid-1", ...over,
});

interface FakeCalendar {
  events: CalendarEvent[];
  lists: Array<{ from: string; to: string }>;
  closes: number;
}

/** A minimal CalendarSession stand-in: list answers with whatever events the fake holds, close counts. */
function fakeCal(events: CalendarEvent[]): { session: CalendarSession; state: FakeCalendar } {
  const state: FakeCalendar = { events, lists: [], closes: 0 };
  const session: CalendarSession = {
    async calendars() { return [{ id: "cal-1", name: "Personal", readOnly: false }]; },
    async list(q) { state.lists.push({ from: q.from, to: q.to }); return state.events; },
    async add() { throw new Error("no"); },
    async change() { throw new Error("no"); },
    async remove() { throw new Error("no"); },
    async applyUndo() {},
    async close() { state.closes += 1; },
  };
  return { session, state };
}

const deliveriesFor = (p: PersonRow) => db.select().from(notificationDeliveries).where(eq(notificationDeliveries.recipientId, p.id)).all();

beforeEach(() => { resetDb(); });

test("an overlap alerts once, the text names no event title, and a second run within a day stays quiet", async () => {
  const sage = person("owner");
  setClashAlerts(sage, true);
  calAccount(sage, "sage@example.com");
  const { session, state } = fakeCal([
    ev("2026-12-09T09:00:00.000Z", "2026-12-09T10:00:00.000Z", { title: "Dentist" }),
    ev("2026-12-09T09:30:00.000Z", "2026-12-09T11:00:00.000Z", { id: "e2", uid: "uid-2", title: "Board call" }),
  ]);

  const checks = await calendarClashChecks({ openSession: async () => session });
  expect(checks).toHaveLength(1);
  expect(checks[0]!.personId).toBe(sage.id);
  expect(checks[0]!.everyMs).toBe(60 * 60_000);

  await checks[0]!.run();
  const rows = deliveriesFor(sage);
  expect(rows).toHaveLength(1);
  expect(rows[0]!.typeId).toBe("calendar.clash");
  expect(rows[0]!.text).toContain("Two things on your calendar overlap.");
  expect(rows[0]!.text).not.toContain("Dentist");
  expect(rows[0]!.text).not.toContain("Board call");
  expect(state.closes).toBe(1);
  // The listed window covers the next seven days.
  expect(Date.parse(state.lists[0]!.to) - Date.parse(state.lists[0]!.from)).toBe(7 * 24 * 60 * 60_000);

  await checks[0]!.run();
  expect(deliveriesFor(sage)).toHaveLength(1);
  expect(state.closes).toBe(2);
});

test("no overlap or all-day only alerts nothing, and the session still closes", async () => {
  const sage = person("owner");
  setClashAlerts(sage, true);
  calAccount(sage, "sage@example.com");

  const spaced = fakeCal([
    ev("2026-12-09T09:00:00.000Z", "2026-12-09T10:00:00.000Z"),
    ev("2026-12-09T11:00:00.000Z", "2026-12-09T12:00:00.000Z", { id: "e2", uid: "uid-2" }),
  ]);
  const checks = await calendarClashChecks({ openSession: async () => spaced.session });
  await checks[0]!.run();
  expect(deliveriesFor(sage)).toHaveLength(0);
  expect(spaced.state.closes).toBe(1);

  const allDay = fakeCal([
    ev("2026-12-09", "2026-12-10", { allDay: true, title: "Vacation" }),
    ev("2026-12-09", "2026-12-10", { allDay: true, id: "e2", uid: "uid-2", title: "Conference" }),
  ]);
  const checks2 = await calendarClashChecks({ openSession: async () => allDay.session });
  await checks2[0]!.run();
  expect(deliveriesFor(sage)).toHaveLength(0);
  expect(allDay.state.closes).toBe(1);
});

test("switch off, a child, or no calendar account gives no check", async () => {
  const sage = person("owner");
  setClashAlerts(sage, false);
  calAccount(sage, "sage@example.com");
  const kid = person("child");
  setClashAlerts(kid, true);
  calAccount(kid, "kid@example.com");
  const nova = person("adult");
  setClashAlerts(nova, true); // no account at all

  const checks = await calendarClashChecks({ openSession: async () => fakeCal([]).session });
  expect(checks).toHaveLength(0);
});

test("every active calendar account is checked and each session closes", async () => {
  const sage = person("owner");
  setClashAlerts(sage, true);
  calAccount(sage, "work@example.com");
  calAccount(sage, "personal@example.com");
  const work = fakeCal([ev("2026-12-09T09:00:00.000Z", "2026-12-09T10:00:00.000Z")]);
  const personal = fakeCal([ev("2026-12-09T09:30:00.000Z", "2026-12-09T11:00:00.000Z", { id: "e2", uid: "uid-2" })]);
  const sessions = [work.session, personal.session];
  let i = 0;

  const checks = await calendarClashChecks({ openSession: async () => sessions[i++ % sessions.length]! });
  expect(checks).toHaveLength(1);
  await checks[0]!.run();

  expect(work.state.closes).toBe(1);
  expect(personal.state.closes).toBe(1);
  expect(deliveriesFor(sage)).toHaveLength(1);
});