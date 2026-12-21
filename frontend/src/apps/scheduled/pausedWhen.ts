const DAY_NAMES = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

/** Formats a 24h "HH:MM" time as a 12h clock like "6:00 PM". */
export function formatClock(time: string): string {
  const [hourText, minute] = time.split(":");
  const hour = Number(hourText);
  const suffix = hour < 12 ? "AM" : "PM";
  const hour12 = hour % 12 === 0 ? 12 : hour % 12;
  return `${hour12}:${minute} ${suffix}`;
}

/** Describes when a repeating schedule runs: day names, then the time. */
export function pausedWhen(time: string, days: number[] | null): string {
  const clock = formatClock(time);
  const unique = [...new Set(days ?? [])].filter((day) => day >= 1 && day <= 7).sort((a, b) => a - b);
  if (unique.length === 0) return clock;
  if (unique.length === 7) return `Every day, ${clock}`;
  return `${unique.map((day) => DAY_NAMES[day - 1]).join(", ")}, ${clock}`;
}