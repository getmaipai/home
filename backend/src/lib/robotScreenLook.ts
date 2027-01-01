// "What are we watching", asked of a robot: the robot faces the person who asked, so its picture shows a person and no screen.
// The screen is where the other voice in the room comes from. This keeps the last seconds of sound directions per robot (numbers
// only, in memory, never stored), picks the place that is not the asker's, and aims the head there for one picture.
import { waitForFindPicture } from "@/lib/findAim";

type Aim = { type: "command"; name: "aim"; command_id: "aim"; aim_id: string; yaw_deg?: number; max_deg_per_s: number; hold_s: number };
type Send = (message: Aim) => void;

/** Readings older than this say nothing about the room now. */
const KEEP_MS = 30_000;
/** A reading this close to the asker's place (about 23 degrees) is the asker. Same width as the wake direction rule. */
const ASKER_RAD = 0.4;
/** Fewer readings than this is a cough or a door, not a second voice. */
const MIN_READINGS = 3;
const AIM_WAIT_MS = 12_000;

const sounds = new Map<string, Array<{ rad: number; at: number }>>();
const askers = new Map<string, { rad: number; at: number }>();
const aimers = new Map<string, Send>();

const gap = (a: number, b: number): number => { const d = Math.abs(a - b) % (2 * Math.PI); return Math.min(d, 2 * Math.PI - d); };

/** One direction reading from the robot's microphones, in the frame of a `direction` message. */
export function noteSoundDirection(deviceId: string, rad: number, now = Date.now()): void {
  const kept = (sounds.get(deviceId) ?? []).filter((one) => now - one.at <= KEEP_MS);
  kept.push({ rad, at: now });
  sounds.set(deviceId, kept.slice(-120));
}

/** Where the person the robot is answering spoke from: the wake word's place, then each line it answered. */
export function noteAskerDirection(deviceId: string, rad: number, now = Date.now()): void {
  askers.set(deviceId, { rad, at: now });
}

/** The head angle (degrees, left is positive) of the other voice in the room, or null when there is none to turn to. */
export function otherSourceYawDeg(deviceId: string, now = Date.now()): number | null {
  const asker = askers.get(deviceId);
  const others = (sounds.get(deviceId) ?? [])
    .filter((one) => now - one.at <= KEEP_MS && (!asker || gap(one.rad, asker.rad) > ASKER_RAD))
    .map((one) => one.rad)
    .sort((a, b) => a - b);
  if (others.length < MIN_READINGS) return null;
  return 90 - (others[Math.floor(others.length / 2)]! * 180) / Math.PI;
}

/** The voice connection of a robot registers how to send it a command; the returned function forgets it. */
export function registerRobotAimer(deviceId: string, send: Send): () => void {
  aimers.set(deviceId, send);
  return () => { if (aimers.get(deviceId) === send) aimers.delete(deviceId); };
}

/** Turns the robot's head to the other voice and returns the picture taken there, or null when there is no such place or no picture came. */
export async function pictureOfOtherSource(deviceId: string, now = Date.now()): Promise<Uint8Array | null> {
  const send = aimers.get(deviceId);
  const yaw = otherSourceYawDeg(deviceId, now);
  if (!send || yaw === null) return null;
  const aimId = `aim-screen-${now.toString(36)}-${Math.floor(Math.random() * 1e9).toString(36)}`;
  const waiting = waitForFindPicture(deviceId, aimId, AIM_WAIT_MS);
  send({ type: "command", name: "aim", command_id: "aim", aim_id: aimId, yaw_deg: yaw, max_deg_per_s: 30, hold_s: 8 });
  const result = await waiting;
  // The look is over either way: let go of the head, as a finished search does.
  send({ type: "command", name: "aim", command_id: "aim", aim_id: `${aimId}-done`, max_deg_per_s: 30, hold_s: 0 });
  return "jpeg" in result ? result.jpeg : null;
}

export function __resetRobotScreenLookForTests(): void { sounds.clear(); askers.clear(); aimers.clear(); }
