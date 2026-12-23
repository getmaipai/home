export function waitedFor(since: string, now: number): string | null {
  const then = Date.parse(since);
  if (Number.isNaN(then)) return null;

  const seconds = Math.floor((now - then) / 1000);
  if (seconds < 60) return "less than a minute";

  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes} ${minutes === 1 ? "minute" : "minutes"}`;

  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} ${hours === 1 ? "hour" : "hours"}`;

  const days = Math.floor(hours / 24);
  return `${days} ${days === 1 ? "day" : "days"}`;
}

/** "Waiting 3 hours": the line an approval or question card shows. Null when the time is unreadable. */
export function waitingLine(since: string, now: number = Date.now()): string | null {
  const waited = waitedFor(since, now);
  return waited ? `Waiting ${waited}` : null;
}
