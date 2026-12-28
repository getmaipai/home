/** CAL-FREEBUSY-01: open-slot computation over a CalendarSession. computeFree is pure;
 * freeSlots pulls busy data from the session (schedule where offered, else listed events). */

import { CalendarError, EVENT_LIMIT, type CalendarSession } from "./calendarSession";

/** One open slot, local naive "YYYY-MM-DDTHH:MM". */
export type FreeSlot = { start: string; end: string };

/** Range options. from and to are YYYY-MM-DD days and both are included. */
export type FreeOptions = {
  from: string;
  to: string;
  dayStart?: string;
  dayEnd?: string;
  minMinutes?: number;
  maxSlots?: number;
};

const MAX_DAYS = 62;
const MAX_SLOTS = 100;

/** Local midnight of a YYYY-MM-DD day. */
function dayStartMs(day: string): number {
  const [y, m, d] = day.split("-").map(Number);
  return new Date(y!, (m ?? 1) - 1, d ?? 1).getTime();
}

/** The instant a local day begins, for provider bounds: a bare date would be read as UTC. */
export function localMidnightIso(day: string): string {
  return new Date(dayStartMs(day)).toISOString();
}

/** Next calendar day of a YYYY-MM-DD string (DST-safe). */
function nextDay(day: string): string {
  const [y, m, d] = day.split("-").map(Number);
  const dt = new Date(y!, (m ?? 1) - 1, d ?? 1);
  dt.setDate(dt.getDate() + 1);
  return fmtDay(dt);
}

function fmtDay(dt: Date): string {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${dt.getFullYear()}-${p(dt.getMonth() + 1)}-${p(dt.getDate())}`;
}

/** Local "YYYY-MM-DDTHH:MM" of an instant. */
function fmtSlot(dt: Date): string {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${fmtDay(dt)}T${p(dt.getHours())}:${p(dt.getMinutes())}`;
}

/** Minutes past midnight for "HH:MM". */
function minutesOfDay(hhmm: string): number {
  const [h, m] = hhmm.split(":").map(Number);
  return (h ?? 0) * 60 + (m ?? 0);
}

/** Instant of "HH:MM" on the given local day. */
function atTime(dayMs: number, hhmm: string): number {
  return dayMs + minutesOfDay(hhmm) * 60_000;
}

/** Parse an event time: naive local or with Z/offset, always read back in local time. */
function eventTimeMs(raw: string): number | null {
  const t = new Date(raw).getTime();
  return Number.isNaN(t) ? null : t;
}

type EvLike = { start: string; end: string; allDay: boolean };

/** The calendar day of an all-day bound. CalDAV gives local midnight as an instant (the day before in UTC, east of
 * Greenwich); Google gives a bare date and Graph a UTC midnight, both of which already name the day. */
function allDayDay(raw: string): string {
  const at = new Date(raw);
  return raw.length > 10 && at.getHours() === 0 && at.getMinutes() === 0 ? fmtDay(at) : raw.slice(0, 10);
}

/** Does an all-day event (end date exclusive) touch this day? */
function allDayCovers(ev: EvLike, day: string): boolean {
  const startDay = allDayDay(ev.start);
  const rawEnd = allDayDay(ev.end);
  const endDay = rawEnd > startDay ? rawEnd : nextDay(startDay);
  return startDay <= day && day < endDay;
}

/** Gaps in the working window not covered by the events' busy time, per day from..to inclusive. */
export function computeFree(events: readonly EvLike[], opts: FreeOptions): FreeSlot[] {
  const dayStart = opts.dayStart ?? "08:00";
  const dayEnd = opts.dayEnd ?? "20:00";
  const minMs = (opts.minMinutes ?? 30) * 60_000;
  const maxSlots = opts.maxSlots ?? MAX_SLOTS;
  const slots: FreeSlot[] = [];
  // Busy time that cannot be read is never counted as free.
  for (const ev of events) {
    if (eventTimeMs(ev.start) === null || eventTimeMs(ev.end) === null) throw new CalendarError("failed");
  }

  let day = opts.from;
  for (let n = 0; n < MAX_DAYS && day <= opts.to; n += 1) {
    const ms = dayStartMs(day);
    const ws = atTime(ms, dayStart);
    const we = atTime(ms, dayEnd);
    const busy: Array<[number, number]> = [];
    let blockedAllDay = false;
    for (const ev of events) {
      if (ev.allDay) {
        if (allDayCovers(ev, day)) {
          blockedAllDay = true;
          break;
        }
        continue;
      }
      const s = eventTimeMs(ev.start)!;
      const e = eventTimeMs(ev.end)!;
      // Clip to this day's window; a multi-day timed event contributes one piece per day.
      const cs = Math.max(s, ws);
      const ce = Math.min(e, we);
      if (cs < ce) busy.push([cs, ce]);
    }
    if (!blockedAllDay && we > ws) {
      busy.sort((a, b) => a[0] - b[0]);
      const merged: Array<[number, number]> = [];
      for (const iv of busy) {
        const last = merged[merged.length - 1];
        if (last && iv[0] <= last[1]) last[1] = Math.max(last[1], iv[1]);
        else merged.push(iv);
      }
      let cursor = ws;
      for (const [bs, be] of merged) {
        if (bs - cursor >= minMs) slots.push({ start: fmtSlot(new Date(cursor)), end: fmtSlot(new Date(bs)) });
        cursor = Math.max(cursor, be);
        if (slots.length >= maxSlots) return slots;
      }
      if (we - cursor >= minMs) {
        slots.push({ start: fmtSlot(new Date(cursor)), end: fmtSlot(new Date(we)) });
        if (slots.length >= maxSlots) return slots;
      }
    }
    day = nextDay(day);
  }
  return slots;
}

/** Open slots for the range: the session's own schedule if it has one, else its listed events. Events are read
 * strictly, and a list page is capped, so a full page is read again day by day; a full day throws. */
export async function freeSlots(session: CalendarSession, opts: FreeOptions & { calendar?: string }): Promise<FreeSlot[]> {
  // list and schedule take to exclusive, opts.to is inclusive, so ask through the day after.
  const to = nextDay(opts.to);
  if (session.schedule) {
    const busy = await session.schedule({ from: opts.from, to });
    return computeFree(busy.map((b) => ({ start: b.start, end: b.end, allDay: false })), opts);
  }
  const read = (from: string, until: string) =>
    session.list({ from: localMidnightIso(from), to: localMidnightIso(until), calendar: opts.calendar, strict: true });
  let events = await read(opts.from, to);
  if (events.length >= EVENT_LIMIT) {
    events = [];
    for (let day = opts.from, n = 0; n < MAX_DAYS && day < to; day = nextDay(day), n += 1) {
      const rows = await read(day, nextDay(day));
      if (rows.length >= EVENT_LIMIT) throw new CalendarError("failed");
      events.push(...rows);
    }
  }
  return computeFree(events, opts);
}

/** The time both lists have free, dropping overlaps shorter than minMinutes. Both lists are sorted and disjoint. */
export function intersectFree(a: readonly FreeSlot[], b: readonly FreeSlot[], minMinutes = 30): FreeSlot[] {
  const out: FreeSlot[] = [];
  let i = 0;
  let j = 0;
  while (i < a.length && j < b.length) {
    const left = a[i]!;
    const right = b[j]!;
    const start = left.start > right.start ? left.start : right.start;
    const end = left.end < right.end ? left.end : right.end;
    if (new Date(end).getTime() - new Date(start).getTime() >= minMinutes * 60_000) out.push({ start, end });
    if (left.end < right.end) i += 1;
    else j += 1;
  }
  return out;
}
