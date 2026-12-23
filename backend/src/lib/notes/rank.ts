export interface FuseRanksOptions {
  k?: number;
  limit?: number;
}

/**
 * Reciprocal rank fusion over ranked lists.
 * score(item) = sum over lists of 1 / (k + rank), rank starts at 1, k defaults to 60.
 * An item repeated within one list counts only at its first position.
 * Ties break by the order the item first appears scanning lists in order.
 */
export function fuseRanks(lists: string[][], opts: FuseRanksOptions = {}): string[] {
  const k = opts.k ?? 60;
  const scores = new Map<string, number>();
  const firstSeen = new Map<string, number>();
  let order = 0;

  for (const list of lists) {
    const seenInList = new Set<string>();
    let rank = 0;
    for (const item of list) {
      if (seenInList.has(item)) continue;
      seenInList.add(item);
      rank += 1;
      scores.set(item, (scores.get(item) ?? 0) + 1 / (k + rank));
      if (!firstSeen.has(item)) {
        firstSeen.set(item, order);
        order += 1;
      }
    }
  }

  const fused = [...scores.entries()].sort((a, b) => {
    if (b[1] !== a[1]) return b[1] - a[1];
    return (firstSeen.get(a[0]) ?? 0) - (firstSeen.get(b[0]) ?? 0);
  });

  const items = fused.map(([item]) => item);
  return opts.limit === undefined ? items : items.slice(0, opts.limit);
}