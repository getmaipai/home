// CAL-SCREEN-01: the calendar screen reads the signed-in person's own linked calendar, under the same role rules as chat.
import { afterEach, beforeEach, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { people } from "@/db/schema";
import { linkAccount, markExpired } from "@/lib/accounts/store";
import { __setSessionDepsForBench } from "@/lib/accounts/sessions";
import { CalendarError, EVENT_LIMIT } from "@/lib/accounts/calendarSession";
import { TestClient } from "./client";
import { resetDb } from "./reset-db";

beforeEach(() => resetDb());
afterEach(() => __setSessionDepsForBench(null));

async function sage() {
  const client = new TestClient();
  await client.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
  return { client, person: db.select().from(people).where(eq(people.displayName, "Sage")).get()! };
}
const link = (personId: string) => linkAccount(personId, { provider: "icloud", account: "sage@example.com", label: "Calendar", auth: "password", verbs: ["calendar_read"], secret: "app-pass", provenance: "test" } as never);
const asked: { from: string; to: string }[] = [];
function fake() {
  asked.length = 0;
  __setSessionDepsForBench({ openCaldav: async () => ({
    calendars: async () => [{ id: "c1", name: "Home", readOnly: false }],
    list: async (q: { from: string; to: string }) => { asked.push(q); return [{ id: "x", calendar: "c1", title: "Dentist", start: "2026-12-28T15:00:00", end: "2026-12-28T16:00:00", allDay: false, location: "Main St", readOnly: false }]; },
    close: async () => {},
  }) } as never);
}

test("shows the person's events with the calendar's name", async () => {
  const { client, person } = await sage();
  link(person.id);
  fake();
  const response = await client.get("/api/calendar/events?from=2026-12-27&days=14");
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ connected: true, reconnect: false, more: false, events: [{ title: "Dentist", start: "2026-12-28T15:00:00", end: "2026-12-28T16:00:00", all_day: false, location: "Main St", calendar: "Home" }] });
  expect(new Date(asked[0]!.to).getTime() - new Date(asked[0]!.from).getTime()).toBe(14 * 86_400_000);
});

test("no linked calendar says so; a child is refused; another adult sees none of it", async () => {
  const { client, person } = await sage();
  expect(await (await client.get("/api/calendar/events")).json()).toEqual({ connected: false, reconnect: false, more: false, events: [] });
  link(person.id);
  fake();
  const made = await (await client.post("/api/people", { displayName: "Pippa", role: "child", secret: "0000" })).json() as { id: string };
  const child = new TestClient();
  await child.post("/api/auth/verify-secret", { personId: made.id, secret: "0000" });
  expect((await child.get("/api/calendar/events")).status).toBe(403);
  const other = await (await client.post("/api/people", { displayName: "Nova", role: "adult", secret: "1111" })).json() as { id: string };
  const second = new TestClient();
  await second.post("/api/auth/verify-secret", { personId: other.id, secret: "1111" });
  expect(await (await second.get("/api/calendar/events")).json()).toEqual({ connected: false, reconnect: false, more: false, events: [] });
});

test("an account that needs signing in again says so, at rest or when the provider refuses", async () => {
  const { client, person } = await sage();
  const account = link(person.id);
  __setSessionDepsForBench({ openCaldav: async () => { throw new CalendarError("not_connected"); } } as never);
  const reconnect = { connected: false, reconnect: true, more: false, events: [] };
  expect(await (await client.get("/api/calendar/events")).json()).toEqual(reconnect);
  markExpired(person.id, account.id);
  expect(await (await client.get("/api/calendar/events")).json()).toEqual(reconnect);
});

test("a day that is not on the calendar is a 400", async () => {
  const { client, person } = await sage();
  link(person.id);
  fake();
  for (const from of ["2026-13-45", "2026-02-30", "yesterday"]) expect([from, (await client.get(`/api/calendar/events?from=${from}`)).status]).toEqual([from, 400]);
});

test("a busy fortnight is read in smaller windows and merged, nothing cut at 20", async () => {
  const { client, person } = await sage();
  link(person.id);
  // Two events a day for 14 days, plus one long trip that every window overlaps; each call is capped like a real provider.
  const at = (day: number, hour: number) => new Date(2026, 11, 27 + day, hour).toISOString();
  const all = [{ uid: "trip", start: at(0, 0), end: at(14, 0) }, ...Array.from({ length: 28 }, (_, n) => ({ uid: `e${n}`, start: at(Math.floor(n / 2), 9 + (n % 2)), end: at(Math.floor(n / 2), 10 + (n % 2)) }))];
  __setSessionDepsForBench({ openCaldav: async () => ({
    calendars: async () => [{ id: "c1", name: "Home", readOnly: false }],
    list: async (q: { from: string; to: string }) => all.filter((e) => e.start < q.to && e.end > q.from).slice(0, EVENT_LIMIT).map((e, i) => ({ ...e, id: `e${i + 1}`, calendar: "c1", title: e.uid, allDay: false, readOnly: false })),
    close: async () => {},
  }) } as never);
  const body = await (await client.get("/api/calendar/events?from=2026-12-27&days=14")).json() as { more: boolean; events: { title: string }[] };
  expect(body.events.length).toBe(29);
  expect(new Set(body.events.map((e) => e.title)).size).toBe(29);
  expect(body.more).toBe(false);
});
