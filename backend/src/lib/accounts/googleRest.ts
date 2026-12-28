/** GOOGLE-SCOPE-01: Gmail and Calendar over plain REST fetch behind the
 * MailSession and CalendarSession seams, modeled on graphMail.ts. One fixed
 * origin per service, an injected fetch, no SDK. The token source is consulted
 * before every request and never cached here. Errors crossing the seam are a
 * MailError or CalendarError whose message is only the kind string: never a
 * token, never response text, no logs. */

import { randomUUID } from "node:crypto";

import { gmailRawQuery } from "./google";
import { buildRawMessage, toMailErrorFromToken } from "./imap";
import {
  MailCreds,
  MailError,
  MailRow,
  MailSearch,
  MailSendResult,
  MailSession,
  OutgoingMail,
  SendIntentStore,
  SendOutcome,
  TokenSource,
  capOutput,
  checkAddress,
} from "./mailSession";
import {
  CalendarError,
  CalendarEvent,
  CalendarEventInput,
  CalendarEventPatch,
  CalendarEventRef,
  CalendarInfo,
  CalendarSession,
  CalendarUndo,
  CalendarWriteResult,
  EVENT_LIMIT,
} from "./calendarSession";
import type { LinkedAccountVerb } from "./store";

/** Narrow OAuth scopes Home asks Google for at link time. A read-only token
 * cannot delete or send mail, and gmail.compose lets the token create and
 * delete only drafts and send, so a stolen write token cannot burn the mailbox. */
export const GOOGLE_REST_SCOPES = {
  gmailReadonly: "https://www.googleapis.com/auth/gmail.readonly",
  gmailSend: "https://www.googleapis.com/auth/gmail.send",
  gmailCompose: "https://www.googleapis.com/auth/gmail.compose",
  calendarReadonly: "https://www.googleapis.com/auth/calendar.readonly",
  calendarEvents: "https://www.googleapis.com/auth/calendar.events",
} as const;

/** Scopes for a verb set: readonly first within each service, mail before
 * calendar, a draft write rides with send, no duplicates, nothing for other
 * verbs. Never the broad https://mail.google.com/ or .../auth/calendar. */
export function googleRestScopes(verbs: LinkedAccountVerb[]): string[] {
  const scopes: string[] = [];
  const add = (scope: string): void => {
    if (!scopes.includes(scope)) scopes.push(scope);
  };
  if (verbs.includes("mail_read")) add(GOOGLE_REST_SCOPES.gmailReadonly);
  if (verbs.includes("mail_send")) {
    add(GOOGLE_REST_SCOPES.gmailSend);
    add(GOOGLE_REST_SCOPES.gmailCompose);
  }
  if (verbs.includes("calendar_read")) add(GOOGLE_REST_SCOPES.calendarReadonly);
  if (verbs.includes("calendar_write")) add(GOOGLE_REST_SCOPES.calendarEvents);
  return scopes;
}

/** The only origins these adapters ever call. */
const GMAIL_BASE = "https://gmail.googleapis.com/gmail/v1/users/me";
const CALENDAR_BASE = "https://www.googleapis.com/calendar/v3";

const MAX_ROW_COUNT = 50;
const MAX_RECIPIENTS = 10;
const DEFAULT_MAX_BYTES = 20_000;
const REQUEST_TIMEOUT_MS = 30_000;
const MAX_DATE_TEXT = 40;

function str(value: unknown): string {
  return typeof value === "string" ? value : "";
}

/** Cut a string to at most maxBytes of UTF-8, never splitting a character. */
function capBytes(text: string, maxBytes: number): string {
  if (Buffer.byteLength(text, "utf8") <= maxBytes) return text;
  let out = "";
  let bytes = 0;
  for (const ch of text) {
    const size = Buffer.byteLength(ch, "utf8");
    if (bytes + size > maxBytes) break;
    out += ch;
    bytes += size;
  }
  return out;
}

/** Strip html tags down to text. */
function stripTags(html: string): string {
  return html.replace(/<[^>]*>/g, "");
}

/** Bare address inside <...>, else the whole value trimmed. */
function bareAddress(value: string): string {
  const match = value.match(/<([^>]*)>/);
  return (match?.[1] ?? value).trim();
}

/** Validate recipients (1 to 10), refuse NUL in subject or text, flatten CR/LF
 * in the subject to spaces. Same contract as graphMail's prepareMail. */
function prepareMail(mail: OutgoingMail): { to: string[]; subject: string; text: string } {
  if (!Array.isArray(mail.to) || mail.to.length < 1 || mail.to.length > MAX_RECIPIENTS) {
    throw new MailError("bad_address");
  }
  const to = mail.to.map((addr) => checkAddress(addr));
  if (mail.subject.includes("\0") || mail.text.includes("\0")) throw new MailError("bad_address");
  return { to, subject: mail.subject.replace(/[\r\n]/g, " "), text: mail.text };
}

/** A failure raised before a request ever left the session (a token failure).
 * For send it means the outcome is definite: nothing reached Google. */
class GooglePreRequestError extends MailError {}

interface RestRequest {
  method: "GET" | "POST" | "PATCH" | "DELETE";
  /** Path appended to the service base, query string included. */
  path: string;
  body?: unknown;
}

interface RestReply {
  status: number;
  /** Parsed JSON body, null when the reply carried none (204, empty bodies). */
  json: unknown;
}

/** Ask the token source and make one fetch. Returns the reply, a
 * GooglePreRequestError (token failure, definite) or an Error tagged with the
 * fetch failure kind ("timed_out" for aborts and timeouts, "failed"
 * otherwise). Nothing of the request or reply ever reaches an error. */
async function restCall(
  doFetch: typeof fetch,
  base: string,
  req: RestRequest,
  tokenSource: TokenSource,
): Promise<RestReply> {
  let bearer: string;
  try {
    bearer = await tokenSource();
  } catch (err) {
    const mapped = toMailErrorFromToken(err);
    throw new GooglePreRequestError(mapped.kind);
  }
  const headers: Record<string, string> = { Authorization: `Bearer ${bearer}` };
  let body: string | undefined;
  if (req.body !== undefined) {
    body = JSON.stringify(req.body);
    headers["Content-Type"] = "application/json";
  }
  const signal = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
  let response: Response;
  try {
    response = await doFetch(`${base}${req.path}`, {
      method: req.method,
      headers,
      ...(body === undefined ? {} : { body }),
      signal,
    });
  } catch (err) {
    // The signal names itself once it fires: an abort or timeout is definite,
    // any other throw may have left the request on the wire.
    const errName = (err as { name?: unknown })?.name;
    const aborted = signal.aborted || errName === "AbortError" || errName === "TimeoutError";
    const failure = new Error("fetch_failed");
    failure.name = aborted ? "timed_out" : "failed";
    throw failure;
  }
  let json: unknown = null;
  if (response.status !== 204) {
    try {
      json = await response.json();
    } catch {
      json = null;
    }
  }
  return { status: response.status, json };
}

interface GmailPart {
  mimeType?: unknown;
  parts?: unknown;
  body?: { data?: unknown };
}

interface GmailMessage {
  id?: unknown;
  labelIds?: unknown;
  payload?: { headers?: unknown; mimeType?: unknown; parts?: unknown; body?: { data?: unknown } };
}

function headerValue(message: GmailMessage, name: string): string {
  const headers = Array.isArray(message.payload?.headers) ? (message.payload?.headers as unknown[]) : [];
  for (const header of headers) {
    const h = header as { name?: unknown; value?: unknown };
    if (String(h?.name ?? "").toLowerCase() === name.toLowerCase()) return str(h.value);
  }
  return "";
}

/** Depth-first: the first text/plain part body, else the first text/html,
 * including a single-part payload body. Decoded base64url, utf8. */
function extractText(message: GmailMessage): string {
  let html: string | undefined;
  const decode = (data: unknown): string => Buffer.from(str(data), "base64url").toString("utf8");
  const walk = (part: GmailPart | undefined): string | undefined => {
    if (!part) return undefined;
    const mime = str(part.mimeType).toLowerCase();
    const data = part.body?.data;
    if (typeof data === "string" && data !== "") {
      if (mime === "text/plain") return decode(data);
      if (mime === "text/html" && html === undefined) html = decode(data);
    }
    const parts = Array.isArray(part.parts) ? (part.parts as GmailPart[]) : [];
    for (const child of parts) {
      const found = walk(child);
      if (found !== undefined) return found;
    }
    return undefined;
  };
  const payload = message.payload as GmailPart | undefined;
  const plain = walk(payload);
  if (plain !== undefined) return plain;
  if (html !== undefined) return stripTags(html);
  return "";
}

/** An open Gmail REST session: the MailSession seam plus draft create and remove. */
export interface GmailRestSession extends MailSession {
  saveDraft(mail: OutgoingMail): Promise<{ draftId: string }>;
  deleteDraft(draftId: string): Promise<void>;
}

export async function openGmailSession(
  creds: MailCreds,
  deps: { tokenSource: TokenSource; fetch?: typeof fetch; intents?: SendIntentStore },
): Promise<GmailRestSession> {
  const doFetch = deps.fetch ?? globalThis.fetch;
  const intents = deps.intents;
  const shortToGmailId = new Map<string, string>();
  let closed = false;

  function call(req: RestRequest): Promise<RestReply> {
    return restCall(doFetch, GMAIL_BASE, req, deps.tokenSource);
  }

  /** Read-path status mapping: auth is not_connected, everything else non-ok
   * is failed (Gmail throttles with 429 but the caller can simply retry). */
  function requireOk(reply: RestReply, statuses: number[]): void {
    if (statuses.includes(reply.status)) return;
    if (reply.status === 401 || reply.status === 403) throw new MailError("not_connected");
    throw new MailError("failed");
  }

  /** Rethrow whatever a call threw as a MailError kind: pre-request errors
   * keep their kind, an aborted fetch is timed_out, anything else is failed. */
  function rethrowAsMailError(err: unknown): never {
    if (err instanceof GooglePreRequestError) throw new MailError(err.kind);
    if ((err as Error | undefined)?.name === "timed_out") throw new MailError("timed_out");
    throw new MailError("failed");
  }

  /** A date value for the query: parsed and rejected before any request. */
  function queryDate(iso: string): void {
    if (Number.isNaN(new Date(iso).getTime())) throw new MailError("failed");
  }

  async function search(q: MailSearch): Promise<MailRow[]> {
    if (q.since) queryDate(q.since);
    if (q.before) queryDate(q.before);
    const raw = gmailRawQuery(q);
    const params = new URLSearchParams({ maxResults: String(MAX_ROW_COUNT) });
    if (raw !== "") params.set("q", raw);
    let reply: RestReply;
    try {
      reply = await call({ method: "GET", path: `/messages?${params.toString()}` });
    } catch (err) {
      rethrowAsMailError(err);
    }
    requireOk(reply, [200]);
    const listed = Array.isArray((reply.json as { messages?: unknown })?.messages)
      ? ((reply.json as { messages: unknown[] }).messages as GmailMessage[])
      : [];
    const rows: MailRow[] = [];
    for (const [i, entry] of listed.slice(0, MAX_ROW_COUNT).entries()) {
      const gmailId = str(entry.id);
      if (gmailId === "") continue;
      let meta: RestReply;
      try {
        meta = await call({
          method: "GET",
          path: `/messages/${encodeURIComponent(gmailId)}?format=full`,
        });
      } catch (err) {
        rethrowAsMailError(err);
      }
      requireOk(meta, [200]);
      const message = (meta.json ?? {}) as GmailMessage;
      const id = `m${rows.length + 1}`;
      const from = headerValue(message, "From");
      let address: string | undefined;
      try {
        const bare = bareAddress(from);
        if (bare !== "") address = checkAddress(bare);
      } catch {
        address = undefined;
      }
      const rawDate = headerValue(message, "Date");
      const parsed = new Date(rawDate);
      const date = rawDate !== "" && !Number.isNaN(parsed.getTime())
        ? parsed.toISOString()
        : rawDate.slice(0, MAX_DATE_TEXT);
      const labels = Array.isArray(message.labelIds) ? (message.labelIds as unknown[]).map(String) : [];
      rows.push({
        id,
        from,
        address,
        subject: headerValue(message, "Subject"),
        date,
        unread: labels.includes("UNREAD"),
        preview: plainPreview(message.payload).slice(0, 120),
      });
      shortToGmailId.set(id, gmailId);
    }
    return rows;
  }

  async function read(id: string, opts?: { maxBytes?: number; offset?: number }): Promise<{ text: string; truncated: boolean }> {
    const gmailId = shortToGmailId.get(id);
    if (gmailId === undefined) throw new MailError("failed");
    let reply: RestReply;
    try {
      reply = await call({ method: "GET", path: `/messages/${encodeURIComponent(gmailId)}?format=full` });
    } catch (err) {
      rethrowAsMailError(err);
    }
    requireOk(reply, [200]);
    const text = extractText((reply.json ?? {}) as GmailMessage);
    return capOutput(capBytes(text, opts?.maxBytes ?? DEFAULT_MAX_BYTES), opts?.offset ?? 0);
  }

  /** A settle failure never changes what send() reports about the send. */
  async function settleQuietly(id: string, outcome: SendOutcome): Promise<void> {
    if (!intents) return;
    try {
      await intents.settle(id, outcome);
    } catch {
      // the send outcome stands on its own
    }
  }

  async function send(mail: OutgoingMail): Promise<MailSendResult> {
    const prepared = prepareMail(mail);
    const messageId = `<${randomUUID()}@maipai>`;
    const intentId = randomUUID();
    if (intents) {
      try {
        await intents.begin({
          id: intentId,
          messageId,
          from: creds.user,
          to: prepared.to,
          subject: prepared.subject,
          startedAt: new Date().toISOString(),
        });
      } catch {
        throw new MailError("failed");
      }
    }

    const raw = (await buildRawMessage({
      from: creds.user,
      to: prepared.to,
      subject: prepared.subject,
      text: prepared.text,
      messageId,
    })).toString("base64url");

    let status: number;
    try {
      const reply = await call({ method: "POST", path: "/messages/send", body: { raw } });
      status = reply.status;
    } catch (err) {
      // A token failure is definite (nothing went out); a rejected request is not.
      if (err instanceof GooglePreRequestError) {
        await settleQuietly(intentId, "failed");
        throw new MailError(err.kind);
      }
      if ((err as Error | undefined)?.name === "timed_out") {
        await settleQuietly(intentId, "unknown");
        throw new MailError("timed_out");
      }
      await settleQuietly(intentId, "unknown");
      throw new MailError("unknown_outcome");
    }

    if (status >= 200 && status < 300) {
      await settleQuietly(intentId, "sent");
      return { messageId, sentCopy: "server_saved" }; // Gmail keeps the Sent copy; never append one here
    }
    if (status === 401 || status === 403) {
      await settleQuietly(intentId, "failed");
      throw new MailError("not_connected");
    }
    if (status >= 500) {
      await settleQuietly(intentId, "unknown");
      throw new MailError("unknown_outcome");
    }
    // 429 and every other 4xx: Gmail refused before sending, so the send is definitely over.
    await settleQuietly(intentId, "failed");
    throw new MailError("failed");
  }

  async function saveDraft(mail: OutgoingMail): Promise<{ draftId: string }> {
    const prepared = prepareMail(mail);
    const raw = (await buildRawMessage({
      from: creds.user,
      to: prepared.to,
      subject: prepared.subject,
      text: prepared.text,
      messageId: `<${randomUUID()}@maipai>`,
    })).toString("base64url");
    let reply: RestReply;
    try {
      reply = await call({ method: "POST", path: "/drafts", body: { message: { raw } } });
    } catch (err) {
      rethrowAsMailError(err);
    }
    requireOk(reply, [200, 201]);
    return { draftId: str((reply.json as { id?: unknown })?.id) };
  }

  async function deleteDraft(draftId: string): Promise<void> {
    let reply: RestReply;
    try {
      reply = await call({ method: "DELETE", path: `/drafts/${encodeURIComponent(draftId)}` });
    } catch (err) {
      rethrowAsMailError(err);
    }
    if (reply.status === 404) return; // already gone: a quiet success
    requireOk(reply, [204, 200]);
  }

  async function guard<T>(work: () => Promise<T>): Promise<T> {
    if (closed) throw new MailError("not_connected");
    return work();
  }

  return {
    search: (q) => guard(() => search(q)),
    read: (id, opts) => guard(() => read(id, opts)),
    saveDraft: (mail) => guard(() => saveDraft(mail)),
    deleteDraft: (draftId) => guard(() => deleteDraft(draftId)),
    send: (mail) => guard(() => send(mail)),
    async close(): Promise<void> {
      closed = true;
    },
  };
}

function plainPreview(payload: unknown): string {
  const node = payload as { mimeType?: unknown; body?: { data?: unknown }; parts?: unknown } | undefined;
  const parts = Array.isArray(node?.parts) ? node.parts as unknown[] : [];
  const plain = parts.map(plainPreview).find((text) => text !== "");
  if (plain) return plain;
  const data = typeof node?.body?.data === "string" ? node.body.data : "";
  if (!data) return "";
  const text = Buffer.from(data, "base64url").toString("utf8");
  return node?.mimeType === "text/html" ? text.replace(/<[^>]*>/g, " ").replace(/&nbsp;/gi, " ").replace(/&amp;/gi, "&") : text;
}

interface CalendarListItem {
  id?: unknown;
  summary?: unknown;
  accessRole?: unknown;
}

interface CalendarEventJson {
  id?: unknown;
  summary?: unknown;
  location?: unknown;
  attendees?: unknown;
  writer?: unknown;
  etag?: unknown;
  start?: { dateTime?: unknown; date?: unknown };
  end?: { dateTime?: unknown; date?: unknown };
}

/** An open Google Calendar REST session over the CalendarSession seam. */
export interface GoogleCalendarRestSession extends CalendarSession {}

export async function openGoogleCalendarSession(deps: {
  tokenSource: TokenSource;
  fetch?: typeof fetch;
}): Promise<GoogleCalendarRestSession> {
  const doFetch = deps.fetch ?? globalThis.fetch;
  // Short event id -> the real Google event id, filled by list and the writes.
  const shortToEventId = new Map<string, string>();
  let closed = false;

  function call(req: RestRequest): Promise<RestReply> {
    return restCall(doFetch, CALENDAR_BASE, req, deps.tokenSource);
  }

  /** Status mapping for calendar calls: auth is not_connected, a refused
   * permission is read_only, lost updates are conflict, else failed. */
  function requireCalOk(reply: RestReply, statuses: number[]): void {
    if (statuses.includes(reply.status)) return;
    if (reply.status === 401) throw new CalendarError("not_connected");
    if (reply.status === 403) throw new CalendarError("read_only");
    if (reply.status === 409 || reply.status === 412) throw new CalendarError("conflict");
    throw new CalendarError("failed");
  }

  function rethrowAsCalendarError(err: unknown): never {
    if (err instanceof GooglePreRequestError) throw new CalendarError(err.kind === "timed_out" ? "timed_out" : "not_connected");
    if ((err as Error | undefined)?.name === "timed_out") throw new CalendarError("timed_out");
    throw new CalendarError("failed");
  }

  function eventBody(input: CalendarEventInput | CalendarEventPatch, allDayFallback?: boolean): Record<string, unknown> {
    const body: Record<string, unknown> = {};
    if (input.title !== undefined) body.summary = input.title;
    if (input.location !== undefined) body.location = input.location;
    const allDay = "allDay" in input ? input.allDay : allDayFallback;
    const key = allDay === true ? "date" : "dateTime";
    if (input.start !== undefined) body.start = { [key]: input.start };
    if (input.end !== undefined) body.end = { [key]: input.end };
    return body;
  }

  function toEvent(json: CalendarEventJson, calendar: string, id: string): CalendarEvent {
    const startDateTime = str(json.start?.dateTime);
    const startDate = str(json.start?.date);
    const endDateTime = str(json.end?.dateTime);
    const endDate = str(json.end?.date);
    const allDay = startDateTime === "";
    const event: CalendarEvent = {
      id,
      calendar,
      title: str(json.summary),
      start: startDateTime || startDate,
      end: endDateTime || endDate,
      allDay,
      readOnly: json.writer === false,
      uid: str(json.id),
    };
    const location = str(json.location);
    if (location !== "") event.location = location;
    return event;
  }

  async function calendars(): Promise<CalendarInfo[]> {
    let reply: RestReply;
    try {
      reply = await call({ method: "GET", path: "/users/me/calendarList" });
    } catch (err) {
      rethrowAsCalendarError(err);
    }
    requireCalOk(reply, [200]);
    const items = Array.isArray((reply.json as { items?: unknown })?.items)
      ? ((reply.json as { items: unknown[] }).items as CalendarListItem[])
      : [];
    return items.map((item) => ({
      id: str(item.id),
      name: str(item.summary),
      readOnly: str(item.accessRole) === "reader",
    }));
  }

  async function list(q: { from: string; to: string; calendar?: string; strict?: boolean }): Promise<CalendarEvent[]> {
    const calendar = q.calendar ?? "primary";
    const params = new URLSearchParams({
      singleEvents: "true",
      orderBy: "startTime",
      timeMin: q.from,
      timeMax: q.to,
      maxResults: String(EVENT_LIMIT),
    });
    const items: CalendarEventJson[] = [];
    // A strict read follows the pages Google may cut short, until the list is full or there is nothing more.
    for (let page = 0; ; page += 1) {
      let reply: RestReply;
      try {
        reply = await call({ method: "GET", path: `/calendars/${encodeURIComponent(calendar)}/events?${params.toString()}` });
      } catch (err) {
        rethrowAsCalendarError(err);
      }
      requireCalOk(reply, [200]);
      const body = reply.json as { items?: unknown; nextPageToken?: unknown } | undefined;
      if (q.strict && !Array.isArray(body?.items)) throw new CalendarError("failed");
      if (Array.isArray(body?.items)) items.push(...(body.items as CalendarEventJson[]));
      const token = str(body?.nextPageToken);
      if (!q.strict || token === "" || items.length >= EVENT_LIMIT) break;
      if (page >= EVENT_LIMIT) throw new CalendarError("failed");
      params.set("pageToken", token);
    }
    const events: CalendarEvent[] = [];
    for (const item of items.slice(0, EVENT_LIMIT)) {
      const uid = str(item.id);
      const id = `e${events.length + 1}`;
      events.push(toEvent(item, calendar, id));
      shortToEventId.set(id, uid);
    }
    return events;
  }

  /** GET one event before a write: refuses guests, returns the current copy. */
  async function fetchBefore(ref: CalendarEventRef): Promise<CalendarEventJson> {
    let reply: RestReply;
    try {
      reply = await call({ method: "GET", path: `/calendars/${encodeURIComponent(ref.calendar)}/events/${encodeURIComponent(ref.uid)}` });
    } catch (err) {
      rethrowAsCalendarError(err);
    }
    requireCalOk(reply, [200]);
    const before = (reply.json ?? {}) as CalendarEventJson;
    if (Array.isArray(before.attendees) && before.attendees.length > 0) throw new CalendarError("has_guests");
    return before;
  }

  async function add(input: CalendarEventInput): Promise<CalendarWriteResult> {
    let reply: RestReply;
    try {
      reply = await call({
        method: "POST",
        path: `/calendars/${encodeURIComponent(input.calendar)}/events`,
        body: eventBody(input),
      });
    } catch (err) {
      rethrowAsCalendarError(err);
    }
    requireCalOk(reply, [200, 201]);
    const created = (reply.json ?? {}) as CalendarEventJson;
    const uid = str(created.id);
    const undo: CalendarUndo = { kind: "delete_created", calendar: input.calendar, uid, etag: str(created.etag) };
    return { ref: { calendar: input.calendar, uid }, etag: str(created.etag), undo };
  }

  async function change(ref: CalendarEventRef, patch: CalendarEventPatch): Promise<CalendarWriteResult> {
    const before = await fetchBefore(ref);
    let reply: RestReply;
    try {
      reply = await call({
        method: "PATCH",
        path: `/calendars/${encodeURIComponent(ref.calendar)}/events/${encodeURIComponent(ref.uid)}?fields=id%2Cetag`,
        body: eventBody(patch, before.start?.date !== undefined && before.start?.dateTime === undefined),
      });
    } catch (err) {
      rethrowAsCalendarError(err);
    }
    requireCalOk(reply, [200, 201]);
    const after = (reply.json ?? {}) as CalendarEventJson;
    const undo: CalendarUndo = {
      kind: "restore_previous",
      calendar: ref.calendar,
      uid: ref.uid,
      ics: JSON.stringify(eventBody({ ...toEvent(before, ref.calendar, "") })),
      etag: str(after.etag),
    };
    return { ref, etag: str(after.etag), undo };
  }

  async function remove(ref: CalendarEventRef): Promise<CalendarWriteResult> {
    const before = await fetchBefore(ref);
    let reply: RestReply;
    try {
      reply = await call({ method: "DELETE", path: `/calendars/${encodeURIComponent(ref.calendar)}/events/${encodeURIComponent(ref.uid)}` });
    } catch (err) {
      rethrowAsCalendarError(err);
    }
    requireCalOk(reply, [200, 204]);
    const undo: CalendarUndo = {
      kind: "recreate_deleted",
      calendar: ref.calendar,
      uid: ref.uid,
      ics: JSON.stringify(eventBody({ ...toEvent(before, ref.calendar, "") })),
    };
    return { ref, undo };
  }

  async function applyUndo(undo: CalendarUndo): Promise<void> {
    let reply: RestReply;
    try {
      if (undo.kind === "delete_created") {
        reply = await call({ method: "DELETE", path: `/calendars/${encodeURIComponent(undo.calendar)}/events/${encodeURIComponent(undo.uid)}` });
      } else if (undo.kind === "restore_previous") {
        reply = await call({
          method: "PATCH",
          path: `/calendars/${encodeURIComponent(undo.calendar)}/events/${encodeURIComponent(undo.uid)}`,
          body: undo.ics !== undefined ? JSON.parse(undo.ics) : {},
        });
      } else {
        reply = await call({
          method: "POST",
          path: `/calendars/${encodeURIComponent(undo.calendar)}/events`,
          body: undo.ics !== undefined ? JSON.parse(undo.ics) : {},
        });
      }
    } catch (err) {
      rethrowAsCalendarError(err);
    }
    requireCalOk(reply, [200, 201, 204]);
  }

  async function guard<T>(work: () => Promise<T>): Promise<T> {
    if (closed) throw new CalendarError("not_connected");
    return work();
  }

  return {
    calendars: () => guard(() => calendars()),
    list: (q) => guard(() => list(q)),
    add: (input) => guard(() => add(input)),
    change: (ref, patch) => guard(() => change(ref, patch)),
    remove: (ref) => guard(() => remove(ref)),
    applyUndo: (undo) => guard(() => applyUndo(undo)),
    async close(): Promise<void> {
      closed = true;
    },
  };
}
