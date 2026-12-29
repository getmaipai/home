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
import type { TokenSource } from "./mailSession";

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
  etag?: string;
}

/** Minimal tsdav write response the adapter inspects. */
export interface DavWriteResponseLike {
  ok: boolean;
  status: number;
  headers?: { get(name: string): string | null };
}

export interface DavClientLike {
  login(): Promise<void>;
  fetchCalendars(): Promise<DavCalendarLike[]>;
  fetchCalendarObjects(p: {
    calendar: DavCalendarLike;
    timeRange?: { start: string; end: string };
    urlFilter?: (url: string) => boolean;
  }): Promise<DavObjectLike[]>;
  /** Write operations; tsdav resolves on 4xx, so callers must check res.ok. Optional so read-only fakes stay valid. */
  createCalendarObject?(p: {
    calendar: DavCalendarLike;
    iCalString: string;
    filename: string;
    headers?: Record<string, string>;
  }): Promise<DavWriteResponseLike>;
  updateCalendarObject?(p: {
    calendarObject: { url: string; data?: unknown; etag?: string };
    headers?: Record<string, string>;
  }): Promise<DavWriteResponseLike>;
  deleteCalendarObject?(p: {
    calendarObject: { url: string; data?: unknown; etag?: string };
    headers?: Record<string, string>;
  }): Promise<DavWriteResponseLike>;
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

/** How far one series is walked from its first date: 54 years of daily events. */
const MAX_ITERATIONS_PER_EVENT = 20_000;

/** A time whose named zone the object does not define is read as hub-local, so its instant is unknown. */
function unknownZone(vevent: ICAL.Component): boolean {
  const event = new ICAL.Event(vevent);
  return ([["dtstart", event.startDate], ["dtend", event.endDate]] as const).some(
    ([name, time]) => vevent.getFirstProperty(name)?.getParameter("tzid") !== undefined && time.zone?.tzid === "floating",
  );
}

/** Expand an iCalendar object into occurrences overlapping [from, to).
 * Recurring masters are expanded via ICAL.Event iteration; a moved occurrence (RECURRENCE-ID) is read from its own
 * component. `strict` throws "failed" where the busy time cannot be read completely. */
export function expandEvents(icsText: string, from: Date, to: Date, strict = false): ExpandedEvent[] {
  const out: ExpandedEvent[] = [];
  const comp = new ICAL.Component(ICAL.parse(icsText));
  const vevents = comp.getAllSubcomponents("vevent");
  for (const vevent of vevents) {
    const override = vevent.getFirstProperty("recurrence-id");
    if (strict && (unknownZone(vevent) || override?.getParameter("range") !== undefined)) throw new CalendarError("failed");
    const event = new ICAL.Event(vevent);
    const uid = typeof event.uid === "string" ? event.uid : "";
    const push = (source: ICAL.Event, startTime: ICAL.Time, endTime: ICAL.Time) => {
      const start = startTime.toJSDate();
      const end = endTime.toJSDate();
      if (!(start < to && end > from)) return;
      const title = typeof source.summary === "string" ? source.summary : "";
      const location = typeof source.location === "string" && source.location ? source.location : undefined;
      out.push({ uid, title, start, end, allDay: startTime.isDate, ...(location ? { location } : {}) });
    };
    if (override) {
      if (String(vevent.getFirstPropertyValue("status") ?? "").toUpperCase() !== "CANCELLED") push(event, event.startDate, event.endDate);
    } else if (event.isRecurring()) {
      const iterator = event.iterator();
      let ended = false;
      for (let count = 0; count < MAX_ITERATIONS_PER_EVENT; count++) {
        const next: ICAL.Time | undefined | null = iterator.next();
        if (!next || next.toJSDate() >= to) {
          ended = true;
          break;
        }
        const details = event.getOccurrenceDetails(next);
        // An overridden occurrence is pushed by its own component above.
        if (details.item === event) push(event, details.startDate, details.endDate);
      }
      if (strict && !ended) throw new CalendarError("failed");
    } else {
      push(event, event.startDate, event.endDate);
    }
  }
  return out;
}

/** The day of a DATE value: ical.js gives it as local midnight, so read it back with the local getters. */
const dayOfDate = (d: Date): string => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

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
  // An OAuthError from a token source maps expired -> not_connected, timed_out ->
  // timed_out, anything else -> failed. Duck-typed so no import cycle with oauth.ts.
  const e = err as { name?: unknown; kind?: unknown };
  if (e && typeof e === "object" && e.name === "OAuthError" && typeof e.kind === "string") {
    if (e.kind === "expired") return new CalendarError("not_connected");
    if (e.kind === "timed_out") return new CalendarError("timed_out");
    return new CalendarError("failed");
  }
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

const CALENDAR_CONTENT_TYPE = "text/calendar; charset=utf-8";

/** Map a non-ok write response to a CalendarError kind. Never keeps server text. */
function failureKindForStatus(status: number): CalendarFailureKind {
  if (status === 412 || status === 409) return "conflict";
  if (status === 401 || status === 403) return "not_connected";
  return "failed";
}

function ensureOk(res: DavWriteResponseLike): void {
  if (!res.ok) throw new CalendarError(failureKindForStatus(res.status));
}

function responseEtag(res: DavWriteResponseLike): string | undefined {
  const etag = res.headers?.get("etag");
  return typeof etag === "string" && etag ? etag : undefined;
}

/** An ICAL.Time for an ISO string; allDay produces a DATE value, otherwise UTC date-time. */
function icsTimeFromIso(iso: string, allDay: boolean): ICAL.Time {
  if (allDay) {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) throw new CalendarError("failed");
    return new ICAL.Time({ year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, day: d.getUTCDate(), isDate: true }, ICAL.TimezoneService.get("floating"));
  }
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) throw new CalendarError("failed");
  return ICAL.Time.fromJSDate(d, true);
}

/** Build a minimal VCALENDAR with one VEVENT for a new event. Pure; built with ical.js. */
export function buildEventIcs(input: CalendarEventInput, uid: string): string {
  const vcal = new ICAL.Component(["vcalendar", [], []]);
  const vevent = new ICAL.Component(["vevent", [], []]);
  vevent.updatePropertyWithValue("uid", uid);
  vevent.updatePropertyWithValue("dtstamp", ICAL.Time.fromJSDate(new Date(), true));
  vevent.updatePropertyWithValue("summary", input.title);
  vevent.updatePropertyWithValue("dtstart", icsTimeFromIso(input.start, input.allDay));
  vevent.updatePropertyWithValue("dtend", icsTimeFromIso(input.end, input.allDay));
  if (input.location !== undefined) vevent.updatePropertyWithValue("location", input.location);
  vcal.addSubcomponent(vevent);
  vcal.updatePropertyWithValue("version", "2.0");
  vcal.updatePropertyWithValue("prodid", "-//MaiPai//Home//EN");
  return vcal.toString();
}

/** A located VEVENT inside its parsed object, plus the raw object fields needed to rewrite it. */
interface LocatedEvent {
  obj: DavObjectLike;
  comp: ICAL.Component;
  vevent: ICAL.Component;
  text: string;
  etag?: string;
}

/** Serialize the mutated component tree; every unknown property and subcomponent survives. */
function serializeLocated(located: LocatedEvent): string {
  return located.comp.toString();
}

export function openCaldavSession(
  creds: CalendarCreds,
  preset: CaldavPreset,
  deps?: {
    createClient?: (opts: {
      serverUrl: string;
      user: string;
      secret: string;
      tokenSource?: TokenSource;
    }) => DavClientLike;
    /** Called per request through the client's auth function; failures map to CalendarError kinds. */
    tokenSource?: TokenSource;
  },
): Promise<CalendarSession> {
  return (async (): Promise<CalendarSession> => {
    const clientOpts = {
      serverUrl: preset.serverUrl,
      user: creds.user,
      secret: creds.secret,
      ...(deps?.tokenSource ? { tokenSource: deps.tokenSource } : {}),
    };
    // OAuth builds a bearer header per request through the token source, so an expired
    // access token refreshes before every call; password auth stays on Basic.
    const oauthClientOpts = deps?.tokenSource
      ? {
          authMethod: "Custom" as const,
          authFunction: async () => ({ Authorization: "Bearer " + (await deps.tokenSource!()) }),
          credentials: { username: creds.user },
        }
      : {
          authMethod: "Basic" as const,
          credentials: { username: creds.user, password: creds.secret },
        };
    const client: DavClientLike =
      deps?.createClient?.(clientOpts) ??
      (new DAVClient({
        serverUrl: preset.serverUrl,
        ...oauthClientOpts,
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

    /** Find the stored object whose first-parseable VEVENT UID matches, checking guests and access. */
    const locate = async (ref: CalendarEventRef): Promise<LocatedEvent> => {
      const cals = await client.fetchCalendars();
      const cal = cals.find((c) => c.url === ref.calendar);
      if (!cal) throw new CalendarError("failed");
      if (isReadOnly(cal)) throw new CalendarError("read_only");
      const objects = await client.fetchCalendarObjects({ calendar: cal });
      for (const obj of objects) {
        const text = objectDataToText(obj.data);
        if (text === undefined) continue;
        let comp: ICAL.Component;
        try {
          comp = new ICAL.Component(ICAL.parse(text));
        } catch {
          continue;
        }
        const vevent = comp.getAllSubcomponents("vevent").find(
          (v) => v.getFirstPropertyValue("uid") === ref.uid,
        );
        if (vevent) {
          return { obj, comp, vevent, text, ...(obj.etag !== undefined ? { etag: obj.etag } : {}) };
        }
      }
      throw new CalendarError("failed");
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

      async list(q: { from: string; to: string; calendar?: string; strict?: boolean }): Promise<CalendarEvent[]> {
        try {
          await ensureLogin();
          const cals = await client.fetchCalendars();
          const targets = q.calendar ? cals.filter((cal) => cal.url === q.calendar) : cals;
          const from = new Date(q.from);
          const to = new Date(q.to);
          if (q.strict && targets.length === 0) throw new CalendarError("failed");
          const rows: CalendarEvent[] = [];
          for (const cal of targets) {
            const objects = await client.fetchCalendarObjects({
              calendar: cal,
              timeRange: { start: q.from, end: q.to },
              // tsdav silently drops objects not named ".ics"; a strict read takes every object in the answer.
              ...(q.strict ? { urlFilter: (url: string) => !url.endsWith("/") } : {}),
            });
            const readOnly = isReadOnly(cal);
            for (const obj of objects) {
              const text = objectDataToText(obj.data);
              if (text === undefined) {
                if (q.strict) throw new CalendarError("failed");
                continue;
              }
              for (const ev of expandEvents(text, from, to, q.strict)) {
                rows.push({
                  id: "",
                  calendar: cal.url,
                  title: ev.title,
                  start: ev.allDay ? dayOfDate(ev.start) : ev.start.toISOString(),
                  end: ev.allDay ? dayOfDate(ev.end) : ev.end.toISOString(),
                  allDay: ev.allDay,
                  ...(ev.location !== undefined ? { location: ev.location } : {}),
                  readOnly,
                  uid: ev.uid,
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

      async add(input: CalendarEventInput): Promise<CalendarWriteResult> {
        try {
          await ensureLogin();
          const cals = await client.fetchCalendars();
          const cal = cals.find((c) => c.url === input.calendar);
          if (!cal) throw new CalendarError("failed");
          if (isReadOnly(cal)) throw new CalendarError("read_only");
          const uid = crypto.randomUUID();
          const icsText = buildEventIcs(input, uid);
          const create = client.createCalendarObject;
          if (!create) throw new CalendarError("failed");
          const res = await create.call(client, {
            calendar: cal,
            iCalString: icsText,
            filename: `${uid}.ics`,
            headers: { "If-None-Match": "*", "Content-Type": CALENDAR_CONTENT_TYPE },
          });
          ensureOk(res);
          const ref: CalendarEventRef = { calendar: input.calendar, uid };
          const etag = responseEtag(res);
          const undo: CalendarUndo = { kind: "delete_created", calendar: input.calendar, uid };
          return { ref, ...(etag !== undefined ? { etag } : {}), undo };
        } catch (err) {
          throw toCalendarError(err);
        }
      },

      async change(ref: CalendarEventRef, patch: CalendarEventPatch): Promise<CalendarWriteResult> {
        try {
          await ensureLogin();
          const located = await locate(ref);
          if (located.vevent.getFirstProperty("attendee")) throw new CalendarError("has_guests");
          if (located.vevent.getFirstProperty("rrule")) {
            // Series edits are out of scope in v1.
            throw new CalendarError("failed");
          }
          const oldText = located.text;
          const dtStart = located.vevent.getFirstPropertyValue("dtstart") as ICAL.Time | null;
          const dtEnd = located.vevent.getFirstPropertyValue("dtend") as ICAL.Time | null;
          const currentAllDay = dtStart?.isDate ?? false;
          const allDay = patch.allDay ?? currentAllDay;
          if (patch.title !== undefined) located.vevent.updatePropertyWithValue("summary", patch.title);
          if (patch.start !== undefined || patch.allDay !== undefined) {
            const iso = patch.start ?? dtStart?.toJSDate().toISOString();
            if (!iso) throw new CalendarError("failed");
            located.vevent.updatePropertyWithValue("dtstart", icsTimeFromIso(iso, allDay));
          }
          if (patch.end !== undefined || patch.allDay !== undefined) {
            const iso = patch.end ?? dtEnd?.toJSDate().toISOString();
            if (!iso) throw new CalendarError("failed");
            located.vevent.updatePropertyWithValue("dtend", icsTimeFromIso(iso, allDay));
          }
          if (patch.location !== undefined) located.vevent.updatePropertyWithValue("location", patch.location);
          const sequence = Number(located.vevent.getFirstPropertyValue("sequence") ?? 0) || 0;
          located.vevent.updatePropertyWithValue("sequence", sequence + 1);
          located.vevent.updatePropertyWithValue("last-modified", ICAL.Time.fromJSDate(new Date(), true));
          const newIcs = serializeLocated(located);
          if (!located.etag) throw new CalendarError("conflict");
          const update = client.updateCalendarObject;
          if (!update) throw new CalendarError("failed");
          const res = await update.call(client, {
            calendarObject: { url: located.obj.url, data: newIcs, etag: located.etag },
            headers: { "If-Match": located.etag, "Content-Type": CALENDAR_CONTENT_TYPE },
          });
          ensureOk(res);
          const etag = responseEtag(res);
          const undo: CalendarUndo = {
            kind: "restore_previous",
            calendar: ref.calendar,
            uid: ref.uid,
            ics: oldText,
            ...(etag !== undefined ? { etag } : {}),
          };
          return { ref, ...(etag !== undefined ? { etag } : {}), undo };
        } catch (err) {
          throw toCalendarError(err);
        }
      },

      async remove(ref: CalendarEventRef): Promise<CalendarWriteResult> {
        try {
          await ensureLogin();
          const located = await locate(ref);
          if (located.vevent.getFirstProperty("attendee")) throw new CalendarError("has_guests");
          const del = client.deleteCalendarObject;
          if (!del) throw new CalendarError("failed");
          const res = await del.call(client, {
            calendarObject: { url: located.obj.url, data: undefined, ...(located.etag ? { etag: located.etag } : {}) },
            ...(located.etag ? { headers: { "If-Match": located.etag } } : {}),
          });
          ensureOk(res);
          const undo: CalendarUndo = {
            kind: "recreate_deleted",
            calendar: ref.calendar,
            uid: ref.uid,
            ics: located.text,
          };
          return { ref, undo };
        } catch (err) {
          throw toCalendarError(err);
        }
      },

      async applyUndo(undo: CalendarUndo): Promise<void> {
        try {
          await ensureLogin();
          const cals = await client.fetchCalendars();
          const cal = cals.find((c) => c.url === undo.calendar);
          if (!cal) throw new CalendarError("failed");
          if (undo.kind === "delete_created") {
            const located = await locate({ calendar: undo.calendar, uid: undo.uid });
            const del = client.deleteCalendarObject;
            if (!del) throw new CalendarError("failed");
            const res = await del.call(client, {
              calendarObject: {
                url: located.obj.url,
                data: undefined,
                ...(located.etag ? { etag: located.etag } : {}),
              },
              ...(located.etag ? { headers: { "If-Match": located.etag } } : {}),
            });
            ensureOk(res);
          } else if (undo.kind === "restore_previous") {
            if (!undo.ics) throw new CalendarError("failed");
            const located = await locate({ calendar: undo.calendar, uid: undo.uid });
            if (undo.etag && located.etag && undo.etag !== located.etag) {
              throw new CalendarError("conflict");
            }
            const matchEtag = undo.etag ?? located.etag;
            const update = client.updateCalendarObject;
            if (!update) throw new CalendarError("failed");
            const res = await update.call(client, {
              calendarObject: {
                url: located.obj.url,
                data: undo.ics,
                ...(matchEtag !== undefined ? { etag: matchEtag } : {}),
              },
              ...(matchEtag !== undefined
                ? { headers: { "If-Match": matchEtag, "Content-Type": CALENDAR_CONTENT_TYPE } }
                : {}),
            });
            ensureOk(res);
          } else {
            if (!undo.ics) throw new CalendarError("failed");
            const create = client.createCalendarObject;
            if (!create) throw new CalendarError("failed");
            const res = await create.call(client, {
              calendar: cal,
              iCalString: undo.ics,
              filename: `${undo.uid}.ics`,
              headers: { "If-None-Match": "*", "Content-Type": CALENDAR_CONTENT_TYPE },
            });
            ensureOk(res);
          }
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
