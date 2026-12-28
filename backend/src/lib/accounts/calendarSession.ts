/** CAL-DAV-01: the calendar session seam. Pure types only, no tsdav or ical.js import.
 * Home holds a CalendarSession per read; the CalDAV adapter in caldav.ts is the
 * only implementation. Errors crossing the seam are CalendarError with a kind,
 * and the message is only the kind string: never server text, never the secret. */

export type CalendarFailureKind =
  | "not_connected"
  | "timed_out"
  | "failed"
  | "conflict"
  | "has_guests"
  | "read_only";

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
  /** the real event id (the ref's uid); the tool maps short ids to it */
  uid?: string;
}

/** Identifies a stored event: calendar is a CalendarInfo.id (the collection URL). */
export interface CalendarEventRef {
  calendar: string;
  uid: string;
}

/** Event to create. ISO strings; when allDay is true, start and end are date-only values. */
export interface CalendarEventInput {
  calendar: string;
  title: string;
  start: string;
  end: string;
  allDay: boolean;
  location?: string;
}

/** Partial edit of a stored event. ISO strings; allDay switches date vs date-time values. */
export interface CalendarEventPatch {
  title?: string;
  start?: string;
  end?: string;
  allDay?: boolean;
  location?: string;
}

/** What applyUndo must do to reverse a write. delete_created needs only calendar and uid. */
export interface CalendarUndo {
  kind: "delete_created" | "restore_previous" | "recreate_deleted";
  calendar: string;
  uid: string;
  /** Previous or deleted event text, for restore_previous and recreate_deleted. */
  ics?: string;
  /** New etag after the write, so a restore detects concurrent changes. */
  etag?: string;
}

export interface CalendarWriteResult {
  ref: CalendarEventRef;
  etag?: string;
  undo: CalendarUndo;
}

export interface CalendarSession {
  calendars(): Promise<CalendarInfo[]>;
  /** At most EVENT_LIMIT events, sorted by start, recurrences expanded inside [from, to). */
  /** `strict` is for free/busy: throw "failed" whenever something in the range cannot be read, never return less. */
  list(q: { from: string; to: string; calendar?: string; strict?: boolean }): Promise<CalendarEvent[]>;
  add(input: CalendarEventInput): Promise<CalendarWriteResult>;
  change(ref: CalendarEventRef, patch: CalendarEventPatch): Promise<CalendarWriteResult>;
  remove(ref: CalendarEventRef): Promise<CalendarWriteResult>;
  /** Busy intervals only, no titles. from and to are YYYY-MM-DD, to exclusive. Optional: not every provider offers it. */
  schedule?(q: { from: string; to: string }): Promise<Array<{ start: string; end: string }>>;
  /** Reply to an invitation. Mails the organizer, so callers always put a card in front of it. Optional. */
  rsvp?(ref: CalendarEventRef, response: "accept" | "decline" | "maybe"): Promise<CalendarWriteResult>;
  applyUndo(undo: CalendarUndo): Promise<void>;
  close(): Promise<void>;
}

export const EVENT_LIMIT = 20;
