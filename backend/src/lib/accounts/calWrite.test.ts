import { describe, expect, test } from "bun:test";

import { db } from "@/db";
import { people, toolAudit, toolUndo } from "@/db/schema";
import { and, eq } from "drizzle-orm";
import { resetDb } from "../../../tests/reset-db";

import { CalendarError, CalendarEventInput, CalendarEventRef, CalendarFailureKind } from "./calendarSession";
import {
  CaldavPreset,
  DavCalendarLike,
  DavClientLike,
  DavObjectLike,
  DavWriteResponseLike,
  openCaldavSession,
} from "./caldav";

const CREDS = { user: "sage@example.com", secret: "secret-xyz" };
const PRESET: CaldavPreset = { serverUrl: "https://caldav.example.com" };

const PERSONAL: DavCalendarLike = { url: "https://caldav.example.com/personal/" };
const SUBSCRIBED: DavCalendarLike = {
  url: "https://caldav.example.com/sub/",
  displayName: "Holidays",
  resourcetype: ["collection", "subscribed"],
};

interface RecordedCall {
  op: "create" | "update" | "delete";
  url: string;
  filename?: string;
  data?: string;
  headers: Record<string, string>;
}

interface Stored {
  url: string;
  data: string;
  etag?: string;
}

interface FakeSetup {
  calendars?: DavCalendarLike[];
  /** calendar url -> seeded objects. */
  seeded?: Record<string, { ics: string; etag: string }[]>;
  /** when set, every update resolves non-ok with this status and changes nothing. */
  failUpdateWith?: { ok: boolean; status: number };
}

function fakeWriter(setup: FakeSetup) {
  const calendars = setup.calendars ?? [PERSONAL];
  const store = new Map<string, Stored[]>();
  for (const cal of calendars) store.set(cal.url, []);
  for (const [calUrl, objs] of Object.entries(setup.seeded ?? {})) {
    const list = store.get(calUrl) ?? [];
    for (const o of objs) list.push({ url: `${calUrl}${o.etag}.ics`, data: o.ics, etag: o.etag });
    store.set(calUrl, list);
  }
  const calls: RecordedCall[] = [];
  let seq = 0;
  const nextEtag = (): string => `etag-${++seq}`;
  const ok = (status: number, etag?: string): DavWriteResponseLike => ({
    ok: true,
    status,
    ...(etag !== undefined
      ? { headers: { get: (n: string) => (n.toLowerCase() === "etag" ? etag : null) } }
      : {}),
  });
  const findStored = (url: string): { cal: string; obj: Stored } | undefined => {
    for (const [cal, objs] of store) {
      const obj = objs.find((o) => o.url === url);
      if (obj) return { cal, obj };
    }
    return undefined;
  };

  const client: DavClientLike = {
    async login() {},
    async fetchCalendars() {
      return calendars;
    },
    async fetchCalendarObjects(p: { calendar: DavCalendarLike }): Promise<DavObjectLike[]> {
      return (store.get(p.calendar.url) ?? []).map((o) => ({ url: o.url, data: o.data, etag: o.etag }));
    },
    async createCalendarObject(p: {
      calendar: DavCalendarLike;
      iCalString: string;
      filename: string;
      headers?: Record<string, string>;
    }) {
      const url = `${p.calendar.url}${p.filename}`;
      const headers = p.headers ?? {};
      calls.push({ op: "create", url, filename: p.filename, data: p.iCalString, headers });
      const etag = nextEtag();
      store.set(p.calendar.url, [...(store.get(p.calendar.url) ?? []), { url, data: p.iCalString, etag }]);
      return ok(201, etag);
    },
    async updateCalendarObject(p: {
      calendarObject: { url: string; data?: unknown; etag?: string };
      headers?: Record<string, string>;
    }) {
      const headers = p.headers ?? {};
      const data = typeof p.calendarObject.data === "string" ? p.calendarObject.data : undefined;
      calls.push({ op: "update", url: p.calendarObject.url, data, headers });
      if (setup.failUpdateWith) return { ok: false, status: setup.failUpdateWith.status };
      const found = findStored(p.calendarObject.url);
      if (!found) return { ok: false, status: 404 };
      const ifMatch = headers["If-Match"];
      if (ifMatch !== undefined && found.obj.etag !== ifMatch) return { ok: false, status: 412 };
      const etag = nextEtag();
      found.obj.data = data ?? found.obj.data;
      found.obj.etag = etag;
      return ok(200, etag);
    },
    async deleteCalendarObject(p: {
      calendarObject: { url: string; data?: unknown; etag?: string };
      headers?: Record<string, string>;
    }) {
      const headers = p.headers ?? {};
      calls.push({ op: "delete", url: p.calendarObject.url, headers });
      const found = findStored(p.calendarObject.url);
      if (!found) return { ok: false, status: 404 };
      const ifMatch = headers["If-Match"];
      if (ifMatch !== undefined && found.obj.etag !== ifMatch) return { ok: false, status: 412 };
      store.set(found.cal, (store.get(found.cal) ?? []).filter((o) => o.url !== found.obj.url));
      return ok(204);
    },
  };
  return { client, calls, store };
}

function seedIcs(uid: string, summary: string, extraLines: string[] = []): string {
  const lines = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//test//test//EN",
    "BEGIN:VEVENT",
    `UID:${uid}`,
    "DTSTAMP:20260101T000000Z",
    "DTSTART:20260301T100000Z",
    "DTEND:20260301T110000Z",
    `SUMMARY:${summary}`,
    ...extraLines,
    "END:VEVENT",
    "END:VCALENDAR",
  ];
  return `${lines.join("\r\n")}\r\n`;
}

async function openWith(fake: { client: DavClientLike }) {
  return openCaldavSession(CREDS, PRESET, { createClient: () => fake.client });
}

async function expectKind(fn: () => Promise<unknown>, kind: CalendarFailureKind): Promise<void> {
  let caught: unknown;
  try {
    await fn();
  } catch (err) {
    caught = err;
  }
  expect(caught).toBeInstanceOf(CalendarError);
  expect((caught as CalendarError).kind).toBe(kind);
  expect((caught as CalendarError).message).toBe(kind);
}

const NEW_EVENT: CalendarEventInput = {
  calendar: PERSONAL.url,
  title: "Dentist",
  start: "2026-03-02T09:00:00Z",
  end: "2026-03-02T10:00:00Z",
  allDay: false,
};

describe("caldav writes", () => {
  test("add sends If-None-Match star", async () => {
    const fake = fakeWriter({});
    const session = await openWith(fake);
    const result = await session.add(NEW_EVENT);
    const creates = fake.calls.filter((c) => c.op === "create");
    expect(creates.length).toBe(1);
    const create = creates[0]!;
    expect(create.headers["If-None-Match"]).toBe("*");
    expect(create.filename?.endsWith(".ics")).toBe(true);
    expect(create.data).toInclude("Dentist");
    expect(create.data).toInclude(`UID:${result.ref.uid}`);
    expect(result.ref.calendar).toBe(PERSONAL.url);
    expect(result.undo).toEqual({ kind: "delete_created", calendar: PERSONAL.url, uid: result.ref.uid });
  });

  test("change sends If-Match and keeps an unknown X- property", async () => {
    const ics = seedIcs("evt-1", "Old title", [
      "X-MAIPAI-NOTE:keep me",
      "BEGIN:VALARM",
      "ACTION:DISPLAY",
      "DESCRIPTION:reminder",
      "TRIGGER:-PT15M",
      "END:VALARM",
    ]);
    const fake = fakeWriter({ seeded: { [PERSONAL.url]: [{ ics, etag: "seed-etag-1" }] } });
    const session = await openWith(fake);
    const ref: CalendarEventRef = { calendar: PERSONAL.url, uid: "evt-1" };
    const result = await session.change(ref, { title: "New title" });
    const updates = fake.calls.filter((c) => c.op === "update");
    expect(updates.length).toBe(1);
    expect(updates[0]!.headers["If-Match"]).toBe("seed-etag-1");
    const newData = updates[0]!.data ?? "";
    expect(newData).toInclude("New title");
    expect(newData).toInclude("X-MAIPAI-NOTE:keep me");
    expect(newData).toInclude("BEGIN:VALARM");
    expect(result.undo.kind).toBe("restore_previous");
    expect(result.undo.ics).toBe(ics);
  });

  test("an event with guests is refused", async () => {
    const ics = seedIcs("evt-guest", "Standup", ["ATTENDEE:mailto:guest@example.com"]);
    const fake = fakeWriter({ seeded: { [PERSONAL.url]: [{ ics, etag: "seed-etag-1" }] } });
    const session = await openWith(fake);
    const ref: CalendarEventRef = { calendar: PERSONAL.url, uid: "evt-guest" };
    await expectKind(() => session.change(ref, { title: "Moved" }), "has_guests");
    await expectKind(() => session.remove(ref), "has_guests");
    expect(fake.calls.filter((c) => c.op === "update" || c.op === "delete").length).toBe(0);
  });

  test("add on a read-only calendar is refused", async () => {
    const fake = fakeWriter({ calendars: [PERSONAL, SUBSCRIBED] });
    const session = await openWith(fake);
    await expectKind(() => session.add({ ...NEW_EVENT, calendar: SUBSCRIBED.url }), "read_only");
    expect(fake.calls.length).toBe(0);
  });

  test("remove then applyUndo restores the event", async () => {
    const ics = seedIcs("evt-2", "Review");
    const fake = fakeWriter({ seeded: { [PERSONAL.url]: [{ ics, etag: "seed-etag-2" }] } });
    const session = await openWith(fake);
    const ref: CalendarEventRef = { calendar: PERSONAL.url, uid: "evt-2" };
    const result = await session.remove(ref);
    const deletes = fake.calls.filter((c) => c.op === "delete");
    expect(deletes.length).toBe(1);
    expect(deletes[0]!.headers["If-Match"]).toBe("seed-etag-2");
    expect((fake.store.get(PERSONAL.url) ?? []).length).toBe(0);
    expect(result.undo.kind).toBe("recreate_deleted");
    await session.applyUndo(result.undo);
    const creates = fake.calls.filter((c) => c.op === "create");
    expect(creates.length).toBe(1);
    expect(creates[0]!.headers["If-None-Match"]).toBe("*");
    const stored = fake.store.get(PERSONAL.url) ?? [];
    expect(stored.length).toBe(1);
    expect(stored[0]!.data).toInclude("UID:evt-2");
  });

  test("a 412 is a conflict", async () => {
    const ics = seedIcs("evt-3", "Focus block");
    const fake = fakeWriter({
      seeded: { [PERSONAL.url]: [{ ics, etag: "seed-etag-3" }] },
      failUpdateWith: { ok: false, status: 412 },
    });
    const session = await openWith(fake);
    const ref: CalendarEventRef = { calendar: PERSONAL.url, uid: "evt-3" };
    await expectKind(() => session.change(ref, { title: "Renamed" }), "conflict");
  });
});

/* CAL-WRITE-01 (part B): policy, undo and audit in calWrite.ts. */

import { decideCalendarWrite, performCalendarWrite, undoCalendar } from "./calWrite";

resetDb();

function addPerson(id: string, role: "adult" | "child") {
  const now = new Date().toISOString();
  db.insert(people).values({ id, displayName: id, role, avatarSeed: id, source: "local", createdAt: now, updatedAt: now, hlc: "1:0:test" }).run();
  return { id, role, band: role } as const;
}

const ADULT = addPerson("person-adult0001", "adult");
const CHILD = addPerson("person-child0001", "child");
const CLEAN: readonly { source: string }[] = [];
const TAINTED: readonly { source: string }[] = [{ source: "account" }];

type PerformArgs = Parameters<typeof performCalendarWrite>[0];
function writeBase(over: Partial<PerformArgs>): PerformArgs {
  return {
    personId: ADULT.id,
    band: "adult",
    stepId: "step-1",
    shared: false,
    hasGuests: false,
    actor: ADULT,
    context: CLEAN,
    mode: "do",
    ...over,
  } as PerformArgs;
}

describe("calendar write policy", () => {
  test("an own-calendar add in an untainted run does it", async () => {
    const fake = fakeWriter({});
    const session = await openWith(fake);
    const decision = decideCalendarWrite({ op: "add", shared: false, hasGuests: false, actor: ADULT, context: CLEAN, mode: "do" });
    expect(decision).toMatchObject({ decision: "do", effect: "write_own" });
    const result = await performCalendarWrite(writeBase({ session, op: { kind: "add", input: NEW_EVENT } }));
    expect(result).toMatchObject({ status: "done", effect: "write_own" });
    if (result.status !== "done") throw new Error("unreachable");
    const undoRow = db.select().from(toolUndo).where(eq(toolUndo.id, result.undoId)).get();
    expect(undoRow?.tool).toBe("calendar");
    expect(undoRow?.action).toBe("add");
    expect(undoRow?.inverseJson).toInclude("calendar_undo");
    const rows = db.select().from(toolAudit).where(eq(toolAudit.personId, ADULT.id)).all();
    expect(rows.length).toBeGreaterThan(0);
    // No argument text in any column: the event title never reaches the audit trail.
    for (const row of rows) {
      for (const value of Object.values(row)) {
        expect(String(value ?? "")).not.toInclude("Dentist");
      }
    }
    expect(rows.some((r) => r.tool === "calendar" && r.decision === "intent")).toBe(true);
    expect(rows.some((r) => r.tool === "calendar" && r.decision === "result")).toBe(true);
  });

  test("a tainted run asks", async () => {
    const fake = fakeWriter({});
    const session = await openWith(fake);
    const result = await performCalendarWrite(writeBase({ session, op: { kind: "add", input: NEW_EVENT }, context: TAINTED }));
    expect(result).toMatchObject({ status: "needs_approval", effect: "write_own" });
    if (result.status !== "needs_approval") throw new Error("unreachable");
    expect(result.preview).toMatchObject({
      kind: "add", calendar: PERSONAL.url, title: "Dentist",
      start: "2026-03-02T09:00:00Z", end: "2026-03-02T10:00:00Z", allDay: false,
    });
    expect(fake.calls.filter((c) => c.op === "create").length).toBe(0);
    const asked = db.select().from(toolAudit).where(and(eq(toolAudit.personId, ADULT.id), eq(toolAudit.decision, "ask"))).all();
    expect(asked.length).toBeGreaterThan(0);
    const done = await performCalendarWrite(writeBase({ session, op: { kind: "add", input: NEW_EVENT }, context: TAINTED, approved: true }));
    expect(done.status).toBe("done");
    expect(fake.calls.filter((c) => c.op === "create").length).toBe(1);
  });

  test("a shared calendar write is never for a minor", () => {
    expect(decideCalendarWrite({ op: "change", shared: true, hasGuests: false, actor: CHILD, context: CLEAN, mode: "do" }))
      .toMatchObject({ decision: "never", effect: "write_shared" });
  });

  test("asks like own for an adult in a tainted run", () => {
    const shared = decideCalendarWrite({ op: "add", shared: true, hasGuests: false, actor: ADULT, context: TAINTED, mode: "do" });
    const own = decideCalendarWrite({ op: "add", shared: false, hasGuests: false, actor: ADULT, context: TAINTED, mode: "do" });
    expect(shared.decision).toBe("ask");
    expect(own.decision).toBe("ask");
    expect(shared.effect).toBe("write_shared");
  });

  test("an event with guests is refused", async () => {
    const ics = seedIcs("evt-guest2", "Standup", ["ATTENDEE:mailto:guest@example.com"]);
    const fake = fakeWriter({ seeded: { [PERSONAL.url]: [{ ics, etag: "seed-etag-g" }] } });
    const session = await openWith(fake);
    const ref: CalendarEventRef = { calendar: PERSONAL.url, uid: "evt-guest2" };
    const result = await performCalendarWrite(writeBase({ session, op: { kind: "change", ref, patch: { title: "Moved" } }, hasGuests: true }));
    expect(result).toMatchObject({ status: "refused", effect: "send" });
    expect(fake.calls.filter((c) => c.op === "update").length).toBe(0);
  });

  test("remove asks, shows the event, and undo restores", async () => {
    const ics = seedIcs("evt-9", "Review");
    const fake = fakeWriter({ seeded: { [PERSONAL.url]: [{ ics, etag: "seed-etag-9" }] } });
    const session = await openWith(fake);
    const ref: CalendarEventRef = { calendar: PERSONAL.url, uid: "evt-9" };
    // A remove is never weaker than ask, even in an untainted do run.
    const asked = await performCalendarWrite(writeBase({ session, op: { kind: "remove", ref } }));
    expect(asked).toMatchObject({ status: "needs_approval", effect: "destructive" });
    if (asked.status !== "needs_approval") throw new Error("unreachable");
    expect(asked.preview).toEqual({ kind: "remove", ref });
    expect(fake.calls.filter((c) => c.op === "delete").length).toBe(0);
    const done = await performCalendarWrite(writeBase({ session, op: { kind: "remove", ref }, approved: true }));
    expect(done.status).toBe("done");
    if (done.status !== "done") throw new Error("unreachable");
    expect(fake.calls.filter((c) => c.op === "delete").length).toBe(1);
    const undone = await undoCalendar({ session, personId: ADULT.id, undoId: done.undoId });
    expect(undone).toEqual({ ok: true });
    const creates = fake.calls.filter((c) => c.op === "create");
    expect(creates.length).toBe(1);
    expect(creates[0]!.headers["If-None-Match"]).toBe("*");
    expect((fake.store.get(PERSONAL.url) ?? []).some((o) => o.data.includes("UID:evt-9"))).toBe(true);
    const again = await undoCalendar({ session, personId: ADULT.id, undoId: done.undoId });
    expect(again).toMatchObject({ ok: false, status: 409 });
  });
});
