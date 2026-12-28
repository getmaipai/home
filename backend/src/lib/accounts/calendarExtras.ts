import Holidays from "date-holidays";
import type { CalendarEvent } from "./calendarSession";

export type HolidayKind = "public" | "bank" | "market";
export function birthdayEvents(rows: readonly { name: string; birthday?: string }[]): CalendarEvent[] {
  return rows.flatMap((row, index) => {
    const match = row.birthday?.match(/^(?:--)?(\d{2})-(\d{2})$/) ?? row.birthday?.match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (!match) return [];
    const month = match.length === 3 ? match[1]! : match[2]!;
    const day = match.length === 3 ? match[2]! : match[3]!;
    const year = match.length === 3 ? "2000" : match[1]!;
    const date = `${year}-${month}-${day}`;
    if (Number.isNaN(Date.parse(`${date}T00:00:00`))) return [];
    return [{ id: `birthday-${index}`, calendar: "contacts", title: `${row.name}'s birthday`, start: date, end: date, allDay: true, readOnly: true }];
  });
}

/** Computes dates from the bundled date-holidays data; this function never makes a network request. */
export function holidayEvents(input: { country: string; subdivision?: string; kinds: HolidayKind[]; from: string; to: string }): CalendarEvent[] {
  const kept = input.kinds.filter((kind): kind is "public" | "bank" => kind === "public" || kind === "bank");
  if (!/^[A-Z]{2}$/.test(input.country) || kept.length === 0) return [];
  const years = [...new Set([Number(input.from.slice(0, 4)), Number(input.to.slice(0, 4))])];
  const dates = years.flatMap((year) => {
    const holidays = input.subdivision
      ? new Holidays(input.country, input.subdivision, { types: kept })
      : new Holidays(input.country, { types: kept });
    return holidays.getHolidays(year).filter((h) => kept.includes(h.type as "public" | "bank"));
  });
  // h.date already reads as the holiday country's own "YYYY-MM-DD hh:mm:ss"; converting it through the hub's
  // time zone to UTC would move the day.
  return dates.map((h) => ({ ...h, day: h.date.slice(0, 10) })).filter((h) => h.day >= input.from && h.day <= input.to).map((h, index) => {
    const day = h.day;
    return { id: `holiday-${index}`, calendar: "holidays", title: `${h.name} (${h.type} holiday)`, start: day, end: day, allDay: true, readOnly: true };
  });
}
