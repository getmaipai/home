import { expect, test } from "bun:test";

import { CalendarError, EVENT_LIMIT } from "./calendarSession";
import type { CalendarFailureKind } from "./calendarSession";
import type { TokenSource } from "./mailSession";
import { GRAPH_HOST, graphCalendarScopes, openGraphCalendarSession } from "./graphCal";

const BASE = "https://graph.microsoft.com/v1.0";
const TOKEN = "secret-access-token-9f3a";

interface Recorded {
  method: string;
  url: string;
  headers: Record<string, string>;
  body?: string;
}

interface FakeReply {
  status?: number;
  json?: unknown;
}

/** A fake Graph: injected fetch that records every request and replays replies in order. */
function makeFetch(replies: FakeReply[]) {
  const calls: Recorded[] = [];
  let index = 0;
  const fn = async (input: string | Request | URL, init?: RequestInit): Promise<Response> => {
    const url = typeof input === "string" ? input : input.toString();
    const headers: Record<string, string> = {};
    new Headers(init?.headers ?? {}).forEach((v, k) => {
      headers[k.toLowerCase()] = v;
    });
    calls.push({
      method: init?.method ?? "GET",
      url,
      headers,
      ...(typeof init?.body === "string" ? { body: init.body } : {}),
    });
    const reply = replies[index] ?? replies[replies.length - 1];
    index++;
    const status = reply?.status ?? 200;
    const text = reply?.json === undefined ? "{}" : JSON.stringify(reply.json);
    return new Response(status === 204 ? null : text, {
      status,
      headers: { "Content-Type": "application/json" },
    });
  };
  return { calls, fn: fn as unknown as typeof fetch };
}

function token(): TokenSource {
  return async () => TOKEN;
}

function eventJson(over: Record<string, unknown> = {}) {
  return {
    id: "evt-1",
    subject: "Standup",
    start: { dateTime: "2026-03-02T09:00:00.000Z", timeZone: "UTC" },
    end: { dateTime: "2026-03-02T09:30:00.000Z", timeZone: "UTC" },
    isAllDay: false,
    ...over,
  };
}

test("calendars maps id, name and readOnly from canEdit", async () => {
  const { calls, fn } = makeFetch([
    {
      json: {
        value: [
          { id: "cal-1", name: "Work", canEdit: true },
          { id: "cal-2", name: "Subscribed", canEdit: false },
        ],
      },
    },
  ]);
  const session = await openGraphCalendarSession({ tokenSource: token(), fetch: fn });
  const cals = await session.calendars();
  expect(cals).toEqual([
    { id: "cal-1", name: "Work", readOnly: false },
    { id: "cal-2", name: "Subscribed", readOnly: true },
  ]);
  expect(calls[0]!.url).toBe(`${BASE}/me/calendars`);
});

test("list hits calendarView with range, $top=20 and orderby; maps ids e1.. sorted by start", async () => {
  const { calls, fn } = makeFetch([
    {
      json: {
        value: [
          eventJson({ id: "evt-b", subject: "Later", start: { dateTime: "2026-03-02T10:00:00.000Z", timeZone: "UTC" }, end: { dateTime: "2026-03-02T10:30:00.000Z", timeZone: "UTC" } }),
          eventJson({ id: "evt-a", subject: "Earlier", start: { dateTime: "2026-03-02T08:00:00.000Z", timeZone: "UTC" }, end: { dateTime: "2026-03-02T08:15:00.000Z", timeZone: "UTC" }, location: { displayName: "Room 7" } }),
        ],
      },
    },
  ]);
  const session = await openGraphCalendarSession({ tokenSource: token(), fetch: fn });
  const rows = await session.list({ from: "2026-03-02T00:00:00.000Z", to: "2026-03-03T00:00:00.000Z", calendar: "cal 1" });
  const url = new URL(calls[0]!.url);
  expect(url.pathname).toBe("/v1.0/me/calendars/cal%201/calendarView");
  expect(url.searchParams.get("startDateTime")).toBe("2026-03-02T00:00:00.000Z");
  expect(url.searchParams.get("endDateTime")).toBe("2026-03-03T00:00:00.000Z");
  expect(url.searchParams.get("$top")).toBe("20");
  expect(url.searchParams.get("$orderby")).toBe("start/dateTime");
  expect(rows.map((r) => r.id)).toEqual(["e1", "e2"]);
  expect(rows[0]!.title).toBe("Earlier");
  expect(rows[0]!.location).toBe("Room 7");
  expect(rows[0]!.calendar).toBe("cal 1");
  expect(rows[0]!.start).toBe("2026-03-02T08:00:00.000Z");
  expect(rows[1]!.title).toBe("Later");
  expect(rows.every((r) => r.readOnly === false)).toBe(true);
  // The Graph id is the ref uid, so short ids round-trip back to change/remove.
  expect(rows.map((r) => ({ calendar: r.calendar, uid: r.uid }))).toEqual([
    { calendar: "cal 1", uid: "evt-a" },
    { calendar: "cal 1", uid: "evt-b" },
  ]);
});

test("list without a calendar uses /me/calendarView and caps at EVENT_LIMIT", async () => {
  const many = Array.from({ length: EVENT_LIMIT + 5 }, (_, i) =>
    eventJson({ id: `x${i}`, start: { dateTime: `2026-03-02T0${i % 10}:00:00.000Z`, timeZone: "UTC" } }),
  );
  const { calls, fn } = makeFetch([{ json: { value: many } }]);
  const session = await openGraphCalendarSession({ tokenSource: token(), fetch: fn });
  const rows = await session.list({ from: "2026-03-02T00:00:00.000Z", to: "2026-03-03T00:00:00.000Z" });
  expect(calls[0]!.url.startsWith(`${BASE}/me/calendarView?`)).toBe(true);
  expect(rows.length).toBe(EVENT_LIMIT);
});

test("standard headers: bearer token, Accept and Prefer outlook.timezone UTC", async () => {
  const { calls, fn } = makeFetch([{ json: { value: [] } }]);
  const session = await openGraphCalendarSession({ tokenSource: token(), fetch: fn });
  await session.calendars();
  const h = calls[0]!.headers;
  expect(h["authorization"]).toBe(`Bearer ${TOKEN}`);
  expect(h["accept"]).toBe("application/json");
  expect(h["prefer"]).toBe('outlook.timezone="UTC"');
});

test("change on an event with attendees throws has_guests and sends no PATCH", async () => {
  const { calls, fn } = makeFetch([
    { json: eventJson({ attendees: [{ emailAddress: { name: "sage", address: "sage@example.com" } }] }) },
  ]);
  const session = await openGraphCalendarSession({ tokenSource: token(), fetch: fn });
  let err: unknown;
  try {
    await session.change({ calendar: "cal-1", uid: "evt-1" }, { title: "Renamed" });
  } catch (e) {
    err = e;
  }
  expect(err).toBeInstanceOf(CalendarError);
  expect((err as CalendarError).kind).toBe("has_guests");
  expect(calls.filter((c) => c.method === "PATCH").length).toBe(0);
});

test("remove on an event with attendees throws has_guests and sends no DELETE", async () => {
  const { calls, fn } = makeFetch([
    { json: eventJson({ attendees: [{ emailAddress: { name: "marlow", address: "marlow@example.com" } }] }) },
  ]);
  const session = await openGraphCalendarSession({ tokenSource: token(), fetch: fn });
  let err: unknown;
  try {
    await session.remove({ calendar: "cal-1", uid: "evt-1" });
  } catch (e) {
    err = e;
  }
  expect(err).toBeInstanceOf(CalendarError);
  expect((err as CalendarError).kind).toBe("has_guests");
  expect(calls.filter((c) => c.method === "DELETE").length).toBe(0);
});

test("change sends If-Match equal to the fetched etag and only patched fields", async () => {
  const { calls, fn } = makeFetch([
    { json: eventJson({ "@odata.etag": "W/etag-value-1" }) },
    { json: eventJson({ "@odata.etag": "W/etag-value-2" }) },
  ]);
  const session = await openGraphCalendarSession({ tokenSource: token(), fetch: fn });
  const result = await session.change({ calendar: "cal-1", uid: "evt-1" }, { title: "Renamed" });
  const patch = calls.find((c) => c.method === "PATCH")!;
  expect(patch.headers["if-match"]).toBe("W/etag-value-1");
  const body = JSON.parse(patch.body!) as Record<string, unknown>;
  expect(body).toEqual({ subject: "Renamed" });
  expect(result.etag).toBe("W/etag-value-2");
  expect(result.undo.kind).toBe("restore_previous");
  const undoFields = JSON.parse(result.undo.ics!) as Record<string, unknown>;
  expect(undoFields["subject"]).toBe("Standup");
  expect(result.undo.etag).toBe("W/etag-value-2");
});

test("add posts transactionId, never an attendees key, and returns delete_created undo", async () => {
  const { calls, fn } = makeFetch([
    { json: eventJson({ id: "evt-new", "@odata.etag": "W/new" }) },
  ]);
  const session = await openGraphCalendarSession({
    tokenSource: token(),
    fetch: fn,
    newTransactionId: () => "txn-fixed-1",
  });
  const result = await session.add({
    calendar: "cal-1",
    title: "Deep work",
    start: "2026-03-02T14:00:00.000Z",
    end: "2026-03-02T15:00:00.000Z",
    allDay: false,
    location: "Studio",
  });
  const post = calls.find((c) => c.method === "POST")!;
  expect(post.url).toBe(`${BASE}/me/calendars/cal-1/events`);
  const body = JSON.parse(post.body!) as Record<string, unknown>;
  expect(body["transactionId"]).toBe("txn-fixed-1");
  expect("attendees" in body).toBe(false);
  expect(body["subject"]).toBe("Deep work");
  expect(body["start"]).toEqual({ dateTime: "2026-03-02T14:00:00.000Z", timeZone: "UTC" });
  expect(body["location"]).toEqual({ displayName: "Studio" });
  expect(result.ref).toEqual({ calendar: "cal-1", uid: "evt-new" });
  expect(result.etag).toBe("W/new");
  expect(result.undo).toEqual({ kind: "delete_created", calendar: "cal-1", uid: "evt-new", etag: "W/new" });
});

test("add all-day sends midnight dateTime and isAllDay true", async () => {
  const { calls, fn } = makeFetch([{ json: eventJson({ id: "evt-ad" }) }]);
  const session = await openGraphCalendarSession({ tokenSource: token(), fetch: fn });
  await session.add({
    calendar: "cal-1",
    title: "Holiday",
    start: "2026-03-02T00:00:00.000Z",
    end: "2026-03-03T00:00:00.000Z",
    allDay: true,
  });
  const body = JSON.parse(calls.find((c) => c.method === "POST")!.body!) as Record<string, unknown>;
  expect(body["isAllDay"]).toBe(true);
  expect(body["start"]).toEqual({ dateTime: "2026-03-02T00:00:00", timeZone: "UTC" });
});

test("add falls back to crypto.randomUUID when newTransactionId is absent", async () => {
  const { calls, fn } = makeFetch([{ json: eventJson({ id: "evt-new" }) }]);
  const session = await openGraphCalendarSession({ tokenSource: token(), fetch: fn });
  await session.add({
    calendar: "cal-1",
    title: "Slot",
    start: "2026-03-02T14:00:00.000Z",
    end: "2026-03-02T15:00:00.000Z",
    allDay: false,
  });
  const body = JSON.parse(calls.find((c) => c.method === "POST")!.body!) as Record<string, unknown>;
  expect(typeof body["transactionId"]).toBe("string");
  expect((body["transactionId"] as string).length).toBeGreaterThan(0);
});

test("remove deletes with If-Match and undo recreates via POST with a fresh transaction id", async () => {
  const { calls, fn } = makeFetch([
    { json: eventJson({ "@odata.etag": "W/gone" }) },
    { status: 204 },
    { json: eventJson({ id: "evt-back" }) },
  ]);
  let txn = 0;
  const session = await openGraphCalendarSession({ tokenSource: token(), fetch: fn, newTransactionId: () => `txn-${++txn}` });
  const result = await session.remove({ calendar: "cal-1", uid: "evt-1" });
  const del = calls.find((c) => c.method === "DELETE")!;
  expect(del.headers["if-match"]).toBe("W/gone");
  expect(result.undo.kind).toBe("recreate_deleted");
  await session.applyUndo(result.undo);
  const repost = calls.find((c) => c.method === "POST")!;
  const body = JSON.parse(repost.body!) as Record<string, unknown>;
  expect(body["transactionId"]).toBe("txn-1");
  expect(body["subject"]).toBe("Standup");
});

test("applyUndo delete_created sends DELETE with the stored etag", async () => {
  const { calls, fn } = makeFetch([{ status: 204 }]);
  const session = await openGraphCalendarSession({ tokenSource: token(), fetch: fn });
  await session.applyUndo({ kind: "delete_created", calendar: "cal-1", uid: "evt-1", etag: "W/undo-1" });
  const del = calls.find((c) => c.method === "DELETE")!;
  expect(del.url).toBe(`${BASE}/me/calendars/cal-1/events/evt-1`);
  expect(del.headers["if-match"]).toBe("W/undo-1");
});

test("applyUndo restore_previous PATCHes the stored fields with If-Match", async () => {
  const { calls, fn } = makeFetch([{ json: eventJson() }]);
  const session = await openGraphCalendarSession({ tokenSource: token(), fetch: fn });
  await session.applyUndo({
    kind: "restore_previous",
    calendar: "cal-1",
    uid: "evt-1",
    etag: "W/back",
    ics: JSON.stringify({
      subject: "Old title",
      start: { dateTime: "2026-03-02T09:00:00.000Z", timeZone: "UTC" },
      end: { dateTime: "2026-03-02T09:30:00.000Z", timeZone: "UTC" },
      isAllDay: false,
    }),
  });
  const patch = calls.find((c) => c.method === "PATCH")!;
  expect(patch.headers["if-match"]).toBe("W/back");
  const body = JSON.parse(patch.body!) as Record<string, unknown>;
  expect(body["subject"]).toBe("Old title");
});

test("429 maps to timed_out", async () => {
  const { fn } = makeFetch([{ status: 429, json: { error: { message: "Too Many Requests, slow down" } } }]);
  const session = await openGraphCalendarSession({ tokenSource: token(), fetch: fn });
  let err: unknown;
  try {
    await session.calendars();
  } catch (e) {
    err = e;
  }
  expect(err).toBeInstanceOf(CalendarError);
  expect((err as CalendarError).kind).toBe("timed_out");
});

test("412 on change maps to conflict", async () => {
  const { fn } = makeFetch([
    { json: eventJson({ "@odata.etag": "W/stale" }) },
    { status: 412, json: { error: { message: "Precondition Failed" } } },
  ]);
  const session = await openGraphCalendarSession({ tokenSource: token(), fetch: fn });
  let err: unknown;
  try {
    await session.change({ calendar: "cal-1", uid: "evt-1" }, { title: "Renamed" });
  } catch (e) {
    err = e;
  }
  expect(err).toBeInstanceOf(CalendarError);
  expect((err as CalendarError).kind).toBe("conflict");
});

test("401 and 403 map to not_connected; other 4xx and 5xx map to failed", async () => {
  for (const [status, kind] of [
    [401, "not_connected"],
    [403, "not_connected"],
    [400, "failed"],
    [404, "failed"],
    [500, "failed"],
  ] as const) {
    const { fn } = makeFetch([{ status, json: { error: { message: "Server refused the call" } } }]);
    const session = await openGraphCalendarSession({ tokenSource: token(), fetch: fn });
    let err: unknown;
    try {
      await session.calendars();
    } catch (e) {
      err = e;
    }
    expect((err as CalendarError).kind).toBe(kind);
  }
});

test("network failure maps to timed_out", async () => {
  const fn = (async () => {
    throw new TypeError("fetch failed: ECONNRESET");
  }) as unknown as typeof fetch;
  const session = await openGraphCalendarSession({ tokenSource: token(), fetch: fn });
  let err: unknown;
  try {
    await session.calendars();
  } catch (e) {
    err = e;
  }
  expect(err).toBeInstanceOf(CalendarError);
  expect((err as CalendarError).kind).toBe("timed_out");
});

test("token source failures map like caldav: expired, timed_out, else failed", async () => {
  const mk = (kind: string): TokenSource => async () => {
    const e = new Error(kind) as Error & { name: string; kind: string };
    e.name = "OAuthError";
    e.kind = kind;
    throw e;
  };
  const { fn } = makeFetch([{ json: { value: [] } }]);
  const cases: [string, CalendarFailureKind][] = [
    ["expired", "not_connected"],
    ["timed_out", "timed_out"],
    ["failed", "failed"],
    ["not_configured", "failed"],
  ];
  for (const [from, want] of cases) {
    const session = await openGraphCalendarSession({ tokenSource: mk(from), fetch: fn });
    let err: unknown;
    try {
      await session.calendars();
    } catch (e) {
      err = e;
    }
    expect(err).toBeInstanceOf(CalendarError);
    expect((err as CalendarError).kind).toBe(want);
  }
});

test("error text and the token never appear in String(err)", async () => {
  const { fn } = makeFetch([
    { status: 500, json: { error: { message: `Token ${TOKEN} blew up on host 192.0.2.1` } } },
  ]);
  const session = await openGraphCalendarSession({ tokenSource: token(), fetch: fn });
  let err: unknown;
  try {
    await session.calendars();
  } catch (e) {
    err = e;
  }
  expect(String(err)).not.toContain(TOKEN);
  expect(String(err)).not.toContain("blew up");
  expect(String(err)).toContain("failed");
});

test("scopes: write on gives Calendars.ReadWrite only, off gives Calendars.Read only, both offline_access", async () => {
  const on = graphCalendarScopes(true);
  const off = graphCalendarScopes(false);
  expect(on).toContain("offline_access");
  expect(off).toContain("offline_access");
  expect(on).toContain("Calendars.ReadWrite");
  expect(on).not.toContain("Calendars.Read");
  expect(off).toContain("Calendars.Read");
  expect(off).not.toContain("Calendars.ReadWrite");
});

test("every recorded URL starts with the fixed Graph base", async () => {
  const { calls, fn } = makeFetch([
    { json: { value: [{ id: "cal-1", name: "Work", canEdit: true }] } },
    { json: { value: [eventJson()] } },
    { json: eventJson({ "@odata.etag": "W/1" }) },
    { json: eventJson({ "@odata.etag": "W/2" }) },
    { json: eventJson({ "@odata.etag": "W/3" }) },
    { json: eventJson({ "@odata.etag": "W/4" }) },
    { status: 204 },
  ]);
  const session = await openGraphCalendarSession({ tokenSource: token(), fetch: fn });
  await session.calendars();
  await session.list({ from: "2026-03-02T00:00:00.000Z", to: "2026-03-03T00:00:00.000Z", calendar: "cal-1" });
  await session.change({ calendar: "cal-1", uid: "evt-1" }, { title: "Renamed" });
  await session.remove({ calendar: "cal-1", uid: "evt-1" });
  await session.close();
  expect(calls.length).toBeGreaterThanOrEqual(5);
  expect(GRAPH_HOST).toBe("https://graph.microsoft.com");
  for (const c of calls) expect(c.url.startsWith(`${BASE}/`)).toBe(true);
});

test("an all-day event is a bare date, so no timezone moves it a day", async () => {
  const day = (date: string) => ({ dateTime: `${date}T00:00:00.0000000`, timeZone: "UTC" });
  const { fn } = makeFetch([{ json: { value: [eventJson({ isAllDay: true, start: day("2026-03-02"), end: day("2026-03-03") })] } }]);
  const session = await openGraphCalendarSession({ tokenSource: token(), fetch: fn });
  const [row] = await session.list({ from: "2026-03-01T00:00:00.000Z", to: "2026-03-05T00:00:00.000Z", calendar: "cal-1" });
  expect([row!.start, row!.end, row!.allDay]).toEqual(["2026-03-02", "2026-03-03", true]);
});
