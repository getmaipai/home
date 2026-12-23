import { formatDate } from "@/lib/format";

/** ISO weekday 1 (Monday) to 7. */
export const SCHEDULE_DAYS = [1, 2, 3, 4, 5, 6, 7];
/** A short day name from the reader's own locale (5 January 2026 was a Monday). */
export const dayName = (day: number): string => formatDate(new Date(2026, 0, 4 + day).toISOString(), { weekday: "short" });
