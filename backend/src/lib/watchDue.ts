const HOUR_MS = 3_600_000;

/** True when a daytime watch should run now. */
export function watchDue(lastRunAt: string | null, everyHours: number, now: Date): boolean {
  const hour = now.getHours();
  if (hour < 7 || hour >= 21) return false;

  const intervalMs = Math.max(everyHours, 1) * HOUR_MS;

  if (lastRunAt === null) return true;

  const last = new Date(lastRunAt);
  if (Number.isNaN(last.getTime())) return true;

  return now.getTime() - last.getTime() >= intervalMs;
}
