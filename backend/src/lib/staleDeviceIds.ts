const NINETY_DAYS_MS = 90 * 24 * 60 * 60 * 1000;

export function staleDeviceIds(devices: readonly { id: string; lastSeenAt: string }[], now: number): string[] {
  const ids: string[] = [];
  for (const device of devices) {
    const seenAt = Date.parse(device.lastSeenAt);
    if (Number.isNaN(seenAt) || seenAt < now - NINETY_DAYS_MS) ids.push(device.id);
  }
  return ids;
}