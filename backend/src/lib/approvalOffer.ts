const RUN_LENGTH = 20;

export function shouldOfferStopAsking(
  history: { accepted: boolean; edited: boolean }[],
  alreadyOffered: boolean,
): boolean {
  if (alreadyOffered) return false;
  if (history.length < RUN_LENGTH) return false;
  const newest = history.slice(-RUN_LENGTH);
  return newest.every((entry) => entry.accepted && !entry.edited);
}
