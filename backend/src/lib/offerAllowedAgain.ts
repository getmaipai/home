const THIRTY_DAYS_MS = 30 * 24 * 60 * 60 * 1000;

export function offerAllowedAgain(declinedAt: string | null, now: number): boolean {
  if (declinedAt === null) return true;
  const declinedMs = Date.parse(declinedAt);
  if (Number.isNaN(declinedMs)) return false;
  return now - declinedMs >= THIRTY_DAYS_MS;
}
