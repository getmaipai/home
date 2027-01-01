import { assessTvSpeech } from "@/lib/robotTvAssessment";
import { beginTvObservation, clearLearnedTv, forgetLearnedTv, observeTvDirection } from "@/lib/robotTvLearning";
import { sceneFor, type RobotScene } from "@/lib/robotVision";
import { mediaPlaying } from "@/lib/sceneAutoStates";
import { sourceGateVerdict } from "@/lib/peopleGate";
import { getDeviceState } from "@/lib/deviceStates";
import { db } from "@/db";
import { conversationTurns } from "@/db/schema";
import { and, desc, eq } from "drizzle-orm";
import { getDeviceSettingValue, getHouseholdSettingValue, onHouseholdSettingWrite, setValue } from "@/lib/settings";
import { ROBOT_TV_DIRECTIONS_KEY, ROBOT_TV_LEARNING_KEY, type RobotTvDirections } from "@/settings/robotTvDirectionKeys";
import type { PersonRow } from "@/types";
import { evaluateSafety, carriesCrisisSignal, isMinorBand } from "@/lib/safety";
import { checkSafety } from "@maipai/spec/safety/ts/classifier.js";
import { speakerAgeBand } from "@/lib/ageBand";
import { conversationInCrisis } from "@/lib/turnShared";

const DEFAULT_TOLERANCE = 0.2;
const MAX_DIRECTIONS = 16;
const normalizedAngle = (angle: number): number => ((angle % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI);
const angularDistance = (a: number, b: number): number => {
  const difference = Math.abs(normalizedAngle(a) - normalizedAngle(b));
  return Math.min(difference, 2 * Math.PI - difference);
};

export function readRobotTvDirections(deviceId: string): RobotTvDirections {
  const stored = getDeviceSettingValue(deviceId, ROBOT_TV_DIRECTIONS_KEY);
  const raw = stored && typeof stored === "object" ? stored as Partial<RobotTvDirections> : null;
  return {
    directions: Array.isArray(raw?.directions) ? raw.directions.filter((n): n is number => Number.isFinite(n)).slice(0, MAX_DIRECTIONS).map(normalizedAngle) : [],
    tolerance_rad: typeof raw?.tolerance_rad === "number" && Number.isFinite(raw.tolerance_rad) ? Math.max(0, Math.min(Math.PI, raw.tolerance_rad)) : DEFAULT_TOLERANCE,
  };
}

export function matchesIgnoredTvDirection(deviceId: string, sourceDirectionRad: number | undefined): boolean {
  if (sourceDirectionRad === undefined || !Number.isFinite(sourceDirectionRad)) return false;
  const setting = readRobotTvDirections(deviceId);
  return setting.directions.some((direction) => angularDistance(direction, sourceDirectionRad) <= setting.tolerance_rad);
}

export function updateRobotTvDirection(actor: PersonRow, deviceId: string, sourceDirectionRad: number, action: "ignore" | "stop"): boolean {
  if (!Number.isFinite(sourceDirectionRad) || sourceDirectionRad < 0 || sourceDirectionRad > 2 * Math.PI) return false;
  forgetLearnedTv(deviceId);
  const current = readRobotTvDirections(deviceId);
  const directions = action === "ignore"
    ? current.directions.some((d) => angularDistance(d, sourceDirectionRad) <= current.tolerance_rad)
      ? current.directions
      : [...current.directions, normalizedAngle(sourceDirectionRad)].slice(-MAX_DIRECTIONS)
    : current.directions.filter((d) => angularDistance(d, sourceDirectionRad) > current.tolerance_rad);
  return setValue(actor, `device:${deviceId}`, ROBOT_TV_DIRECTIONS_KEY, { directions, tolerance_rad: current.tolerance_rad }).ok;
}

export function isTvCalibrationPhrase(text: string, robotTalking: boolean): "ignore" | "stop" | null {
  if (!robotTalking) return null;
  const normalized = text.trim().toLocaleLowerCase().replace(/[.!?]+$/u, "");
  if (/^(?:that's|that is) the tv$|^ignore the tv$/u.test(normalized)) return "ignore";
  if (/^stop ignoring$/u.test(normalized)) return "stop";
  return null;
}

export function wakePhrasePresent(text: string): boolean {
  return /\b(?:hey\s+)?mai\s*pai\b/iu.test(text);
}

export function shouldDropTvUtterance(input: { matchingDirection: boolean; enrolledVoice: boolean; wakePhrase: boolean; safetyAction: string; crisisInProgress?: boolean }): boolean {
  if (input.safetyAction !== "allow" || input.crisisInProgress) return false;
  return input.matchingDirection && !input.enrolledVoice && !input.wakePhrase;
}

export function tvDirectionDropForTurn(input: { /** The line calls the robot by its name (robotAddressed.ts nameUse "address"): that is the wake phrase, so the addressed gate reads it and a screen label alone never sets it aside. It never permits a calibration phrase. */ addressedByName?: boolean; /** What the line came from (lib/robotSourceLabel.ts). When given, it decides whether this is a screen's speech; a caller without one gets the taught directions alone. */ source?: { source: string }; deviceId: string; sourceDirectionRad?: number; text: string; speakerEvidence?: unknown; actor: PersonRow; robotTalking: boolean; conversationId?: string }): { drop: boolean; calibration: "ignore" | "stop" | null; learn?: boolean } {
  const evidence = input.speakerEvidence && typeof input.speakerEvidence === "object" ? input.speakerEvidence as { basis?: unknown; level?: unknown } : null;
  const enrolledVoice = !!evidence && ["voice", "voice_and_face"].includes(String(evidence.basis)) && evidence.level === "confirmed";
  const phrase = isTvCalibrationPhrase(input.text, input.robotTalking);
  const calibration = phrase && (enrolledVoice || wakePhrasePresent(input.text)) ? phrase : null;
  const band = speakerAgeBand(input.actor, new Date());
  const safety = evaluateSafety(input.text, band, "message");
  const crisisFloor = checkSafety(input.text, { isMinor: isMinorBand(band) });
  const crisisInProgress = !!input.conversationId && conversationInCrisis(input.conversationId);
  // Safety and crisis signals win before any suppression or calibration.
  if (safety.action !== "allow" || carriesCrisisSignal(safety) || carriesCrisisSignal(crisisFloor) || crisisInProgress) return { calibration: null, drop: false };
  // Clearing must remain possible from a direction that is already ignored.
  if (calibration) return { drop: false, calibration };
  return { learn: true, calibration: null, drop: shouldDropTvUtterance({ matchingDirection: input.source ? input.source.source === "screen" : matchesIgnoredTvDirection(input.deviceId, input.sourceDirectionRad), enrolledVoice, wakePhrase: wakePhrasePresent(input.text) || input.addressedByName === true, safetyAction: safety.action, crisisInProgress: carriesCrisisSignal(safety) || carriesCrisisSignal(crisisFloor) || crisisInProgress }) };
}


onHouseholdSettingWrite((key, value) => { if (key === ROBOT_TV_LEARNING_KEY && value !== true) clearLearnedTv(); });

type AutomaticTvInput = Parameters<typeof tvDirectionDropForTurn>[0] & { /** A kept clip (OVERHEARD-01): its words are never sent to a model before the addressed verdict; only direction and face evidence are used. */ noContentJudge?: boolean; /** Judge without touching the in-memory TV learner: what it would learn comes back as `apply`, for the caller to run once the outcome stands. */ readOnly?: boolean; sourceEvidence?: unknown; previousReply?: string; /** True when a live face sits at the voice's direction. */ faceAtVoice?: boolean; /** True when the robot looked where the voice came from, more than one reading, and saw no face. */ knownEmpty?: boolean; /** The scene the caller already holds; read from the robot's latest picture when absent. */ scene?: RobotScene | null };
/** Shorter than this is a remark from the room more often than a clip, and is never judged by its words. */
const CONTENT_MIN_CHARS = 60;

/** Safety runs synchronously before any local assessment. Failed or uncertain assessments always admit the turn. */
export async function automaticTvDirectionDropForTurn(input: AutomaticTvInput, assess = assessTvSpeech, now = Date.now()): Promise<ReturnType<typeof tvDirectionDropForTurn> & { apply?: () => void; reason?: "content" | "direction" }> {
  const manual = tvDirectionDropForTurn(input);
  const ro = input.readOnly === true;
  const later: Array<() => void> = [];
  const mut = (change: () => void): void => { if (ro) later.push(change); else change(); };
  const fin = <T extends object>(result: T): T & { apply?: () => void } => (ro ? { ...result, apply: () => { for (const change of later) change(); } } : result);
  const evidence = input.speakerEvidence as { basis?: string; level?: string } | undefined;
  // Even a tentative enrolled match is counter-evidence for learning.
  const voice = evidence && ["voice", "voice_and_face"].includes(evidence.basis ?? "");
  const scene = input.scene !== undefined ? input.scene : sceneFor(input.deviceId);
  const faceAtVoice = input.faceAtVoice === true || sourceGateVerdict(input.sourceEvidence).pass;
  const knownEmpty = input.knownEmpty === true && !faceAtVoice;
  const state = getDeviceState(input.deviceId);
  const moving = state?.reachable && state.motion && state.motion !== "resting";
  const wake = wakePhrasePresent(input.text);
  const enabled = getHouseholdSettingValue(ROBOT_TV_LEARNING_KEY) === true;
  if (!enabled) mut(() => clearLearnedTv());
  // A line that names the robot is never judged by its words here: the addressed gate decides it (an answer, or an offer from a loudspeaker).
  const inPerson = faceAtVoice || wake || input.addressedByName === true || (voice && evidence?.level === "confirmed");
  // A person elsewhere in view does not make a phone or a television a person: only a live face at the voice's direction does.
  const judge = enabled && manual.learn && !manual.drop && !inPerson && input.text.length >= CONTENT_MIN_CHARS && input.noContentJudge !== true;
  const learnable = manual.learn && !voice && !wake && !faceAtVoice && !moving && !manual.drop
    && input.sourceDirectionRad !== undefined && (knownEmpty || input.text.length >= 240) && enabled;
  if (!manual.learn || voice || wake || faceAtVoice || moving) mut(() => forgetLearnedTv(input.deviceId));
  const directed = faceAtVoice ? { ...manual, drop: false } : manual;
  if (manual.drop) return fin({ ...directed, ...(directed.drop ? { reason: "direction" as const } : {}) });
  if (!judge) {
    const why = !enabled ? "off" : !manual.learn ? "safety" : manual.drop ? "direction" : inPerson ? "in_person" : "short";
    console.info(`[robot-tv] not_judged chars=${input.text.length} why=${why}`);
    // A place the robot looked into and found empty teaches its direction even on short lines, with no words sent to a model.
    if (learnable && knownEmpty) {
      if (ro) { later.push(() => { observeTvDirection({ deviceId: input.deviceId, direction: input.sourceDirectionRad, background: true, now, corroborated: true }); }); return fin(directed); }
      const learned = observeTvDirection({ deviceId: input.deviceId, direction: input.sourceDirectionRad, background: true, now, corroborated: true });
      if (learned) return { ...manual, drop: true, reason: "direction" };
      return directed;
    }
    if (!learnable) mut(() => forgetLearnedTv(input.deviceId));
    return fin(directed);
  }
  const stillCurrent = learnable && !ro ? beginTvObservation(input.deviceId) : null;
  // Reuse only the caller's already-stored robot reply, never create a second history for learning.
  const previousReply = input.previousReply ?? (input.conversationId ? db.select({ text: conversationTurns.replyText }).from(conversationTurns)
    .where(and(eq(conversationTurns.conversationId, input.conversationId), eq(conversationTurns.personId, input.actor.id), eq(conversationTurns.surface, "robot")))
    .orderBy(desc(conversationTurns.createdAt)).limit(1).get()?.text : undefined);
  const playback = mediaPlaying(input.deviceId);
  const assessment = await assess({ text: input.text, previousReply, caption: scene?.caption, mediaPlaying: playback });
  if (getHouseholdSettingValue(ROBOT_TV_LEARNING_KEY) !== true) return fin({ ...manual, drop: false });
  if (ro) {
    // Read only: a television is dropped by its words, and what the line would teach the learner waits for the caller's commit.
    if (learnable) later.push(() => { observeTvDirection({ deviceId: input.deviceId, direction: input.sourceDirectionRad, background: assessment.background, now, corroborated: playback || knownEmpty || (scene?.people === 0 && assessment.screenWithoutPerson) }); });
    return fin(assessment.background ? { ...manual, drop: true, reason: "content" as const } : { ...manual, drop: false });
  }
  let learned = false;
  if (stillCurrent && stillCurrent()) {
    learned = observeTvDirection({ deviceId: input.deviceId, direction: input.sourceDirectionRad,
      background: assessment.background, now,
      // A screen seen somewhere in the room is only supporting evidence here; which bearing is a screen's is the room map's and the source label's call.
      corroborated: playback || knownEmpty || (scene?.people === 0 && assessment.screenWithoutPerson),
    });
  }
  if (learned) return { ...manual, drop: true, reason: "direction" };
  return assessment.background ? { ...manual, drop: true, reason: "content" } : { ...manual, drop: false };
}
