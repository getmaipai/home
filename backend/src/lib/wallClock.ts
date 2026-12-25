/** Wall clock fields for a timestamp in a person's configured time zone. */
export function wallClockParts(now: Date, zone?: string): { hour: number; minute: number; year: number; month: number; day: number; weekday: number } {
  const tz = validTimeZone(zone) ? zone! : Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en-US", { timeZone: tz, hourCycle: "h23", hour: "2-digit", minute: "2-digit", year: "numeric", month: "2-digit", day: "2-digit", weekday: "short" }).formatToParts(now).map((p) => [p.type, p.value]));
  return { hour: Number(parts.hour), minute: Number(parts.minute), year: Number(parts.year), month: Number(parts.month), day: Number(parts.day), weekday: ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].indexOf(parts.weekday!) };
}
export function wallClockMinutes(now: Date, zone?: string): number { const p = wallClockParts(now, zone); return p.hour * 60 + p.minute; }
export function validTimeZone(zone: unknown): zone is string {
  if (typeof zone !== "string" || !zone) return false;
  try { new Intl.DateTimeFormat("en-US", { timeZone: zone }); return true; } catch { return false; }
}

function zoneOffsetMs(instant: number, zone?: string): number {
  const at = Math.floor(instant / 60_000) * 60_000;
  const p = wallClockParts(new Date(at), zone);
  return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute) - at;
}

/** The first instant after `notBefore` at which the wall clock in `zone` reads the given date and minutes after midnight. A day number past the
 * month's end rolls over. A time that happens twice (clocks go back) gives its first occurrence after `notBefore`; one that does not exist
 * (clocks go forward) gives the moment the clock jumps past it. */
export function instantAtLocal(zone: string | undefined, year: number, month: number, day: number, minutes: number, notBefore: Date): Date {
  const T = Date.UTC(year, month - 1, day, 0, minutes);
  const before = zoneOffsetMs(T - 86_400_000, zone);
  const after = zoneOffsetMs(T + 86_400_000, zone);
  const valid = [...new Set([before, after])].map((off) => T - off).filter((c) => zoneOffsetMs(c, zone) === T - c).sort((a, b) => a - b);
  const later = valid.find((c) => c > notBefore.getTime());
  if (later !== undefined) return new Date(later);
  if (valid.length > 0) return new Date(valid[valid.length - 1]!);
  // Nonexistent local time: the clock jumps over it; find the minute the offset changes.
  const start = T - before - 120 * 60_000;
  for (let t = start; t <= T - before + 120 * 60_000; t += 60_000) if (zoneOffsetMs(t, zone) !== before) return new Date(t);
  return new Date(T - before);
}
