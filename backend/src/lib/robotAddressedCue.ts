// Builds and recognizes the duplex voice message that tells a robot to perform a silent body cue.

import type { CompanionCue } from "@/lib/companionCue";

/** The cues a robot body performs: a subset of the one shared set in companionCue.ts. */
export const ROBOT_CUES = ["notice", "offer", "relax"] as const satisfies readonly CompanionCue[];
export type RobotCueName = (typeof ROBOT_CUES)[number];
export interface RobotCueMessage {
  type: "cue";
  cue: RobotCueName;
  bearing_rad?: number;
}

const TWO_PI = Math.PI * 2;

// Wraps a bearing into the range greater than -PI and at most PI.
function wrapBearing(rad: number): number {
  let wrapped = ((rad + Math.PI) % TWO_PI + TWO_PI) % TWO_PI - Math.PI;
  if (wrapped === -Math.PI) wrapped = Math.PI;
  return wrapped;
}

export function robotCue(cue: RobotCueName, bearingRad?: number): RobotCueMessage {
  const message: RobotCueMessage = { type: "cue", cue };
  if (cue !== "relax" && typeof bearingRad === "number" && Number.isFinite(bearingRad)) {
    message.bearing_rad = wrapBearing(bearingRad);
  }
  return message;
}

export function isRobotCueMessage(value: unknown): value is RobotCueMessage {
  if (typeof value !== "object" || value === null) return false;
  const candidate = value as Record<string, unknown>;
  if (candidate.type !== "cue") return false;
  if (typeof candidate.cue !== "string") return false;
  if (!ROBOT_CUES.includes(candidate.cue as RobotCueName)) return false;
  const bearing = candidate.bearing_rad;
  if (bearing === undefined) return true;
  return typeof bearing === "number" && Number.isFinite(bearing);
}
