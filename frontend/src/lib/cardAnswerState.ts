export function cardAnswerState(
  pending: { turnId?: string; expiresAt?: string } | null | undefined,
  turnId: string,
  now: number,
): "open" | "answered" | "expired" {
  if (!pending || pending.turnId !== turnId) return "answered";
  if (pending.expiresAt) {
    const expiresAt = Date.parse(pending.expiresAt);
    if (Number.isNaN(expiresAt) || expiresAt <= now) return "expired";
  }
  return "open";
}
