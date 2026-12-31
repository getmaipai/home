// A notice Home sent down a robot's channel as plain text (a notification whose type is not private, for a person who asked for the robot
// channel) is said once when the robot next opens a conversation, which the `notify` command makes it do. Held in memory for ten minutes,
// like an offer's line: nothing here is stored, and the same notice is always still in the app. A private type sends only "something is
// waiting" and queues nothing here, so the robot never says what it is.
const HOLD_MS = 10 * 60_000;
const queued = new Map<string, Array<{ id: string; text: string; urgent?: boolean; at: number }>>();

export function queueRobotNotice(deviceId: string, notice: { id: string; text: string; urgent?: boolean }, now = Date.now()): void {
  const list = (queued.get(deviceId) ?? []).filter((n) => now - n.at <= HOLD_MS);
  list.push({ ...notice, at: now });
  queued.set(deviceId, list.slice(-5));
}

/** The oldest notice still fresh, removed so it is said once. */
export function takeRobotNotice(deviceId: string, now = Date.now(), quiet = false): { id: string; text: string } | null {
  const list = (queued.get(deviceId) ?? []).filter((n) => now - n.at <= HOLD_MS);
  // A quiet robot says only alarms, timers and safety alerts; the rest wait here and stay in the app.
  const [next] = list.splice(list.findIndex((n) => !quiet || n.urgent), list.some((n) => !quiet || n.urgent) ? 1 : 0);
  queued.set(deviceId, list);
  return next ? { id: next.id, text: next.text } : null;
}
