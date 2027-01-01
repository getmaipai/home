// A running score of how engaged each person is with a robot, over the last few seconds of attention frames: the share of readings where
// they faced it. One glance among frames looking away is not engaging. The scores live in this process's memory only; nothing is stored,
// logged or returned by a route, and a score only ever makes the robot quieter.
const WINDOW_MS = 3_000;
const MAX_KEYS = 400;
/** Below this share of facing readings, a person is not engaging with the robot. */
export const ENGAGED_SCORE = 0.5;

const readings = new Map<string, Array<{ at: number; toward: boolean }>>();

/** Add one reading and answer the score for this person on this robot. An unknown facing says nothing either way. Null means no reading. */
export function noteEngagement(deviceId: string, personId: string | null, facing: "toward" | "away" | "unknown", now: number): number | null {
  const key = `${deviceId}:${personId ?? ""}`;
  const held = (readings.get(key) ?? []).filter((reading) => now - reading.at <= WINDOW_MS && now >= reading.at);
  if (facing !== "unknown") held.push({ at: now, toward: facing === "toward" });
  if (readings.size >= MAX_KEYS && !readings.has(key)) readings.delete(readings.keys().next().value!);
  readings.set(key, held.slice(-30));
  return held.length ? held.filter((reading) => reading.toward).length / held.length : null;
}

export function clearEngagement(): void { readings.clear(); }
