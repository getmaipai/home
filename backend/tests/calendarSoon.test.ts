// "Starts soon": one fixed-words alert for a timed event that starts within 15 minutes, once per event, off by default. Fakes only.
import { beforeEach, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { notificationDeliveries } from "@/db/schema";
import { createBenchPeople } from "../scripts/bench/conversationRunner";
import { setValue } from "@/lib/settings";
import { linkAccount } from "@/lib/accounts/store";
import { calendarSoonChecks } from "@/lib/accounts/calendarSoon";
import type { CalendarEvent, CalendarSession } from "@/lib/accounts/calendarSession";
import { resetDb } from "./reset-db";

const NOW = new Date("2026-12-09T09:00:00.000Z");
let people: ReturnType<typeof createBenchPeople>;
beforeEach(() => {
  resetDb();
  people = createBenchPeople();
  linkAccount(people.owner.id, { provider: "caldav.example.com", account: "sage@example.com", auth: "password", verbs: ["calendar_read"], secret: "token-value", provenance: "test" });
});

const set = (key: string, value: unknown) => expect(setValue(people.owner, `person:${people.owner.id}`, key, value).ok).toBe(true);
const event = (minutes: number, over: Partial<CalendarEvent> = {}): CalendarEvent => {
  const start = new Date(NOW.getTime() + minutes * 60_000);
  return { id: "e1", calendar: "cal-1", title: "Dentist", start: start.toISOString(), end: new Date(start.getTime() + 3_600_000).toISOString(), allDay: false, readOnly: false, uid: "uid-1", ...over };
};
const session = (events: CalendarEvent[]) => async () => ({ async list() { return events; }, async close() {} }) as unknown as CalendarSession;
const checks = (events: CalendarEvent[]) => calendarSoonChecks({ openSession: session(events), now: () => NOW });
const alerts = () => db.select().from(notificationDeliveries).where(eq(notificationDeliveries.typeId, "calendar.soon")).all();

test("off by default", async () => {
  expect(await checks([event(10)])).toHaveLength(0);
});

test("an event in 10 minutes alerts once, in fixed words", async () => {
  set("calendar.soon_alerts", true);
  const [check] = await checks([event(10)]);
  expect(check!.everyMs).toBe(5 * 60_000);
  await check!.run();
  await check!.run();
  expect(alerts()).toHaveLength(1);
  expect(alerts()[0]!.text).toContain("Something on your calendar starts soon.");
  expect(alerts()[0]!.text).not.toContain("Dentist");
});

test("an all-day, a running and a far event alert nothing", async () => {
  set("calendar.soon_alerts", true);
  const [check] = await checks([event(10, { allDay: true }), event(-5, { uid: "uid-2" }), event(120, { uid: "uid-3" })]);
  await check!.run();
  expect(alerts()).toHaveLength(0);
});

test("pause all holds it and the clash alert", async () => {
  set("calendar.soon_alerts", true);
  set("calendar.clash_alerts", true);
  set("proactive.paused", true);
  const { calendarClashChecks } = await import("@/lib/accounts/calendarClash");
  expect(await checks([event(10)])).toHaveLength(0);
  expect(await calendarClashChecks()).toHaveLength(0);
});
