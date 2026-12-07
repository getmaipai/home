import { describe, expect, test } from "bun:test";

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
