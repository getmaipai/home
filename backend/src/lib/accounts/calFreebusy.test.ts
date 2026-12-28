// CAL-FREEBUSY-01: `free` (open slots computed from the events the adapter lists, or Graph getSchedule where the
// session offers it) and `rsvp` (class send: mails the organizer, so it always parks a card with the exact words and
// runs through the journal as a change that cannot be undone). Fakes only, no network.
import { afterEach, beforeEach, expect, test } from "bun:test";
import { sql } from "drizzle-orm";
import { db } from "@/db";
import { linkedAccounts, memoryRecords, people } from "@/db/schema";
import { newPersonId } from "@/lib/id";
import { nextHlc } from "@/lib/hlc";
import { resetDb } from "../../../tests/reset-db";
import { EVENT_LIMIT, type CalendarEvent, type CalendarEventRef, type CalendarSession, type CalendarUndo } from "./calendarSession";
import { linkAccount } from "./store";
import { __resetParkedForTests, calendarToolSpec, runCalendarTool } from "./calendarTool";
import { listJournal } from "./changeJournal";
import { computeFree, freeSlots } from "./calFreebusy";
import { openGraphCalendarSession } from "./graphCal";
import type { ToolExecutionOutcome } from "@/lib/turnContext";

db.run(sql`CREATE TABLE IF NOT EXISTS linked_accounts (
  id text primary key not null, person_id text not null references people(id), provider text not null, account text not null,
  label text, auth text not null, verbs text not null, granted_scopes text default '[]' not null, status text not null,
  expires_at text, last_checked_at text, secret_encrypted text not null, created_at text not null, revoked_at text,
  provenance text not null, hlc text not null, updated_at text not null
)`);

beforeEach(() => {
  db.delete(linkedAccounts).run();
  db.delete(memoryRecords).run();
  resetDb();
  __resetParkedForTests();
});
afterEach(() => {});

const ev = (start: string, end: string, over: Partial<CalendarEvent> = {}): CalendarEvent => ({
  id: "e1", calendar: "cal-1", title: "Topic", start, end, allDay: false, readOnly: false, uid: "uid-1", ...over,
});
const D = "2026-12-09";

test("computeFree: no events leaves the whole working day (08:00 to 20:00)", () => {
  expect(computeFree([], { from: D, to: D })).toEqual([{ start: `${D}T08:00`, end: `${D}T20:00` }]);
});

test("computeFree: overlapping events merge and the gaps come back in order", () => {
  const slots = computeFree([ev(`${D}T09:00:00`, `${D}T10:00:00`), ev(`${D}T09:30:00`, `${D}T11:00:00`), ev(`${D}T14:00:00`, `${D}T15:00:00`)], { from: D, to: D });
  expect(slots).toEqual([
    { start: `${D}T08:00`, end: `${D}T09:00` },
    { start: `${D}T11:00`, end: `${D}T14:00` },
    { start: `${D}T15:00`, end: `${D}T20:00` },
  ]);
});

test("computeFree: minMinutes drops short gaps, and the window can be set", () => {
  const events = [ev(`${D}T09:00:00`, `${D}T10:00:00`), ev(`${D}T14:00:00`, `${D}T15:00:00`)];
  expect(computeFree(events, { from: D, to: D, minMinutes: 90 })).toEqual([
    { start: `${D}T10:00`, end: `${D}T14:00` },
    { start: `${D}T15:00`, end: `${D}T20:00` },
  ]);
  expect(computeFree(events, { from: D, to: D, dayStart: "09:00", dayEnd: "17:00" })).toEqual([
    { start: `${D}T10:00`, end: `${D}T14:00` },
    { start: `${D}T15:00`, end: `${D}T17:00` },
  ]);
});

test("computeFree: events are clipped to the window and an all-day event blocks the whole day", () => {
  expect(computeFree([ev(`${D}T07:00:00`, `${D}T08:30:00`), ev(`${D}T19:00:00`, `${D}T23:00:00`)], { from: D, to: D })).toEqual([{ start: `${D}T08:30`, end: `${D}T19:00` }]);
  expect(computeFree([ev(D, "2026-12-10", { allDay: true })], { from: D, to: D })).toEqual([]);
});

test("computeFree: a range of days returns each day's slots in order", () => {
  const slots = computeFree([ev("2026-12-10T08:00:00", "2026-12-10T18:00:00")], { from: D, to: "2026-12-10" });
  expect(slots).toEqual([{ start: `${D}T08:00`, end: `${D}T20:00` }, { start: "2026-12-10T18:00", end: "2026-12-10T20:00" }]);
});

function sessionOf(over: Partial<CalendarSession> & { events?: CalendarEvent[] } = {}) {
  const calls = { lists: 0, schedules: 0, rsvps: [] as Array<{ ref: CalendarEventRef; response: string }> };
  const session: CalendarSession = {
    async calendars() { return [{ id: "cal-1", name: "Personal", readOnly: false }]; },
    async list() { calls.lists += 1; return over.events ?? [ev(`${D}T09:00:00`, `${D}T10:00:00`, { title: "Dentist" })]; },
    async add() { throw new Error("no"); }, async change() { throw new Error("no"); }, async remove() { throw new Error("no"); },
    async applyUndo() {}, async close() {},
    ...over,
  };
  return { session, calls };
}

test("freeSlots: computed from the listed events when the session has no schedule call", async () => {
  const { session, calls } = sessionOf();
  const slots = await freeSlots(session, { from: D, to: D });
  expect(slots).toEqual([{ start: `${D}T08:00`, end: `${D}T09:00` }, { start: `${D}T10:00`, end: `${D}T20:00` }]);
  expect(calls.lists).toBe(1);
});

test("freeSlots: a session's own schedule (Graph getSchedule) is used instead of listing events", async () => {
  const { session, calls } = sessionOf({
    schedule: async () => { calls.schedules += 1; return [{ start: `${D}T12:00:00`, end: `${D}T13:00:00` }]; },
  } as Partial<CalendarSession>);
  const slots = await freeSlots(session, { from: D, to: D });
  expect(slots).toEqual([{ start: `${D}T08:00`, end: `${D}T12:00` }, { start: `${D}T13:00`, end: `${D}T20:00` }]);
  expect(calls.schedules).toBe(1);
  expect(calls.lists).toBe(0);
});

function person(role: string) {
  const id = newPersonId();
  const at = new Date().toISOString();
  db.insert(people).values({ id, displayName: "Sage", role, avatarSeed: id, source: "hub", createdAt: at, updatedAt: at, hlc: nextHlc() }).run();
  return { id, role };
}
function link(personId: string) {
  return linkAccount(personId, { provider: "caldav.example.com", account: "sage@example.com", label: "Calendar", auth: "password", verbs: ["calendar_read", "calendar_write"], secret: "pw-fb-1", provenance: "Linked in Settings" });
}
function invoke(p: { id: string; role: string }, session: CalendarSession, args: Record<string, unknown>, run: object, callId = "call-1") {
  return runCalendarTool({ actor: p, band: "adult", args, callId, run, deps: { openSession: () => Promise.resolve(session), audit: () => {} } });
}
const textOf = (o: ToolExecutionOutcome) => o.result?.reply?.text ?? "";

test("tool free: lists open slots with no titles, carries both taint bits, writes nothing", async () => {
  const p = person("owner");
  link(p.id);
  const { session } = sessionOf();
  const { outcome } = await invoke(p, session, { action: "free", from: D, to: D }, {});
  expect(outcome.status).toBe("succeeded");
  expect(textOf(outcome)).toContain("2026-12-09 10:00-20:00");
  expect(textOf(outcome)).not.toContain("Dentist");
  expect((outcome.result?.data as { taint: unknown }).taint).toEqual({ untrusted: true, private: true });
});

function rsvpSession() {
  const calls = { rsvps: [] as Array<{ ref: CalendarEventRef; response: string }> };
  const base = sessionOf({ events: [ev(`${D}T14:00:00`, `${D}T15:00:00`, { title: "Board call", uid: "uid-9" })] });
  const session = {
    ...base.session,
    async rsvp(ref: CalendarEventRef, response: string) {
      calls.rsvps.push({ ref, response });
      return { ref, undo: { kind: "restore_previous", calendar: ref.calendar, uid: ref.uid } as CalendarUndo };
    },
  } as unknown as CalendarSession;
  return { session, calls };
}

test("tool rsvp: always parks a card with the exact event and words, and sends nothing before the yes", async () => {
  const p = person("owner");
  link(p.id);
  const { session, calls } = rsvpSession();
  const run = {};
  await invoke(p, session, { action: "list" }, run);
  const first = await invoke(p, session, { action: "rsvp", id: "e1", response: "accept" }, run, "call-2");
  expect(first.outcome.status).toBe("rejected");
  expect(first.parked?.prompt).toContain("Board call");
  expect(first.parked?.prompt).toContain("2026-12-09 14:00");
  expect(first.parked?.prompt.toLowerCase()).toContain("accept");
  expect(first.parked?.prompt.toLowerCase()).toContain("organizer");
  expect(first.parked?.prompt).toContain("cannot be undone");
  expect(calls.rsvps).toHaveLength(0);
});

test("tool rsvp: the resumed yes sends once and the journal entry cannot be undone", async () => {
  const p = person("owner");
  link(p.id);
  const { session, calls } = rsvpSession();
  const run = {};
  await invoke(p, session, { action: "list" }, run);
  await invoke(p, session, { action: "rsvp", id: "e1", response: "decline" }, run, "call-2");
  const done = await invoke(p, session, { action: "rsvp", id: "e1", response: "decline" }, run, "resumed:1");
  expect(done.outcome.status).toBe("succeeded");
  expect(calls.rsvps).toEqual([{ ref: { calendar: "cal-1", uid: "uid-9" }, response: "decline" }]);
  const entry = listJournal(p.id).find((row) => row.tool === "calendar");
  expect(entry).toBeDefined();
  expect(entry?.undoable).toBe(false);
});

test("tool rsvp: an unknown event, a bad response, or a session that cannot reply is a plain refusal and sends nothing", async () => {
  const p = person("owner");
  link(p.id);
  const { session, calls } = rsvpSession();
  const run = {};
  await invoke(p, session, { action: "list" }, run);
  const unknown = await invoke(p, session, { action: "rsvp", id: "e9", response: "accept" }, run, "resumed:2");
  expect(unknown.outcome.status).toBe("rejected");
  const bad = await invoke(p, session, { action: "rsvp", id: "e1", response: "yes please" }, run, "resumed:3");
  expect(bad.outcome.status).not.toBe("succeeded");
  const plain = sessionOf().session;
  const run2 = {};
  await invoke(p, plain, { action: "list" }, run2);
  const none = await invoke(p, plain, { action: "rsvp", id: "e1", response: "accept" }, run2, "resumed:4");
  expect(none.outcome.status).not.toBe("succeeded");
  expect(none.outcome.userMessage).toBe("That calendar cannot reply to invitations.");
  expect(calls.rsvps).toHaveLength(0);
});

test("a teen never replies to an invitation", async () => {
  const p = person("teen");
  link(p.id);
  const { session, calls } = rsvpSession();
  const run = {};
  const deps = { openSession: () => Promise.resolve(session), audit: () => {}, roleAllowed: (r: string) => r === "teen" };
  await runCalendarTool({ actor: p, band: "teen", args: { action: "list" }, callId: "c1", run, deps });
  const out = await runCalendarTool({ actor: p, band: "teen", args: { action: "rsvp", id: "e1", response: "accept" }, callId: "resumed:5", run, deps });
  expect(out.outcome.status).not.toBe("succeeded");
  expect(calls.rsvps).toHaveLength(0);
});

test("the calendar spec offers free and rsvp with a response and stays under 1000 characters", () => {
  const two = [{ id: "cal-aaaaaa", label: "Personal" }, { id: "cal-bbbbbb", label: "Work" }];
  const spec = calendarToolSpec({ canWrite: true, calendars: two });
  const json = JSON.stringify(spec);
  expect(json).toContain("free");
  expect(json).toContain("rsvp");
  expect(json).toContain("response");
  expect(json.length).toBeLessThan(1000);
});

// Graph: getSchedule feeds `schedule`, and the three response endpoints send the reply.
function graphFetch(replies: Array<{ status?: number; json?: unknown }>) {
  const calls: Array<{ method: string; url: string; body?: string }> = [];
  let i = 0;
  const fn = (async (input: string | URL | Request, init?: RequestInit) => {
    calls.push({ method: init?.method ?? "GET", url: String(input), ...(typeof init?.body === "string" ? { body: init.body } : {}) });
    const r = replies[Math.min(i, replies.length - 1)]!;
    i += 1;
    const status = r.status ?? 200;
    return new Response(status === 204 ? null : JSON.stringify(r.json ?? {}), { status, headers: { "Content-Type": "application/json" } });
  }) as unknown as typeof fetch;
  return { calls, fn };
}

test("graph: schedule posts getSchedule for the user and returns busy, oof and tentative items as busy intervals", async () => {
  const { calls, fn } = graphFetch([{ json: { value: [{ scheduleId: "sage@example.com", scheduleItems: [
    { status: "busy", start: { dateTime: `${D}T09:00:00.0000000`, timeZone: "UTC" }, end: { dateTime: `${D}T10:00:00.0000000`, timeZone: "UTC" } },
    { status: "free", start: { dateTime: `${D}T11:00:00.0000000`, timeZone: "UTC" }, end: { dateTime: `${D}T12:00:00.0000000`, timeZone: "UTC" } },
    { status: "oof", start: { dateTime: `${D}T13:00:00.0000000`, timeZone: "UTC" }, end: { dateTime: `${D}T14:00:00.0000000`, timeZone: "UTC" } },
  ] }] } }]);
  const session = await openGraphCalendarSession({ tokenSource: async () => "TOKEN", fetch: fn, user: "sage@example.com" });
  const busy = await session.schedule!({ from: D, to: "2026-12-10" });
  expect(calls[0]!.method).toBe("POST");
  expect(calls[0]!.url).toContain("/me/calendar/getSchedule");
  expect(calls[0]!.body).toContain("sage@example.com");
  expect(busy.map((b) => b.start)).toEqual([`${D}T09:00:00.000Z`, `${D}T13:00:00.000Z`]);
  expect(busy.map((b) => b.end)).toEqual([`${D}T10:00:00.000Z`, `${D}T14:00:00.000Z`]);
  const noUser = await openGraphCalendarSession({ tokenSource: async () => "TOKEN", fetch: fn });
  expect(noUser.schedule).toBeUndefined();
});

test("graph: rsvp posts accept, decline or tentativelyAccept with sendResponse and never leaks the token", async () => {
  const { calls, fn } = graphFetch([{ status: 202 }, { status: 202 }, { status: 202 }]);
  const session = await openGraphCalendarSession({ tokenSource: async () => "TOKEN-CANARY", fetch: fn });
  const ref = { calendar: "cal-1", uid: "evt-1" };
  await session.rsvp!(ref, "accept");
  await session.rsvp!(ref, "decline");
  await session.rsvp!(ref, "maybe");
  expect(calls.map((c) => c.url.split("/").pop())).toEqual(["accept", "decline", "tentativelyAccept"]);
  expect(calls.every((c) => c.method === "POST" && c.url.includes("/events/evt-1/"))).toBe(true);
  expect(calls[0]!.body).toContain("\"sendResponse\":true");
  expect(JSON.stringify(calls)).not.toContain("TOKEN-CANARY");
});

/** Run a test body with the hub in another time zone. */
async function inZone(zone: string, body: () => Promise<void> | void): Promise<void> {
  // Restored by name: deleting an unset TZ leaves the process in UTC for every later test file.
  const before = process.env.TZ ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
  process.env.TZ = zone;
  try {
    await body();
  } finally {
    process.env.TZ = before;
  }
}

function scheduleReply(first: Record<string, unknown>) {
  return graphFetch([{ json: { value: [{ scheduleId: "sage@example.com", ...first }] } }]);
}

test("graph schedule: UTC times without a Z are not read as hub-local, and the range is local midnight to local midnight", async () => {
  await inZone("America/New_York", async () => {
    // 14:00-15:00 UTC is 09:00-10:00 in New York.
    const { calls, fn } = scheduleReply({ scheduleItems: [
      { status: "busy", start: { dateTime: `${D}T14:00:00.0000000`, timeZone: "UTC" }, end: { dateTime: `${D}T15:00:00.0000000`, timeZone: "UTC" } },
    ] });
    const session = await openGraphCalendarSession({ tokenSource: async () => "TOKEN", fetch: fn, user: "sage@example.com" });
    expect(await freeSlots(session, { from: D, to: D })).toEqual([{ start: `${D}T08:00`, end: `${D}T09:00` }, { start: `${D}T10:00`, end: `${D}T20:00` }]);
    const body = JSON.parse(calls[0]!.body!) as { startTime: { dateTime: string }; endTime: { dateTime: string } };
    expect(body.startTime.dateTime).toStartWith(`${D}T05:00`);
    expect(body.endTime.dateTime).toStartWith("2026-12-10T05:00");
  });
});

test("graph schedule: a per-schedule error, missing items or an unreadable time fails instead of reading as a free day", async () => {
  for (const first of [
    { error: { responseCode: "ErrorMailRecipientNotFound" }, scheduleItems: [] },
    {},
    { scheduleItems: [{ status: "busy", start: { dateTime: "soon" }, end: { dateTime: `${D}T15:00:00` } }] },
  ]) {
    const { fn } = scheduleReply(first);
    const session = await openGraphCalendarSession({ tokenSource: async () => "TOKEN", fetch: fn, user: "sage@example.com" });
    await expect(freeSlots(session, { from: D, to: D })).rejects.toThrow("failed");
  }
});

test("computeFree: an event whose time cannot be read fails instead of being counted as free", () => {
  expect(() => computeFree([ev("soon", `${D}T10:00:00`)], { from: D, to: D })).toThrow("failed");
  expect(() => computeFree([ev(`${D}T09:00:00`, "")], { from: D, to: D })).toThrow("failed");
  expect(() => computeFree([ev("", "", { allDay: true })], { from: D, to: D })).toThrow("failed");
});

test("freeSlots: the list bounds are local-midnight instants, so the last local evening is read", async () => {
  await inZone("America/New_York", async () => {
    const asked: Array<{ from: string; to: string }> = [];
    const { session } = sessionOf({ list: async (q) => { asked.push(q); return []; } });
    await freeSlots(session, { from: D, to: D });
    expect(asked[0]).toMatchObject({ from: `${D}T05:00:00.000Z`, to: "2026-12-10T05:00:00.000Z" });
  });
});

test("freeSlots: a range that fills the list page is read day by day, and a full day is never called free", async () => {
  const many = (day: string) => Array.from({ length: EVENT_LIMIT }, () => ev(`${day}T09:00:00`, `${day}T09:10:00`));
  const busyFirstDay = sessionOf({
    list: async ({ from, to }) => {
      const whole = Date.parse(to) - Date.parse(from) > 36 * 3_600_000;
      if (whole) return many(D);
      return from.startsWith("2026-12-10") ? [ev("2026-12-10T08:00:00", "2026-12-10T20:00:00")] : [ev(`${D}T09:00:00`, `${D}T10:00:00`)];
    },
  });
  expect(await freeSlots(busyFirstDay.session, { from: D, to: "2026-12-10" })).toEqual([{ start: `${D}T08:00`, end: `${D}T09:00` }, { start: `${D}T10:00`, end: `${D}T20:00` }]);
  const full = sessionOf({ list: async () => many(D) });
  await expect(freeSlots(full.session, { from: D, to: D })).rejects.toThrow("failed");
});

test("computeFree: an all-day event blocks its own day on a hub east of UTC, from either adapter's form", async () => {
  await inZone("Europe/Berlin", () => {
    const caldav = ev("2026-12-08T23:00:00.000Z", "2026-12-09T23:00:00.000Z", { allDay: true });
    const graph = ev("2026-12-09T00:00:00.000Z", "2026-12-10T00:00:00.000Z", { allDay: true });
    for (const event of [caldav, graph]) {
      expect(computeFree([event], { from: D, to: D })).toEqual([]);
      expect(computeFree([event], { from: "2026-12-08", to: "2026-12-08" })).toHaveLength(1);
    }
  });
});

test("graph schedule: an unknown or new status counts as busy, only free is free", async () => {
  const item = (status: string, from: string, to: string) => ({ status, start: { dateTime: `${D}T${from}:00` }, end: { dateTime: `${D}T${to}:00` } });
  await inZone("UTC", async () => {
    const { fn } = scheduleReply({ scheduleItems: [item("unknown", "09:00", "10:00"), item("somethingNew", "11:00", "12:00"), item("free", "13:00", "14:00")] });
    const session = await openGraphCalendarSession({ tokenSource: async () => "TOKEN", fetch: fn, user: "sage@example.com" });
    expect(await freeSlots(session, { from: D, to: D })).toEqual([{ start: `${D}T08:00`, end: `${D}T09:00` }, { start: `${D}T10:00`, end: `${D}T11:00` }, { start: `${D}T12:00`, end: `${D}T20:00` }]);
  });
});
