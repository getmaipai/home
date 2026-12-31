// Builds and recognizes the duplex voice message that tells a robot to perform a silent body cue.

import replyMoods from "@maipai/spec/vocab/reply-moods.json";
import type { CompanionCue } from "@/lib/companionCue";

/** The cues a robot body performs: a subset of the one shared set in companionCue.ts. */
export const ROBOT_CUES = ["notice", "offer", "relax"] as const satisfies readonly CompanionCue[];
export type RobotCueName = (typeof ROBOT_CUES)[number];
export interface RobotCueMessage {
  type: "cue";
  cue: RobotCueName;
  bearing_rad?: number;
}

/** The mood names a reply can carry: one list, defined in commons spec (`vocab/reply-moods.json`). A bot maps a name to its own face or movement. */
export const REPLY_MOODS: readonly string[] = replyMoods.moods;
/** The capability a robot declares in its hello to receive a mood before the sentence it colors. */
export const REPLY_MOOD_CAPABILITY = "reply_mood";
/** Optional Home to robot message (two-way socket): the tone of the reply, sent before the sentence it colors, only to a robot that declares `reply_mood`. */
export interface RobotMoodCueMessage { type: "cue"; cue: "mood"; mood: string }

/** The mood name for what the turn's own signal expressed, or null when it names none a face should show (neutral, fear, disgust, unknown). */
export function replyMoodFor(emotion: string | undefined): string | null {
  switch (emotion) {
    case "happiness": case "happy": case "excited": case "proud": return "happy";
    case "sadness": case "sad": return "sad";
    case "surprise": case "surprised": return "surprised";
    case "anger": case "angry": return "angry";
    default: return null;
  }
}

export function robotMoodCue(mood: string | null | undefined): RobotMoodCueMessage | null {
  return typeof mood === "string" && REPLY_MOODS.includes(mood) ? { type: "cue", cue: "mood", mood } : null;
}

/** The capability a robot declares in its hello to receive a silent "go on" at a pause that sounds unfinished. */
export const GO_ON_CUE_CAPABILITY = "go_on_cue";
/** A robot that holds reply audio before it plays it declares this in its hello, and Home sends the audio further ahead. */
export const PLAYOUT_BUFFER_CAPABILITY = "playout_buffer";
/** Optional Home to robot message: the person paused mid-thought, so nod and say nothing. Sent only to a robot that declares `go_on_cue`. */
export interface RobotGoOnCueMessage { type: "cue"; cue: "go_on" }
export const ROBOT_GO_ON_CUE: RobotGoOnCueMessage = { type: "cue", cue: "go_on" };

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

export function isRobotMoodCueMessage(value: unknown): value is RobotMoodCueMessage {
  if (typeof value !== "object" || value === null) return false;
  const candidate = value as Record<string, unknown>;
  return candidate.type === "cue" && candidate.cue === "mood" && typeof candidate.mood === "string" && REPLY_MOODS.includes(candidate.mood);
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
