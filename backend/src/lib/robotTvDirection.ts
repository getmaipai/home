import { getDeviceSettingValue, setValue } from "@/lib/settings";
import { ROBOT_TV_DIRECTIONS_KEY, type RobotTvDirections } from "@/settings/robotTvDirectionKeys";
import type { PersonRow } from "@/types";
import { evaluateSafety, carriesCrisisSignal } from "@/lib/safety";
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

export function tvDirectionDropForTurn(input: { deviceId: string; sourceDirectionRad?: number; text: string; speakerEvidence?: unknown; actor: PersonRow; robotTalking: boolean; conversationId?: string }): { drop: boolean; calibration: "ignore" | "stop" | null } {
  const evidence = input.speakerEvidence && typeof input.speakerEvidence === "object" ? input.speakerEvidence as { basis?: unknown; level?: unknown } : null;
  const enrolledVoice = !!evidence && ["voice", "voice_and_face"].includes(String(evidence.basis)) && evidence.level === "confirmed";
  const phrase = isTvCalibrationPhrase(input.text, input.robotTalking);
  const calibration = phrase && (enrolledVoice || wakePhrasePresent(input.text)) ? phrase : null;
  const band = speakerAgeBand(input.actor, new Date());
  const safety = evaluateSafety(input.text, band, "message");
  const crisisFloor = checkSafety(input.text, { isMinor: band !== "adult" });
  const crisisInProgress = !!input.conversationId && conversationInCrisis(input.conversationId);
  // Safety and crisis signals win before any suppression or calibration.
  if (safety.action !== "allow" || carriesCrisisSignal(safety) || carriesCrisisSignal(crisisFloor) || crisisInProgress) return { calibration: null, drop: false };
  // Clearing must remain possible from a direction that is already ignored.
  if (calibration) return { drop: false, calibration };
  return { calibration: null, drop: shouldDropTvUtterance({ matchingDirection: matchesIgnoredTvDirection(input.deviceId, input.sourceDirectionRad), enrolledVoice, wakePhrase: wakePhrasePresent(input.text), safetyAction: safety.action, crisisInProgress: carriesCrisisSignal(safety) || carriesCrisisSignal(crisisFloor) || crisisInProgress }) };
}
