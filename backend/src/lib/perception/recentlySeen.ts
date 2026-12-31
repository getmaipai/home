// Who was in view in the last few minutes, so a resident stepping back into a picture is not told as an arrival. Memory only.
const RECENT_MS = 5 * 60_000;
const lastSeen = new Map<string, number>();

/** Notes a sighting and says whether this one was already seen in the last few minutes. */
export function seenLately(key: string, now: number): boolean {
  const before = lastSeen.get(key);
  lastSeen.set(key, now);
  return before !== undefined && now - before <= RECENT_MS;
}

export function __resetSeenForTests(): void { lastSeen.clear(); }
