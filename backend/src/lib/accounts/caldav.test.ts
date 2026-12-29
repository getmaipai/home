import { describe, expect, test } from "bun:test";

import { CalendarError, EVENT_LIMIT } from "./calendarSession";
import {
  CaldavPreset,
  DavCalendarLike,
  DavClientLike,
  DavObjectLike,
  isReadOnly,
  openCaldavSession,
} from "./caldav";

const CREDS = { user: "sage@example.com", secret: "secret-xyz" };
const PRESET: CaldavPreset = { serverUrl: "https://caldav.example.com" };

function veventBlock(opts: {
  uid: string;
  start: string;
  end: string;
  summary?: string;
  rrule?: string;
}): string {
  const lines = [
    "BEGIN:VEVENT",
    `UID:${opts.uid}`,
    "DTSTAMP:20260101T000000Z",
    `DTSTART:${opts.start}`,
    `DTEND:${opts.end}`,
    `SUMMARY:${opts.summary ?? "Event"}`,
    "END:VEVENT",
  ];
  if (opts.rrule) lines.splice(5, 0, `RRULE:${opts.rrule}`);
  return lines.join("\r\n");
}

function ics(events: string[]): string {
  return ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//test//test//EN", ...events, "END:VCALENDAR"].join(
    "\r\n",
  );
}

interface FakeOptions {
  calendars?: DavCalendarLike[];
  objectsByCalendar?: Record<string, DavObjectLike[]>;
  loginError?: unknown;
}

function fakeClient(opts: FakeOptions): DavClientLike {
  const calendars = opts.calendars ?? [{ url: "https://caldav.example.com/cal/1/" }];
  return {
    async login() {
      if (opts.loginError) throw opts.loginError;
    },
    async fetchCalendars() {
      return calendars;
    },
    async fetchCalendarObjects(p: { calendar: DavCalendarLike }) {
      return opts.objectsByCalendar?.[p.calendar.url] ?? [];
    },
  };
}

describe("caldav adapter", () => {
  test("a weekly event expands in range", async () => {
    const cal: DavCalendarLike = { url: "https://caldav.example.com/work/" };
    const session = await openCaldavSession(CREDS, PRESET, {
      createClient: () =>
        fakeClient({
          calendars: [cal],
          objectsByCalendar: {
            [cal.url]: [
              {
                url: `${cal.url}standup.ics`,
                data: ics([
                  veventBlock({
                    uid: "standup",
                    start: "20260105T100000Z",
                    end: "20260105T110000Z",
                    summary: "Standup",
                    rrule: "FREQ=WEEKLY",
                  }),
                ]),
              },
            ],
          },
        }),
    });
    const events = await session.list({ from: "2026-01-01T00:00:00Z", to: "2026-01-29T00:00:00Z" });
    expect(events.length).toBe(4);
    expect(events.map((e) => e.id)).toEqual(["e1", "e2", "e3", "e4"]);
    expect(events.map((e) => e.start)).toEqual([
      "2026-01-05T10:00:00.000Z",
      "2026-01-12T10:00:00.000Z",
      "2026-01-19T10:00:00.000Z",
      "2026-01-26T10:00:00.000Z",
    ]);
    // Duration preserved: one hour each.
    for (const ev of events) {
      expect(new Date(ev.end).getTime() - new Date(ev.start).getTime()).toBe(60 * 60 * 1000);
    }
    // Every row carries the real uid so a tool can map a short id to a CalendarEventRef.
    for (const ev of events) {
      const ref = { calendar: ev.calendar, uid: ev.uid ?? "" };
      expect(ref.uid).toBe("standup");
    }
  });

  test("a subscribed calendar is read-only", async () => {
    const subscribed: DavCalendarLike = {
      url: "https://caldav.example.com/sub/",
      displayName: "Holidays",
      resourcetype: ["collection", "subscribed"],
    };
    const normal: DavCalendarLike = {
      url: "https://caldav.example.com/personal/",
      displayName: "Personal",
      resourcetype: ["collection"],
    };
    const objectFor = (cal: DavCalendarLike): DavObjectLike => ({
      url: `${cal.url}one.ics`,
      data: ics([veventBlock({ uid: "one", start: "20260107T090000Z", end: "20260107T093000Z" })]),
    });
    const session = await openCaldavSession(CREDS, PRESET, {
      createClient: () =>
        fakeClient({
          calendars: [subscribed, normal],
          objectsByCalendar: {
            [subscribed.url]: [objectFor(subscribed)],
            [normal.url]: [objectFor(normal)],
          },
        }),
    });
    const cals = await session.calendars();
    expect(cals[0]).toEqual({ id: subscribed.url, name: "Holidays", readOnly: true });
    expect(cals[1]).toEqual({ id: normal.url, name: "Personal", readOnly: false });
    expect(isReadOnly(subscribed)).toBe(true);
    expect(isReadOnly(normal)).toBe(false);
    const events = await session.list({ from: "2026-01-01T00:00:00Z", to: "2026-02-01T00:00:00Z" });
    const subEvents = events.filter((e) => e.calendar === subscribed.url);
    const normEvents = events.filter((e) => e.calendar === normal.url);
    expect(subEvents.length).toBe(1);
    expect(subEvents[0]?.readOnly).toBe(true);
    expect(normEvents.length).toBe(1);
    expect(normEvents[0]?.readOnly).toBe(false);
  });

  test("at most 20 events", async () => {
    const cal: DavCalendarLike = { url: "https://caldav.example.com/busy/" };
    const blocks: string[] = [];
    // 30 single events on 2026-02 days, added out of order to prove sorting.
    for (let i = 0; i < 30; i++) {
      const day = String(((i * 7) % 30) + 1).padStart(2, "0");
      blocks.push(
        veventBlock({ uid: `ev-${i}`, start: `202602${day}T080000Z`, end: `202602${day}T083000Z` }),
      );
    }
    const session = await openCaldavSession(CREDS, PRESET, {
      createClient: () =>
        fakeClient({
          calendars: [cal],
          objectsByCalendar: { [cal.url]: [{ url: `${cal.url}busy.ics`, data: ics(blocks) }] },
        }),
    });
    const events = await session.list({ from: "2026-02-01T00:00:00Z", to: "2026-03-01T00:00:00Z" });
    expect(EVENT_LIMIT).toBe(20);
    expect(events.length).toBe(20);
    const starts = events.map((e) => e.start);
    expect([...starts].sort()).toEqual(starts);
  });

  test("a login error is not_connected without server text", async () => {
    const session = await openCaldavSession(CREDS, PRESET, {
      createClient: () =>
        fakeClient({ loginError: { status: 401, message: "401 server says no secret-xyz" } }),
    });
    let caught: unknown;
    try {
      await session.calendars();
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(CalendarError);
    const cerr = caught as CalendarError;
    expect(cerr.kind).toBe("not_connected");
    expect(cerr.message).toBe("not_connected");
    expect(cerr.message).not.toInclude("server says no");
    expect(cerr.message).not.toInclude("secret-xyz");
  });

  test("a timeout is timed_out", async () => {
    const session = await openCaldavSession(CREDS, PRESET, {
      createClient: () => fakeClient({ loginError: { code: "ETIMEDOUT", message: "connect ETIMEDOUT" } }),
    });
    let caught: unknown;
    try {
      await session.list({ from: "2026-01-01T00:00:00Z", to: "2026-02-01T00:00:00Z" });
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(CalendarError);
    expect((caught as CalendarError).kind).toBe("timed_out");
  });

  test("an unknown failure is failed", async () => {
    const session = await openCaldavSession(CREDS, PRESET, {
      createClient: () => fakeClient({ loginError: { message: "something odd happened" } }),
    });
    let caught: unknown;
    try {
      await session.list({ from: "2026-01-01T00:00:00Z", to: "2026-02-01T00:00:00Z" });
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(CalendarError);
    expect((caught as CalendarError).kind).toBe("failed");
  });
});

describe("caldav strict reads (free/busy)", () => {
  const cal: DavCalendarLike = { url: "https://caldav.example.com/work/" };
  const RANGE = { from: "2026-12-01T00:00:00Z", to: "2026-12-10T00:00:00Z" };
  const open = (objects: DavObjectLike[], calendars: DavCalendarLike[] = [cal]) =>
    openCaldavSession(CREDS, PRESET, { createClient: () => fakeClient({ calendars, objectsByCalendar: { [cal.url]: objects } }) });
  const object = (data: unknown): DavObjectLike => ({ url: `${cal.url}a.ics`, data });
  const override = (recurrenceId: string, start: string, end: string, extra: string[] = []) =>
    ["BEGIN:VEVENT", "UID:series", `RECURRENCE-ID${recurrenceId}`, `DTSTART:${start}`, `DTEND:${end}`, ...extra, "END:VEVENT"].join("\r\n");
  const starts = async (objects: DavObjectLike[]) => (await (await open(objects)).list({ ...RANGE, strict: true })).map((e) => e.start);

  test("an object with no text fails a strict read and is skipped by a plain one", async () => {
    const session = await open([object(undefined)]);
    expect(await session.list(RANGE)).toEqual([]);
    await expect(session.list({ ...RANGE, strict: true })).rejects.toThrow("failed");
  });

  test("an account that lists no calendars fails a strict read", async () => {
    const session = await open([], []);
    await expect(session.list({ ...RANGE, strict: true })).rejects.toThrow("failed");
  });

  test("a moved occurrence is read at its new time, also when moved in from outside the range or with no master", async () => {
    const master = veventBlock({ uid: "series", start: "20261202T090000Z", end: "20261202T100000Z", rrule: "FREQ=DAILY;COUNT=3" });
    expect(await starts([object(ics([master, override(":20261203T090000Z", "20261203T150000Z", "20261203T160000Z")]))]))
      .toEqual(["2026-12-02T09:00:00.000Z", "2026-12-03T15:00:00.000Z", "2026-12-04T09:00:00.000Z"]);
    const later = veventBlock({ uid: "series", start: "20261220T090000Z", end: "20261220T100000Z", rrule: "FREQ=WEEKLY;COUNT=3" });
    expect(await starts([object(ics([later, override(":20261220T090000Z", "20261205T090000Z", "20261205T100000Z")]))]))
      .toEqual(["2026-12-05T09:00:00.000Z"]);
    expect(await starts([object(ics([override(":20261206T090000Z", "20261206T110000Z", "20261206T120000Z")]))]))
      .toEqual(["2026-12-06T11:00:00.000Z"]);
  });

  test("a long-running series is read in the range, and one too long to walk fails a strict read", async () => {
    const daily = veventBlock({ uid: "old", start: "20240101T090000Z", end: "20240101T100000Z", rrule: "FREQ=DAILY" });
    expect((await starts([object(ics([daily]))])).length).toBe(9);
    const minutely = veventBlock({ uid: "tick", start: "20260101T090000Z", end: "20260101T090030Z", rrule: "FREQ=MINUTELY" });
    await expect(starts([object(ics([minutely]))])).rejects.toThrow("failed");
  });

  test("a time zone or a this-and-future change that cannot be read fails a strict read", async () => {
    const zoned = ["BEGIN:VEVENT", "UID:z", "DTSTART;TZID=Nowhere/Zone:20261202T090000", "DTEND;TZID=Nowhere/Zone:20261202T100000", "END:VEVENT"].join("\r\n");
    await expect(starts([object(ics([zoned]))])).rejects.toThrow("failed");
    const master = veventBlock({ uid: "series", start: "20261202T090000Z", end: "20261202T100000Z", rrule: "FREQ=DAILY;COUNT=3" });
    await expect(starts([object(ics([master, override(";RANGE=THISANDFUTURE:20261203T090000Z", "20261203T150000Z", "20261203T160000Z")]))])).rejects.toThrow("failed");
  });
});

test("a strict read asks tsdav for every object, not only names ending .ics", async () => {
  const filters: Array<((url: string) => boolean) | undefined> = [];
  const client: DavClientLike = { ...fakeClient({}), fetchCalendarObjects: async (p) => { filters.push(p.urlFilter); return []; } };
  const session = await openCaldavSession(CREDS, PRESET, { createClient: () => client });
  await session.list({ from: "2026-12-01T00:00:00Z", to: "2026-12-02T00:00:00Z", strict: true });
  expect(filters[0]!("https://caldav.example.com/cal/1/abc123")).toBe(true);
});

test("an all-day event is a bare date, even on a hub east of UTC", async () => {
  const before = process.env.TZ;
  process.env.TZ = "Europe/Berlin";
  try {
    const cal: DavCalendarLike = { url: "https://caldav.example.com/home/" };
    const data = ics([veventBlock({ uid: "h", start: "20260302", end: "20260303" }).replace("DTSTART:", "DTSTART;VALUE=DATE:").replace("DTEND:", "DTEND;VALUE=DATE:")]);
    const session = await openCaldavSession(CREDS, PRESET, { createClient: () => fakeClient({ calendars: [cal], objectsByCalendar: { [cal.url]: [{ url: `${cal.url}h.ics`, data }] } }) });
    const [row] = await session.list({ from: "2026-03-01T00:00:00Z", to: "2026-03-05T00:00:00Z" });
    expect([row!.start, row!.end, row!.allDay]).toEqual(["2026-03-02", "2026-03-03", true]);
  } finally {
    if (before === undefined) delete process.env.TZ;
    else process.env.TZ = before;
  }
});
