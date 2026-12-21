const DAY_SECONDS = 86400;

/** Whole seconds a push should stay valid: until the card expires, or a day by default. */
export function pushTtlSeconds(expiresAt: string | null, now: number): number {
  if (!expiresAt) return DAY_SECONDS;
  const expiry = Date.parse(expiresAt);
  if (Number.isNaN(expiry)) return DAY_SECONDS;
  const remaining = Math.floor((expiry - now) / 1000);
  return Math.min(DAY_SECONDS, Math.max(0, remaining));
}