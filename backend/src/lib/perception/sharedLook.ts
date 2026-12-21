// HUM-85: a shared look. The robot posts one picture of where the person was looking, together with the head angle it carried at that
// moment. The picture is looked at once and dropped (RULES.md Robot vision R1); what stays is this process's memory only, per robot, for
// a minute: the direction the person was looking, and the commonest thing that is not a person which the Look found in that same picture.
// Nothing here writes to disk, never logs a label, and nothing comes from place memory (P5). A restart erases it all.
import { isChildBand } from "@/lib/audience";
import { robotVisionMode } from "@/lib/robotVision";
import type { AgeBand } from "@/lib/audience";

/** How long one shared look may be used. */
export const SHARED_LOOK_TTL_MS = 60_000;
/** Within this many degrees of straight ahead the line says so instead of naming a side. */
const STRAIGHT_AHEAD_DEG = 10;
const PERSON_LABEL = "person";

interface SharedLookNote {
  /** Where the person was looking when the picture was taken. Positive is to the robot's LEFT, as in bot-host presence/doa.py. */
  bearingDeg: number;
  at: number;
  /** The commonest thing that is not a person in that picture, or null until the Look has named one. */
  label: string | null;
}

const notes = new Map<string, SharedLookNote>();

/** Remember where this robot's person was looking. The newest note replaces the older one, and starts without a label. */
export function noteSharedLook(deviceId: string, bearingDeg: number, now = Date.now()): void {
  notes.set(deviceId, { bearingDeg, at: now, label: null });
}

/** Name the shared look with the commonest thing that is not a person. Only a note that exists, is still fresh and has no label yet
 * takes one; anything else changes nothing. With no such thing the label stays null. */
export function labelSharedLook(deviceId: string, labels: Array<{ label: string; count: number }>, now = Date.now()): void {
  const note = notes.get(deviceId);
  if (!note || note.label !== null || now - note.at >= SHARED_LOOK_TTL_MS) return;
  let best: { label: string; count: number } | null = null;
  for (const entry of labels) {
    if (!entry.label || entry.label === PERSON_LABEL) continue;
    if (!best || entry.count > best.count) best = { label: entry.label, count: entry.count };
  }
  note.label = best ? best.label : null;
}

/** One line for this robot's turn, or null when there is nothing worth saying: no note, an expired one, or the camera turned off. */
export function sharedLookLine(deviceId: string, now = Date.now()): string | null {
  const note = notes.get(deviceId);
  if (!note || now - note.at >= SHARED_LOOK_TTL_MS) return null;
  if (robotVisionMode(deviceId) === "none") {
    notes.delete(deviceId);
    return null;
  }
  const guess = "(a guess from the direction of their head)";
  if (note.label) return `A moment ago the person was looking toward the ${note.label}, and you looked too ${guess}.`;
  if (Math.abs(note.bearingDeg) < STRAIGHT_AHEAD_DEG) return `A moment ago someone was looking straight ahead of you, and you looked too ${guess}.`;
  const side = note.bearingDeg > 0 ? "left" : "right";
  return `A moment ago someone was looking off to your ${side}, and you looked too ${guess}.`;
}

/** The shared look for one turn. A child's turn gets nothing (P5), so the line is theirs alone. */
export function sharedLookLineFor(deviceId: string, band: AgeBand, now = Date.now()): string | null {
  return isChildBand(band) ? null : sharedLookLine(deviceId, now);
}

/** Forget this robot's shared look at once. */
export function clearSharedLook(deviceId: string): void {
  notes.delete(deviceId);
}

export function __resetSharedLookForTests(): void {
  notes.clear();
}
