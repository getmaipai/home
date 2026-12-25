// PM-R2: which faces are in front of this robot right now. A heard introduction like "this is my sister Sam" can only name somebody when
// exactly one face is on screen, so recognition leaves a short trail of the faces it could not match and speech reads that trail back. Memory
// only: nothing reaches the disk, a log or the database, and an entry older than a minute is dropped on every note.
interface Note { faceId: string; at: number }

/** How long one sighting still counts as "in view" on its own, before the caller's own window decides. */
const KEEP_MS = 60_000;

/** device -> sightings, oldest first. */
const held = new Map<string, Note[]>();

/** One face was just seen and matched nobody. Re-noting the same face moves it forward instead of stacking a second sighting. */
export function noteUnnamedInView(deviceId: string, faceId: string, now: number): void {
  const kept = (held.get(deviceId) ?? []).filter((note) => now - note.at <= KEEP_MS && note.faceId !== faceId);
  kept.push({ faceId, at: now });
  held.set(deviceId, kept);
}

/** The one face in view, or null when none is or when two or more are. Only faces noted inside maxAgeMs count. */
export function unnamedInView(deviceId: string, now: number, maxAgeMs = 20_000): string | null {
  const fresh = [...new Set((held.get(deviceId) ?? []).filter((note) => now - note.at <= maxAgeMs).map((note) => note.faceId))];
  return fresh.length === 1 ? fresh[0]! : null;
}

/** Forget everything this device contributed, as a restart would. */
export function forgetFacesInView(deviceId: string): void {
  held.delete(deviceId);
}