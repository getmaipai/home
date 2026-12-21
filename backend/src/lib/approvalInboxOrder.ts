type Expirable = { actorId?: string; expiresAt?: string };

/**
 * Returns the approval cards that belong to `personId` and have not expired yet,
 * soonest to expire first. Cards without an expiry sort last. The input is left
 * untouched.
 */
export function approvalInboxOrder<T extends Expirable>(
  cards: readonly T[],
  personId: string,
  now: number,
  ownerIdOf: (card: T) => string | undefined = () => undefined,
): T[] {
  const expiryOf = (card: T): number | undefined => {
    if (!card.expiresAt) return undefined;
    const parsed = Date.parse(card.expiresAt);
    return Number.isNaN(parsed) ? undefined : parsed;
  };

  return cards
    // Older pending confirms predate actorId; their owner is the person who
    // owns the conversation. An explicit actorId always takes precedence.
    .filter((card) => (card.actorId ?? ownerIdOf(card)) === personId)
    .filter((card) => {
      const expiry = expiryOf(card);
      return expiry === undefined || expiry > now;
    })
    .sort((left, right) => {
      const leftExpiry = expiryOf(left);
      const rightExpiry = expiryOf(right);
      if (leftExpiry === undefined && rightExpiry === undefined) return 0;
      if (leftExpiry === undefined) return 1;
      if (rightExpiry === undefined) return -1;
      return leftExpiry - rightExpiry;
    });
}
