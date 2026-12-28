/** CAL-FREEBUSY-01: open-slot computation over a CalendarSession. computeFree is pure;
 * freeSlots pulls busy data from the session (schedule where offered, else listed events). */

import { CalendarError, type CalendarEvent, type CalendarSession } from "./calendarSession";

/** One open slot, local naive "YYYY-MM-DDTHH:MM". */
export type FreeSlot = { start: string; end: string };

/** Range options. from and to are YYYY-MM-DD days and both are included. */
export type FreeOptions = {
  from: string;
  to: string;
  dayStart?: string;
  dayEnd?: string;
  minMinutes?: number;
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

/** Does an all-day event (end date exclusive) touch this day? */
function allDayCovers(ev: EvLike, day: string): boolean {
  const startDay = ev.start.slice(0, 10);
  const rawEnd = ev.end.slice(0, 10);
  const endDay = rawEnd > startDay ? rawEnd : nextDay(startDay);
  return startDay <= day && day < endDay;
}

/** Gaps in the working window not covered by the events' busy time, per day from..to inclusive. */
export function computeFree(events: readonly EvLike[], opts: FreeOptions): FreeSlot[] {
  const dayStart = opts.dayStart ?? "08:00";
  const dayEnd = opts.dayEnd ?? "20:00";
  const minMs = (opts.minMinutes ?? 30) * 60_000;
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
        if (slots.length >= MAX_SLOTS) return slots;
      }
      if (we - cursor >= minMs) {
        slots.push({ start: fmtSlot(new Date(cursor)), end: fmtSlot(new Date(we)) });
        if (slots.length >= MAX_SLOTS) return slots;
      }
    }
    day = nextDay(day);
  }
  return slots;
}

/** Open slots for the range: the session's own schedule if it has one, else its listed events. */
export async function freeSlots(session: CalendarSession, opts: FreeOptions & { calendar?: string }): Promise<FreeSlot[]> {
  // list and schedule take to exclusive, opts.to is inclusive, so ask through the day after.
  const to = nextDay(opts.to);
  if (session.schedule) {
    const busy = await session.schedule({ from: opts.from, to });
    return computeFree(busy.map((b) => ({ start: b.start, end: b.end, allDay: false })), opts);
  }
  const events: CalendarEvent[] = await session.list({ from: localMidnightIso(opts.from), to: localMidnightIso(to), calendar: opts.calendar });
  return computeFree(events, opts);
}
