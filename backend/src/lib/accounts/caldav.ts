/** CAL-DAV-01: the CalDAV adapter behind the CalendarSession seam.
 * Only adapter in the repo that imports tsdav and ical.js. Everything that
 * crosses the seam is a CalendarInfo, a CalendarEvent, or a CalendarError
 * whose message is only the kind string: never server text, never the
 * secret, no logging. */

import ICAL from "ical.js";
import { DAVClient } from "tsdav";

import {
  CalendarCreds,
  CalendarError,
  CalendarEvent,
  CalendarFailureKind,
  CalendarInfo,
  CalendarSession,
  EVENT_LIMIT,
} from "./calendarSession";

export interface CaldavPreset {
  serverUrl: string;
}

export const ICLOUD_CALDAV_PRESET: CaldavPreset = { serverUrl: "https://caldav.icloud.com" };

/** Minimal tsdav calendar surface the adapter uses, so tests can inject a fake. */
export interface DavCalendarLike {
  url: string;
  displayName?: unknown;
  resourcetype?: unknown; // tsdav gives an array of names or an object keyed by name
}

export interface DavObjectLike {
  url: string;
  data?: unknown;
}

export interface DavClientLike {
  login(): Promise<void>;
  fetchCalendars(): Promise<DavCalendarLike[]>;
  fetchCalendarObjects(p: {
    calendar: DavCalendarLike;
    timeRange: { start: string; end: string };
  }): Promise<DavObjectLike[]>;
}

/** A subscribed calendar is read-only home material. */
export function isReadOnly(cal: DavCalendarLike): boolean {
  const rt = cal.resourcetype;
  if (Array.isArray(rt)) {
    return rt.some((n) => typeof n === "string" && n.toLowerCase() === "subscribed");
  }
  if (rt && typeof rt === "object") {
    return Object.keys(rt).some((k) => k.toLowerCase() === "subscribed");
  }
  return false;
}

export interface ExpandedEvent {
  uid: string;
  title: string;
  start: Date;
  end: Date;
  allDay: boolean;
  location?: string;
}

const MAX_OCCURRENCES_PER_EVENT = 500;

/** Expand an iCalendar object into occurrences overlapping [from, to).
 * Recurring masters are expanded via ICAL.Event iteration, capped at 500 per event. */
export function expandEvents(icsText: string, from: Date, to: Date): ExpandedEvent[] {
  const out: ExpandedEvent[] = [];
  const comp = new ICAL.Component(ICAL.parse(icsText));
  const vevents = comp.getAllSubcomponents("vevent");
  for (const vevent of vevents) {
    // RECURRENCE-ID marks an override; the master already covers its series here.
    if (vevent.getFirstProperty("recurrence-id")) continue;
    const event = new ICAL.Event(vevent);
    const uid = typeof event.uid === "string" ? event.uid : "";
    const title = typeof event.summary === "string" ? event.summary : "";
    const location = typeof event.location === "string" && event.location ? event.location : undefined;
    const push = (start: Date, end: Date, allDay: boolean) => {
      out.push({ uid, title, start, end, allDay, ...(location ? { location } : {}) });
    };
    if (event.isRecurring()) {
      const iterator = event.iterator();
      let next: ICAL.Time | undefined | null;
      for (let count = 0; count < MAX_OCCURRENCES_PER_EVENT; count++) {
        next = iterator.next();
        if (!next) break;
        const details = event.getOccurrenceDetails(next);
        const start = details.startDate.toJSDate();
        const end = details.endDate.toJSDate();
        if (start >= to) break;
        if (end > from) push(start, end, details.startDate.isDate);
      }
    } else {
      const start = event.startDate.toJSDate();
      const end = event.endDate.toJSDate();
      if (start < to && end > from) {
        push(start, end, event.startDate.isDate);
      }
    }
  }
  return out;
}

/** Classify any thrown error into a CalendarFailureKind without keeping its text. */
export function classifyError(err: unknown): CalendarFailureKind {
  const e = err as {
    status?: unknown;
    statusCode?: unknown;
    response?: { status?: unknown };
    code?: unknown;
    name?: unknown;
    message?: unknown;
  };
  const statuses = [e?.status, e?.statusCode, e?.response?.status];
  if (statuses.some((s) => s === 401 || s === 403)) return "not_connected";
  const message = typeof e?.message === "string" ? e.message : "";
  if (/unauthori[sz]ed|authentication|credentials/i.test(message)) return "not_connected";
  if (typeof e?.code === "string" && /^(ETIMEDOUT|ECONNRESET|ENOTFOUND|EAI_AGAIN)$/.test(e.code)) {
    return "timed_out";
  }
  if (typeof e?.name === "string" && /^(AbortError|TimeoutError)$/.test(e.name)) return "timed_out";
  if (/timeout|timed out|abort/i.test(message)) return "timed_out";
  return "failed";
}

/** Map any thrown error to a CalendarError. The kind is the only thing kept. */
export function toCalendarError(err: unknown): CalendarError {
  if (err instanceof CalendarError) return err;
  return new CalendarError(classifyError(err));
}

function objectDataToText(data: unknown): string | undefined {
  if (typeof data === "string") return data;
  if (data instanceof Uint8Array) return new TextDecoder().decode(data);
  return undefined;
}

function calendarName(cal: DavCalendarLike): string {
  return typeof cal.displayName === "string" && cal.displayName ? cal.displayName : "Calendar";
}

export function openCaldavSession(
  creds: CalendarCreds,
  preset: CaldavPreset,
  deps?: {
    createClient?: (opts: { serverUrl: string; user: string; secret: string }) => DavClientLike;
  },
): Promise<CalendarSession> {
  return (async (): Promise<CalendarSession> => {
    const client: DavClientLike =
      deps?.createClient?.({ serverUrl: preset.serverUrl, user: creds.user, secret: creds.secret }) ??
      (new DAVClient({
        serverUrl: preset.serverUrl,
        credentials: { username: creds.user, password: creds.secret },
        authMethod: "Basic",
        defaultAccountType: "caldav",
      }) as unknown as DavClientLike);

    // Login happens lazily once on first use.
    let loginPromise: Promise<void> | undefined;
    const ensureLogin = async (): Promise<void> => {
      if (!loginPromise) {
        loginPromise = client.login().catch((err: unknown) => {
          loginPromise = undefined;
          throw toCalendarError(err);
        });
      }
      await loginPromise;
    };

    const session: CalendarSession = {
      async calendars(): Promise<CalendarInfo[]> {
        try {
          await ensureLogin();
          const cals = await client.fetchCalendars();
          return cals.map((cal) => ({
            id: cal.url,
            name: calendarName(cal),
            readOnly: isReadOnly(cal),
          }));
        } catch (err) {
          throw toCalendarError(err);
        }
      },

      async list(q: { from: string; to: string; calendar?: string }): Promise<CalendarEvent[]> {
        try {
          await ensureLogin();
          const cals = await client.fetchCalendars();
          const targets = q.calendar ? cals.filter((cal) => cal.url === q.calendar) : cals;
          const from = new Date(q.from);
          const to = new Date(q.to);
          const rows: CalendarEvent[] = [];
          for (const cal of targets) {
            const objects = await client.fetchCalendarObjects({
              calendar: cal,
              timeRange: { start: q.from, end: q.to },
            });
            const readOnly = isReadOnly(cal);
            for (const obj of objects) {
              const text = objectDataToText(obj.data);
              if (text === undefined) continue;
              for (const ev of expandEvents(text, from, to)) {
                rows.push({
                  id: "",
                  calendar: cal.url,
                  title: ev.title,
                  start: ev.start.toISOString(),
                  end: ev.end.toISOString(),
                  allDay: ev.allDay,
                  ...(ev.location !== undefined ? { location: ev.location } : {}),
                  readOnly,
                });
              }
            }
          }
          rows.sort((a, b) => a.start.localeCompare(b.start));
          const page = rows.slice(0, EVENT_LIMIT);
          return page.map((ev, i) => ({ ...ev, id: `e${i + 1}` }));
        } catch (err) {
          throw toCalendarError(err);
        }
      },

      async close(): Promise<void> {
        // tsdav keeps no long-lived connection; nothing to release.
      },
    };

    return session;
  })();
}
