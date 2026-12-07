/** CAL-DAV-01: the calendar session seam. Pure types only, no tsdav or ical.js import.
 * Home holds a CalendarSession per read; the CalDAV adapter in caldav.ts is the
 * only implementation. Errors crossing the seam are CalendarError with a kind,
 * and the message is only the kind string: never server text, never the secret. */

export type CalendarFailureKind = "not_connected" | "timed_out" | "failed";

export class CalendarError extends Error {
  kind: CalendarFailureKind;
  constructor(kind: CalendarFailureKind) {
    super(kind);
    this.name = "CalendarError";
    this.kind = kind;
  }
}

export interface CalendarCreds {
  user: string;
  secret: string;
}

export interface CalendarInfo {
  id: string;
  name: string;
  readOnly: boolean;
}

export interface CalendarEvent {
  id: string; // short ids "e1".."e20"
  calendar: string; // CalendarInfo.id
  title: string;
  start: string; // ISO
  end: string; // ISO
  allDay: boolean;
  location?: string;
  readOnly: boolean;
}

export interface CalendarSession {
  calendars(): Promise<CalendarInfo[]>;
  /** At most EVENT_LIMIT events, sorted by start, recurrences expanded inside [from, to). */
  list(q: { from: string; to: string; calendar?: string }): Promise<CalendarEvent[]>;
  close(): Promise<void>;
}

export const EVENT_LIMIT = 20;
