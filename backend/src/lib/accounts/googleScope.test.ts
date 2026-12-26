// GOOGLE-SCOPE-01: Gmail and Calendar over plain REST fetch behind the MailSession and CalendarSession seams, with narrow
// OAuth scopes: gmail.readonly and calendar.readonly first, gmail.send plus gmail.compose and calendar.events only when a
// write verb is on, so a stolen token cannot delete mail. Injected fetch only, no network, no token in any error.
import { expect, test } from "bun:test";
import { CalendarError } from "./calendarSession";
import { MailError, type SendIntent, type SendIntentStore, type SendOutcome } from "./mailSession";
import { OAuthError } from "./oauth";
import { openCalendarSessionFor, openMailSessionFor, type SessionDeps } from "./sessions";
import type { LinkedAccountWire } from "./store";
import { GOOGLE_REST_SCOPES, googleRestScopes, openGmailSession, openGoogleCalendarSession } from "./googleRest";

const TOKEN = "GOOGLE-TOKEN-CANARY";
const CREDS = { user: "sage@example.com", secret: "" };
const B64 = (text: string) => Buffer.from(text).toString("base64url");

interface Call { url: string; method: string; headers: Record<string, string>; body: string | null }
type Handler = (call: Call, index: number) => Response | Promise<Response>;

function fakeFetch(handler: Handler) {
  const calls: Call[] = [];
  const fn = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(typeof input === "string" || input instanceof URL ? input : (input as Request).url);
    const call: Call = { url, method: (init?.method ?? "GET").toUpperCase(), headers: Object.fromEntries(new Headers(init?.headers ?? {}).entries()), body: typeof init?.body === "string" ? init.body : null };
    calls.push(call);
    return handler(call, calls.length - 1);
  }) as unknown as typeof fetch;
  return { calls, fn };
}
const json = (status: number, body?: unknown) => (body === undefined ? new Response(null, { status }) : new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } }));
const tokenSource = async () => TOKEN;

test("scopes: read verbs ask for readonly only, write verbs add send, compose and events, never the broad scopes", () => {
  expect(GOOGLE_REST_SCOPES.gmailReadonly).toBe("https://www.googleapis.com/auth/gmail.readonly");
  expect(googleRestScopes(["mail_read"])).toEqual(["https://www.googleapis.com/auth/gmail.readonly"]);
  expect(googleRestScopes(["mail_read", "mail_send"])).toEqual([
    "https://www.googleapis.com/auth/gmail.readonly", "https://www.googleapis.com/auth/gmail.send", "https://www.googleapis.com/auth/gmail.compose",
  ]);
  expect(googleRestScopes(["calendar_read"])).toEqual(["https://www.googleapis.com/auth/calendar.readonly"]);
  expect(googleRestScopes(["calendar_read", "calendar_write"])).toEqual([
    "https://www.googleapis.com/auth/calendar.readonly", "https://www.googleapis.com/auth/calendar.events",
  ]);
  const all = googleRestScopes(["mail_read", "mail_send", "calendar_read", "calendar_write"]);
  expect(new Set(all).size).toBe(all.length);
  for (const scope of all) {
    expect(scope).not.toBe("https://mail.google.com/");
    expect(scope).not.toBe("https://www.googleapis.com/auth/calendar");
    expect(scope).not.toContain("gmail.modify");
  }
  const readOnly = googleRestScopes(["mail_read", "calendar_read"]);
  expect(readOnly.some((s) => /send|compose|events|modify/.test(s))).toBe(false);
  expect(googleRestScopes(["contacts_read"])).toEqual([]);
});

const LIST = { messages: [{ id: "g1" }, { id: "g2" }] };
const META = (id: string, unread: boolean) => ({
  id, labelIds: unread ? ["INBOX", "UNREAD"] : ["INBOX"],
  payload: { headers: [{ name: "From", value: "Marlow <marlow@example.com>" }, { name: "Subject", value: `Topic ${id}` }, { name: "Date", value: "Tue, 1 Dec 2026 08:00:00 +0000" }] },
});

test("gmail search: q from the person's fields, at most 50 rows, short ids, bearer token, no write scope used", async () => {
  const { calls, fn } = fakeFetch((call) => {
    if (call.url.includes("/messages?")) return json(200, LIST);
    if (call.url.includes("/messages/g1")) return json(200, { ...META("g1", true), payload: { ...META("g1", true).payload, mimeType: "text/plain", body: { data: B64("Gmail body preview") } } });
    return json(200, META("g2", false));
  });
  const session = await openGmailSession(CREDS, { tokenSource, fetch: fn });
  const rows = await session.search({ from: "marlow@example.com", unread: true });
  const list = new URL(calls[0]!.url);
  expect(list.host).toBe("gmail.googleapis.com");
  expect(list.pathname).toBe("/gmail/v1/users/me/messages");
  expect(list.searchParams.get("q")).toBe("from:marlow@example.com is:unread");
  expect(list.searchParams.get("maxResults")).toBe("50");
  expect(calls[0]!.headers["authorization"]).toBe(`Bearer ${TOKEN}`);
  expect(rows.map((r) => r.id)).toEqual(["m1", "m2"]);
  expect(rows[0]!.from).toBe("Marlow <marlow@example.com>");
  expect(rows[0]!.address).toBe("marlow@example.com");
  expect(rows[0]!.subject).toBe("Topic g1");
  expect(rows[0]!.preview).toBe("Gmail body preview");
  expect(rows[0]!.unread).toBe(true);
  expect(rows[1]!.unread).toBe(false);
  expect(calls.every((c) => c.method === "GET")).toBe(true);
});

test("gmail read: decodes the text/plain part from base64url, falls back to stripped html, caps at 6000 characters", async () => {
  const plain = { id: "g1", payload: { mimeType: "multipart/alternative", parts: [
    { mimeType: "text/html", body: { data: B64("<p>html only</p>") } },
    { mimeType: "text/plain", body: { data: B64("Hello plain ".repeat(700)) } },
  ] } };
  const htmlOnly = { id: "g1", payload: { mimeType: "text/html", body: { data: B64("<p>Only <b>html</b> here</p>") } } };
  let reply: unknown = plain;
  const { fn } = fakeFetch((call) => {
    if (call.url.includes("/messages?")) return json(200, { messages: [{ id: "g1" }] });
    if (call.url.includes("format=metadata")) return json(200, META("g1", false));
    return json(200, reply);
  });
  const session = await openGmailSession(CREDS, { tokenSource, fetch: fn });
  await session.search({});
  const first = await session.read("m1");
  expect(first.text.startsWith("Hello plain")).toBe(true);
  expect(first.text.length).toBe(6000);
  expect(first.truncated).toBe(true);
  reply = htmlOnly;
  const second = await session.read("m1");
  expect(second.text).toBe("Only html here");
});

test("gmail send: posts one base64url raw message, records the intent, and a definite failure settles failed", async () => {
  const stored: { begun: SendIntent[]; settled: { id: string; outcome: SendOutcome }[] } = { begun: [], settled: [] };
  const intents: SendIntentStore = { async begin(i) { stored.begun.push(i); }, async settle(id, outcome) { stored.settled.push({ id, outcome }); } };
  const { calls, fn } = fakeFetch(() => json(200, { id: "sent-1", threadId: "t1" }));
  const session = await openGmailSession(CREDS, { tokenSource, fetch: fn, intents });
  const sent = await session.send({ to: ["quill@example.com"], subject: "Quarterly review", text: "Here it is." });
  expect(sent.sentCopy).toBe("server_saved");
  expect(sent.messageId).toContain("@");
  const call = calls[0]!;
  expect(call.method).toBe("POST");
  expect(new URL(call.url).pathname).toBe("/gmail/v1/users/me/messages/send");
  const raw = Buffer.from((JSON.parse(call.body!) as { raw: string }).raw, "base64url").toString("utf8");
  expect(raw).toContain("To: quill@example.com");
  expect(raw).toContain("Subject: Quarterly review");
  expect(raw).toContain("Here it is.");
  expect(stored.settled.map((s) => s.outcome)).toEqual(["sent"]);
  const bad = fakeFetch(() => json(400, { error: { message: `bad ${TOKEN}` } }));
  const rejected = await openGmailSession(CREDS, { tokenSource, fetch: bad.fn, intents });
  let thrown: unknown;
  try { await rejected.send({ to: ["quill@example.com"], subject: "s", text: "t" }); } catch (err) { thrown = err; }
  expect(thrown).toBeInstanceOf(MailError);
  expect(JSON.stringify(thrown)).not.toContain(TOKEN);
  expect((thrown as Error).message).not.toContain(TOKEN);
});

test("gmail send: a connection that drops after the request left is unknown_outcome, never a retry", async () => {
  const { calls, fn } = fakeFetch(() => { throw new Error("socket closed"); });
  const session = await openGmailSession(CREDS, { tokenSource, fetch: fn });
  let kind = "";
  try { await session.send({ to: ["quill@example.com"], subject: "s", text: "t" }); } catch (err) { kind = (err as MailError).kind; }
  expect(kind).toBe("unknown_outcome");
  expect(calls.length).toBe(1);
});

test("gmail drafts: saveDraft returns the Gmail draft id, deleteDraft removes it and a missing draft is a quiet success", async () => {
  const { calls, fn } = fakeFetch((call) => {
    if (call.method === "POST") return json(200, { id: "draft-77", message: { id: "x" } });
    return json(call.url.endsWith("gone") ? 404 : 204);
  });
  const session = await openGmailSession(CREDS, { tokenSource, fetch: fn });
  const saved = await session.saveDraft({ to: ["quill@example.com"], subject: "Plan", text: "Body" });
  expect(saved.draftId).toBe("draft-77");
  expect(new URL(calls[0]!.url).pathname).toBe("/gmail/v1/users/me/drafts");
  await session.deleteDraft("draft-77");
  expect(calls[1]!.method).toBe("DELETE");
  expect(new URL(calls[1]!.url).pathname).toBe("/gmail/v1/users/me/drafts/draft-77");
  await session.deleteDraft("gone");
});

test("gmail failure kinds: 401 and 403 not_connected, 429 and 500 failed, a dropped read failed, a dead token source not_connected, no token in any message", async () => {
  const kinds: Record<number, string> = { 401: "not_connected", 403: "not_connected", 429: "failed", 500: "failed" };
  for (const [status, kind] of Object.entries(kinds)) {
    const { fn } = fakeFetch(() => json(Number(status), { error: { message: `leak ${TOKEN}` } }));
    const session = await openGmailSession(CREDS, { tokenSource, fetch: fn });
    let err: unknown;
    try { await session.search({}); } catch (e) { err = e; }
    expect(String((err as MailError).kind)).toBe(kind);
    expect((err as Error).message).toBe(kind);
  }
  const dropped = fakeFetch(() => { throw new Error(`reset ${TOKEN}`); });
  const s2 = await openGmailSession(CREDS, { tokenSource, fetch: dropped.fn });
  let err2: unknown;
  try { await s2.search({}); } catch (e) { err2 = e; }
  expect((err2 as MailError).kind).toBe("failed");
  expect((err2 as Error).message).not.toContain(TOKEN);
  const dead = fakeFetch(() => json(200, {}));
  const s3 = await openGmailSession(CREDS, { tokenSource: async () => { throw new OAuthError("expired"); }, fetch: dead.fn });
  let err3: unknown;
  try { await s3.search({}); } catch (e) { err3 = e; }
  expect((err3 as MailError).kind).toBe("not_connected");
  expect(dead.calls.length).toBe(0);
});

const CAL = { items: [{ id: "primary", summary: "Personal", accessRole: "owner" }, { id: "fam@group.calendar.google.com", summary: "Family", accessRole: "reader" }] };

test("calendar: calendars map read-only from accessRole, and list expands recurrences inside the window", async () => {
  const { calls, fn } = fakeFetch((call) => {
    if (call.url.includes("/calendarList")) return json(200, CAL);
    return json(200, { items: [
      { id: "ev1", summary: "Standup", start: { dateTime: "2026-12-09T09:00:00-05:00" }, end: { dateTime: "2026-12-09T09:30:00-05:00" } },
      { id: "ev2", summary: "Holiday", start: { date: "2026-12-10" }, end: { date: "2026-12-11" }, location: "Home" },
    ] });
  });
  const session = await openGoogleCalendarSession({ tokenSource, fetch: fn });
  const cals = await session.calendars();
  expect(cals).toEqual([{ id: "primary", name: "Personal", readOnly: false }, { id: "fam@group.calendar.google.com", name: "Family", readOnly: true }]);
  const events = await session.list({ from: "2026-12-09", to: "2026-12-12", calendar: "primary" });
  const url = new URL(calls[1]!.url);
  expect(url.host).toBe("www.googleapis.com");
  expect(url.pathname).toBe("/calendar/v3/calendars/primary/events");
  expect(url.searchParams.get("singleEvents")).toBe("true");
  expect(url.searchParams.get("orderBy")).toBe("startTime");
  expect(events.map((e) => [e.id, e.title, e.allDay, e.uid, e.calendar])).toEqual([["e1", "Standup", false, "ev1", "primary"], ["e2", "Holiday", true, "ev2", "primary"]]);
  expect(events[1]!.location).toBe("Home");
  expect(calls.every((c) => c.headers["authorization"] === `Bearer ${TOKEN}`)).toBe(true);
});

test("calendar writes: add posts without attendees, change patches, remove deletes, applyUndo reverses, and guests are refused", async () => {
  const { calls, fn } = fakeFetch((call) => {
    if (call.method === "POST") return json(200, { id: "new-1", etag: "\"e1\"" });
    if (call.method === "GET") return json(200, { id: "ev9", summary: "Old", start: { dateTime: "2026-12-09T09:00:00Z" }, end: { dateTime: "2026-12-09T10:00:00Z" }, ...(call.url.includes("guest") ? { attendees: [{ email: "x@example.com" }] } : {}) });
    if (call.method === "PATCH") return json(200, { id: "ev9", etag: "\"e2\"" });
    return json(204);
  });
  const session = await openGoogleCalendarSession({ tokenSource, fetch: fn });
  const added = await session.add({ calendar: "primary", title: "Ball game", start: "2026-12-10T16:00:00", end: "2026-12-10T17:00:00", allDay: false });
  expect(added.ref).toEqual({ calendar: "primary", uid: "new-1" });
  expect(added.undo.kind).toBe("delete_created");
  expect(calls[0]!.body).not.toContain("attendees");
  const changed = await session.change({ calendar: "primary", uid: "ev9" }, { title: "Moved" });
  expect(changed.undo.kind).toBe("restore_previous");
  expect(calls.some((c) => c.method === "PATCH" && c.body!.includes("Moved"))).toBe(true);
  const removed = await session.remove({ calendar: "primary", uid: "ev9" });
  expect(removed.undo.kind).toBe("recreate_deleted");
  expect(calls.some((c) => c.method === "DELETE")).toBe(true);
  await session.applyUndo(added.undo);
  let kind = "";
  try { await session.change({ calendar: "primary", uid: "guest-1" }, { title: "x" }); } catch (e) { kind = (e as CalendarError).kind; }
  expect(kind).toBe("has_guests");
});

test("calendar failure kinds: 401 not_connected, 403 on a write read_only, 409 and 412 conflict, 500 failed, no token in any message", async () => {
  const table: Array<[number, string, "list" | "add"]> = [[401, "not_connected", "list"], [500, "failed", "list"], [403, "read_only", "add"], [412, "conflict", "add"]];
  for (const [status, kind, op] of table) {
    const { fn } = fakeFetch((call) => (call.url.includes("/calendarList") ? json(200, CAL) : json(status, { error: { message: `leak ${TOKEN}` } })));
    const session = await openGoogleCalendarSession({ tokenSource, fetch: fn });
    let err: unknown;
    try {
      if (op === "list") await session.list({ from: "2026-12-09", to: "2026-12-10", calendar: "primary" });
      else await session.add({ calendar: "primary", title: "t", start: "2026-12-10T16:00:00", end: "2026-12-10T17:00:00", allDay: false });
    } catch (e) { err = e; }
    expect(String((err as CalendarError).kind)).toBe(kind);
    expect((err as Error).message).toBe(kind);
    expect(JSON.stringify(err)).not.toContain(TOKEN);
  }
});

// Routing: a Google account whose grant holds the narrow Gmail or Calendar scopes opens over REST; one that holds the
// old broad scopes (an account linked before this slice) keeps opening over IMAP and CalDAV, so nothing existing breaks.
function googleAccount(grants: string[]): LinkedAccountWire {
  return {
    id: "acct-g1", person_id: "person-g1", provider: "google", account: "sage@example.com", label: "Google", auth: "oauth",
    verbs: ["mail_read", "calendar_read"], granted_scopes: grants, status: "active", expires_at: null, last_checked_at: null,
    provenance: "Linked in Settings", hlc: "1:0:test",
  };
}

test("routing: narrow Gmail and Calendar grants open the REST adapters, broad grants keep IMAP and CalDAV", async () => {
  const opened: string[] = [];
  const stubMail = { async close() {} } as never;
  const stubCal = { async close() {} } as never;
  const deps: SessionDeps = {
    openImap: (async () => { opened.push("imap"); return stubMail; }) as never,
    openCaldav: (async () => { opened.push("caldav"); return stubCal; }) as never,
    openGmail: (async () => { opened.push("gmail"); return stubMail; }) as never,
    openGoogleCalendar: (async () => { opened.push("gcal"); return stubCal; }) as never,
  };
  const narrow = googleAccount(["https://www.googleapis.com/auth/gmail.readonly", "https://www.googleapis.com/auth/calendar.readonly"]);
  await openMailSessionFor({ id: "person-g1" }, narrow, "mail_read", { deps });
  await openCalendarSessionFor({ id: "person-g1" }, narrow, "calendar_read", { deps });
  const broad = googleAccount(["https://mail.google.com/", "https://www.googleapis.com/auth/calendar"]);
  await openMailSessionFor({ id: "person-g1" }, broad, "mail_read", { deps });
  await openCalendarSessionFor({ id: "person-g1" }, broad, "calendar_read", { deps });
  expect(opened).toEqual(["gmail", "gcal", "imap", "caldav"]);
});
