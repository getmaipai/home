/** MS-CAL-01: the Microsoft Graph adapter behind the CalendarSession seam.
 * One fixed host, https://graph.microsoft.com/v1.0; input only ever becomes an
 * encoded path segment or a query value. Errors crossing the seam are
 * CalendarError whose message is only the kind string: never server text,
 * never the token, no logging. */

import {
  CalendarError,
  CalendarEvent,
  CalendarEventInput,
  CalendarEventPatch,
  CalendarEventRef,
  CalendarFailureKind,
  CalendarInfo,
  CalendarSession,
  CalendarUndo,
  CalendarWriteResult,
  EVENT_LIMIT,
} from "./calendarSession";
import { localMidnightIso } from "./calFreebusy";
import type { TokenSource } from "./mailSession";

export const GRAPH_HOST = "https://graph.microsoft.com";
const GRAPH_BASE = `${GRAPH_HOST}/v1.0`;

const REQUEST_TIMEOUT_MS = 20_000;

/** OAuth scopes for the calendar connection; never both Calendars scopes. */
export function graphCalendarScopes(calendarWrite: boolean): string[] {
  return ["offline_access", calendarWrite ? "Calendars.ReadWrite" : "Calendars.Read"];
}

/** Fields the adapter reads back for a single event or a calendarView page. */
const EVENT_SELECT = "id,subject,start,end,isAllDay,location,attendees";

interface GraphDateTime {
  dateTime?: unknown;
  timeZone?: unknown;
}

interface GraphEvent {
  id?: unknown;
  subject?: unknown;
  start?: GraphDateTime;
  end?: GraphDateTime;
  isAllDay?: unknown;
  location?: { displayName?: unknown };
  attendees?: unknown;
  calendar?: { id?: unknown; name?: unknown };
  calendarId?: unknown;
  "@odata.etag"?: unknown;
}

interface GraphCalendar {
  id?: unknown;
  name?: unknown;
  canEdit?: unknown;
}

/** Map an OAuthError-shaped throw from the token source to a CalendarError kind. */
function tokenFailureKind(err: unknown): CalendarFailureKind {
  const e = err as { name?: unknown; kind?: unknown };
  if (e && typeof e === "object" && e.name === "OAuthError" && typeof e.kind === "string") {
    if (e.kind === "expired") return "not_connected";
    if (e.kind === "timed_out") return "timed_out";
    return "failed";
  }
  return "failed";
}

/** Map an HTTP status to a kind. Never keeps the server text. */
function statusKind(status: number, write: boolean): CalendarFailureKind {
  if (status === 401) return "not_connected";
  if (status === 403) return write ? "read_only" : "not_connected";
  if (status === 429) return "timed_out";
  if (status === 412) return "conflict";
  return "failed";
}

/** A UTC ISO string from a Graph dateTime; naive values are read as UTC. */
function toUtcIso(value: unknown): string {
  if (typeof value !== "string" || !value) return "";
  const raw = value.trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) return `${raw}T00:00:00.000Z`;
  const zoned = /([zZ]|[+-]\d{2}:?\d{2})$/.test(raw) ? raw : `${raw}Z`;
  const d = new Date(zoned);
  return Number.isNaN(d.getTime()) ? "" : d.toISOString();
}

/** The dateTime Graph expects for an ISO string; all-day values are midnight. */
function graphDateTime(iso: string, allDay: boolean): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) throw new CalendarError("failed");
  if (allDay) return `${iso.slice(0, 10)}T00:00:00`;
  return d.toISOString();
}

function str(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function hasGuests(event: GraphEvent): boolean {
  return Array.isArray(event.attendees) && event.attendees.length > 0;
}

/** The stored fields an undo record carries, as a JSON string. */
function storedFields(event: GraphEvent): string {
  const allDay = event.isAllDay === true;
  const displayName = str(event.location?.displayName);
  return JSON.stringify({
    subject: str(event.subject),
    start: { dateTime: str(event.start?.dateTime), timeZone: "UTC" },
    end: { dateTime: str(event.end?.dateTime), timeZone: "UTC" },
    isAllDay: allDay,
    ...(displayName ? { location: { displayName } } : {}),
  });
}

interface ParsedStored {
  subject?: string;
  start?: GraphDateTime;
  end?: GraphDateTime;
  isAllDay?: boolean;
  location?: { displayName?: string };
}

function parseStored(ics: string | undefined): ParsedStored {
  if (!ics) throw new CalendarError("failed");
  try {
    return JSON.parse(ics) as ParsedStored;
  } catch {
    throw new CalendarError("failed");
  }
}

export interface GraphCalendarSessionDeps {
  tokenSource: TokenSource;
  fetch?: typeof fetch;
  newTransactionId?: () => string;
  /** The account's email address; when set the session offers schedule via getSchedule. */
  user?: string;
}

/** Map a response word to the Graph event action segment. */
function rsvpAction(response: "accept" | "decline" | "maybe"): string {
  if (response === "accept") return "accept";
  if (response === "decline") return "decline";
  return "tentativelyAccept";
}

export async function openGraphCalendarSession(
  deps: GraphCalendarSessionDeps,
): Promise<CalendarSession> {
  // Keep the global fetch bound to its own receiver; tests inject a fake.
  const doFetch = deps.fetch ?? ((url: string | URL | Request, init?: RequestInit) => globalThis.fetch(url, init));
  const newTransactionId = deps.newTransactionId ?? (() => crypto.randomUUID());

  /** One Graph call: fixed base, bearer token, UTC times, 20 s timeout. */
  const request = async (
    method: "GET" | "POST" | "PATCH" | "DELETE",
    path: string,
    opts?: { query?: Record<string, string>; body?: unknown; ifMatch?: string; write?: boolean },
  ): Promise<unknown> => {
    const search = opts?.query ? `?${new URLSearchParams(opts.query).toString()}` : "";
    const url = `${GRAPH_BASE}${path}${search}`;
    const headers: Record<string, string> = {
      Accept: "application/json",
      Prefer: 'outlook.timezone="UTC"',
    };
    try {
      headers.Authorization = `Bearer ${await deps.tokenSource()}`;
    } catch (err) {
      throw new CalendarError(tokenFailureKind(err));
    }
    if (opts?.ifMatch !== undefined) headers["If-Match"] = opts.ifMatch;
    const init: RequestInit = { method, headers, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) };
    if (opts?.body !== undefined) {
      headers["Content-Type"] = "application/json";
      init.body = JSON.stringify(opts.body);
    }
    let res: Response;
    try {
      res = await doFetch(url, init);
    } catch {
      // Network failure or abort: keep nothing of the original error.
      throw new CalendarError("timed_out");
    }
    if (!res.ok) {
      throw new CalendarError(statusKind(res.status, opts?.write ?? false));
    }
    if (res.status === 204) return {};
    try {
      return (await res.json()) as unknown;
    } catch {
      throw new CalendarError("failed");
    }
  };

  const eventPath = (ref: CalendarEventRef): string =>
    `/me/calendars/${encodeURIComponent(ref.calendar)}/events/${encodeURIComponent(ref.uid)}`;

  const fetchCalendars = async (): Promise<CalendarInfo[]> => {
    const json = await request("GET", "/me/calendars");
    const value = (json as { value?: unknown })?.value;
    if (!Array.isArray(value)) return [];
    return (value as GraphCalendar[]).map((cal) => ({
      id: str(cal.id),
      name: str(cal.name),
      readOnly: cal.canEdit !== true,
    }));
  };

  /** GET one event for change and remove; 404 lands on failed. */
  const fetchEvent = async (ref: CalendarEventRef): Promise<GraphEvent> => {
    const json = await request("GET", eventPath(ref), { query: { $select: EVENT_SELECT } });
    const event = json as GraphEvent;
    if (!str(event.id)) throw new CalendarError("failed");
    return event;
  };

  /** Build the create body; never sends an attendees key. */
  const createBody = (input: {
    title: string;
    start: string;
    end: string;
    allDay: boolean;
    location?: string;
  }) => ({
    subject: input.title,
    start: { dateTime: graphDateTime(input.start, input.allDay), timeZone: "UTC" },
    end: { dateTime: graphDateTime(input.end, input.allDay), timeZone: "UTC" },
    isAllDay: input.allDay,
    location: { displayName: input.location ?? "" },
    transactionId: newTransactionId(),
  });

  const createdResult = (
    calendar: string,
    created: GraphEvent,
  ): CalendarWriteResult => {
    const uid = str(created.id);
    if (!uid) throw new CalendarError("failed");
    const etag = str(created["@odata.etag"]);
    const undo: CalendarUndo = {
      kind: "delete_created",
      calendar,
      uid,
      ...(etag ? { etag } : {}),
    };
    return { ref: { calendar, uid }, ...(etag ? { etag } : {}), undo };
  };

  const session: CalendarSession = {
    async calendars(): Promise<CalendarInfo[]> {
      try {
        return await fetchCalendars();
      } catch (err) {
        throw err instanceof CalendarError ? err : new CalendarError("failed");
      }
    },

    async list(q: { from: string; to: string; calendar?: string; strict?: boolean }): Promise<CalendarEvent[]> {
      try {
        const calendar = q.calendar ?? "";
        const query = {
          startDateTime: q.from,
          endDateTime: q.to,
          $top: String(EVENT_LIMIT),
          $orderby: "start/dateTime",
          $select: EVENT_SELECT,
        };
        const path = calendar
          ? `/me/calendars/${encodeURIComponent(calendar)}/calendarView`
          : "/me/calendarView";
        const json = await request("GET", path, { query });
        const value = (json as { value?: unknown })?.value;
        const rowsRaw = Array.isArray(value) ? (value as GraphEvent[]) : [];
        // A short page with more behind it is not the whole range.
        const more = (json as Record<string, unknown>)["@odata.nextLink"] !== undefined;
        if (q.strict && (!Array.isArray(value) || (more && rowsRaw.length < EVENT_LIMIT))) throw new CalendarError("failed");
        // Read-only state and the fallback collection id come from the calendar list.
        const cals = await fetchCalendars();
        const byId = new Map(cals.map((c) => [c.id, c] as const));
        const firstCalendarId = cals[0]?.id ?? "";
        const mapped = rowsRaw.map((ev) => {
          const evCalendar = calendar || str(ev.calendarId) || str(ev.calendar?.id) || firstCalendarId;
          // An all-day event is a day, not an instant: a UTC midnight would show as the evening before, west of UTC.
          const at = (value: unknown) => (ev.isAllDay === true ? toUtcIso(value).slice(0, 10) : toUtcIso(value));
          const start = at(ev.start?.dateTime);
          const end = at(ev.end?.dateTime);
          if (!start || !end) throw new CalendarError("failed");
          const displayName = str(ev.location?.displayName);
          return {
            calendar: evCalendar,
            title: str(ev.subject),
            start,
            end,
            allDay: ev.isAllDay === true,
            ...(displayName ? { location: displayName } : {}),
            readOnly: byId.get(evCalendar)?.readOnly ?? false,
            uid: str(ev.id),
          } satisfies Omit<CalendarEvent, "id">;
        });
        mapped.sort((a, b) => a.start.localeCompare(b.start));
        return mapped.slice(0, EVENT_LIMIT).map((ev, i) => ({ ...ev, id: `e${i + 1}` }));
      } catch (err) {
        throw err instanceof CalendarError ? err : new CalendarError("failed");
      }
    },

    async add(input: CalendarEventInput): Promise<CalendarWriteResult> {
      try {
        const created = (await request(
          "POST",
          `/me/calendars/${encodeURIComponent(input.calendar)}/events`,
          { body: createBody(input), write: true },
        )) as GraphEvent;
        return createdResult(input.calendar, created);
      } catch (err) {
        throw err instanceof CalendarError ? err : new CalendarError("failed");
      }
    },

    async change(ref: CalendarEventRef, patch: CalendarEventPatch): Promise<CalendarWriteResult> {
      try {
        const before = await fetchEvent(ref);
        if (hasGuests(before)) throw new CalendarError("has_guests");
        const etag = str(before["@odata.etag"]);
        if (!etag) throw new CalendarError("conflict");
        const allDay = patch.allDay ?? before.isAllDay === true;
        const body: Record<string, unknown> = {};
        if (patch.title !== undefined) body["subject"] = patch.title;
        if (patch.start !== undefined) {
          body["start"] = { dateTime: graphDateTime(patch.start, allDay), timeZone: "UTC" };
        }
        if (patch.end !== undefined) {
          body["end"] = { dateTime: graphDateTime(patch.end, allDay), timeZone: "UTC" };
        }
        if (patch.allDay !== undefined) body["isAllDay"] = patch.allDay;
        if (patch.location !== undefined) body["location"] = { displayName: patch.location };
        const after = (await request("PATCH", eventPath(ref), {
          body,
          ifMatch: etag,
          write: true,
        })) as GraphEvent;
        const newEtag = str(after["@odata.etag"]);
        const undo: CalendarUndo = {
          kind: "restore_previous",
          calendar: ref.calendar,
          uid: ref.uid,
          ics: storedFields(before),
          ...(newEtag ? { etag: newEtag } : {}),
        };
        return { ref, ...(newEtag ? { etag: newEtag } : {}), undo };
      } catch (err) {
        throw err instanceof CalendarError ? err : new CalendarError("failed");
      }
    },

    async remove(ref: CalendarEventRef): Promise<CalendarWriteResult> {
      try {
        const before = await fetchEvent(ref);
        if (hasGuests(before)) throw new CalendarError("has_guests");
        const etag = str(before["@odata.etag"]);
        await request("DELETE", eventPath(ref), {
          ...(etag ? { ifMatch: etag } : {}),
          write: true,
        });
        return {
          ref,
          undo: { kind: "recreate_deleted", calendar: ref.calendar, uid: ref.uid, ics: storedFields(before) },
        };
      } catch (err) {
        throw err instanceof CalendarError ? err : new CalendarError("failed");
      }
    },

    async applyUndo(undo: CalendarUndo): Promise<void> {
      try {
        const ref: CalendarEventRef = { calendar: undo.calendar, uid: undo.uid };
        if (undo.kind === "delete_created") {
          await request("DELETE", eventPath(ref), {
            ...(undo.etag ? { ifMatch: undo.etag } : {}),
            write: true,
          });
          return;
        }
        if (undo.kind === "restore_previous") {
          const stored = parseStored(undo.ics);
          await request("PATCH", eventPath(ref), {
            body: { ...stored },
            ...(undo.etag ? { ifMatch: undo.etag } : {}),
            write: true,
          });
          return;
        }
        const stored = parseStored(undo.ics);
        await request("POST", `/me/calendars/${encodeURIComponent(undo.calendar)}/events`, {
          body: {
            subject: stored.subject ?? "",
            start: stored.start,
            end: stored.end,
            isAllDay: stored.isAllDay === true,
            ...(stored.location ? { location: stored.location } : {}),
            transactionId: newTransactionId(),
          },
          write: true,
        });
      } catch (err) {
        throw err instanceof CalendarError ? err : new CalendarError("failed");
      }
    },

    async close(): Promise<void> {
      // Fetch keeps no long-lived connection; nothing to release.
    },
  };

  // CAL-FREEBUSY-01: getSchedule is only offered when the account address is known.
  if (deps.user !== undefined) {
    const user = deps.user;
    session.schedule = async (q: { from: string; to: string }): Promise<Array<{ start: string; end: string }>> => {
      try {
        const utc = (day: string) => ({ dateTime: localMidnightIso(day).slice(0, 19), timeZone: "UTC" });
        const json = await request("POST", "/me/calendar/getSchedule", {
          body: { schedules: [user], startTime: utc(q.from), endTime: utc(q.to), availabilityViewInterval: 30 },
        });
        const value = (json as { value?: unknown })?.value;
        const first = Array.isArray(value) ? (value as Array<{ scheduleItems?: unknown; error?: unknown }>)[0] : undefined;
        // A 200 can still carry a per-schedule error; either way there is no busy data to call free.
        if (!first || first.error || !Array.isArray(first.scheduleItems)) throw new CalendarError("failed");
        return (first.scheduleItems as Array<{ status?: unknown; start?: GraphDateTime; end?: GraphDateTime }>).flatMap((item) => {
          if (typeof item.status !== "string") throw new CalendarError("failed");
          // Only "free" is free: "unknown" or a status added later counts as busy.
          if (item.status === "free") return [];
          // Graph answers in UTC with no Z, which would otherwise be read as hub-local.
          const start = toUtcIso(item.start?.dateTime);
          const end = toUtcIso(item.end?.dateTime);
          if (!start || !end) throw new CalendarError("failed");
          return [{ start, end }];
        });
      } catch (err) {
        throw err instanceof CalendarError ? err : new CalendarError("failed");
      }
    };
  }

  // Reply to an invitation: mails the organizer, so the tool always puts a card in front of it.
  session.rsvp = async (ref: CalendarEventRef, response: "accept" | "decline" | "maybe"): Promise<CalendarWriteResult> => {
    try {
      // A 200, 202 or 204 is success; a 404 maps to failed through the shared status mapping.
      await request("POST", `/me/events/${encodeURIComponent(ref.uid)}/${rsvpAction(response)}`, {
        body: { sendResponse: true },
        write: true,
      });
      // The undo is a placeholder: the journal marks an rsvp entry as not undoable.
      return { ref, undo: { kind: "restore_previous", calendar: ref.calendar, uid: ref.uid } };
    } catch (err) {
      throw err instanceof CalendarError ? err : new CalendarError("failed");
    }
  };

  return session;
}
