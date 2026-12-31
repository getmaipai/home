// Two or more voices heard talking to each other, none of them to the robot: it starts nothing by itself until they pause.
// Held in memory only: a direction and a time per line, never words or names. A line to the robot clears it.
import { SAME_DIRECTION_RAD } from "@/lib/robotAddressed";

/** Every number here is a starting value, unmeasured. */
export const TALK_WINDOW_MS = 60_000;
export const TALK_PAUSE_MS = 15_000;
/** A, B, A: two changes of voice. One change is only a second person saying something. */
const MIN_VOICE_CHANGES = 2;
const MAX_LINES = 20;

const rooms = new Map<string, Array<{ directionRad: number; atMs: number }>>();

export function noteRoomLine(deviceId: string, line: { directionRad?: number; atMs: number; toRobot: boolean }): void {
  if (line.toRobot) { rooms.delete(deviceId); return; }
  if (typeof line.directionRad !== "number") return; // with no direction, two voices cannot be told apart
  const lines = (rooms.get(deviceId) ?? []).filter((kept) => line.atMs - kept.atMs <= TALK_WINDOW_MS);
  lines.push({ directionRad: line.directionRad, atMs: line.atMs });
  rooms.set(deviceId, lines.slice(-MAX_LINES));
}

export function peopleTalking(deviceId: string, now = Date.now()): boolean {
  const lines = (rooms.get(deviceId) ?? []).filter((kept) => now - kept.atMs <= TALK_WINDOW_MS);
  const last = lines.at(-1);
  if (!last || now - last.atMs >= TALK_PAUSE_MS) return false;
  let changes = 0;
  for (let i = 1; i < lines.length; i += 1) {
    const turn = Math.abs(lines[i]!.directionRad - lines[i - 1]!.directionRad) % (2 * Math.PI);
    if (Math.min(turn, 2 * Math.PI - turn) > SAME_DIRECTION_RAD) changes += 1;
  }
  return changes >= MIN_VOICE_CHANGES;
}

export function clearPeopleTalking(): void { rooms.clear(); }
