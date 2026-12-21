export function closedPushNeeded(deviceCount: number, lastSeen: string | null, now: number): boolean {
  if (deviceCount < 1) return false;
  if (lastSeen !== null) {
    const seen = Date.parse(lastSeen);
    if (!Number.isNaN(seen) && now - seen < 60000) return false;
  }
  return true;
}