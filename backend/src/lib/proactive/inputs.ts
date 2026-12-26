// PROACT-02: gather what `decide` needs from the pieces Home already has (presence, attention, calls, media, quiet
// hours, the dials and the hourly budget). Nothing is copied: every field is read from its existing owner.
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { deviceStates, devices, people } from "@/db/schema";
import { bandOfPerson as audienceBand } from "@/lib/ageBand";
import { quietHours } from "@/lib/notifications";
import { sceneFor } from "@/lib/robotVision";
import { attentionFaceSeenAt, recentRobotTurnAt } from "@/lib/attentiveListening";
import { mediaPlaying, offersAllowed } from "@/lib/sceneAutoStates";
import { isDeviceConnected, listRobotsPairedUnderPerson } from "@/lib/deviceCommands";
import { unpromptedCount, unpromptedLimit } from "@/lib/unpromptedBudget";
import { ROBOT_MAY_ADDRESS_KEY, getDeviceSettingValue, getHouseholdSettingValue, getPersonSettingSource, getSettingValueForPerson } from "@/lib/settings";
import type { UnpromptedLevel } from "@/lib/unpromptedDial";
import type { Band, SceneInput, SettingsInput, SpeakMode, WakeMode } from "@/lib/proactive/governor";
import type { PersonRow } from "@/types";
import { isChildBand } from "@/lib/audience";

const PRESENT_MS = 120_000;

function lastSeenAt(deviceId: string, nowMs: number): number {
  const scene = sceneFor(deviceId, nowMs);
  return Math.max(attentionFaceSeenAt(deviceId) ?? 0, recentRobotTurnAt(deviceId) ?? 0, scene && (scene.people ?? 0) > 0 ? nowMs : 0);
}

/** The robot that most lately saw or heard someone. A lone robot is always the nearest; ties go to this one. */
export function nearestRobot(deviceId: string, personId: string, nowMs: number): boolean {
  const mine = lastSeenAt(deviceId, nowMs);
  return listRobotsPairedUnderPerson(personId).every((other) => other === deviceId || lastSeenAt(other, nowMs) <= mine);
}

export function sceneInputFor(deviceId: string, owner: PersonRow, nowMs: number, lastLowTierAt: number | null = null): SceneInput {
  const scene = sceneFor(deviceId, nowMs);
  const turnAt = recentRobotTurnAt(deviceId);
  const present = (!!scene && (scene.people ?? 0) > 0) || (attentionFaceSeenAt(deviceId) ?? 0) >= nowMs - PRESENT_MS || (turnAt ?? 0) >= nowMs - PRESENT_MS;
  const state = db.select().from(deviceStates).where(eq(deviceStates.deviceId, deviceId)).get();
  const activity = state?.activity ?? "idle";
  const band = audienceBand(owner) as Band;
  return {
    now: nowMs, present, bandInView: present ? band : null, adultInView: !isChildBand(band), childInView: isChildBand(band),
    activity, asleep: activity === "sleeping", lastTurnAt: turnAt, onCall: !offersAllowed(deviceId, nowMs), mediaPlaying: mediaPlaying(deviceId, nowMs),
    quietHours: quietHours(owner, new Date(nowMs)).active, nearest: nearestRobot(deviceId, owner.id, nowMs), connected: isDeviceConnected(deviceId),
    lastLowTierAt, hourlyCount: unpromptedCount(owner.id, nowMs),
  };
}

const SPEAK_MODES: readonly string[] = ["off", "safety_only", "safety_and_timely", "everything"];
const WAKE_MODES: readonly string[] = ["never", "safety_only", "safety_and_timely"];

/** Defaults follow rule D1: on for a shared or adult robot, safety only on a minor's. A stored choice always wins. */
export function settingsInputFor(deviceId: string, owner: PersonRow, nowMs: number): SettingsInput {
  const minor = audienceBand(owner) === "child";
  const speak = getDeviceSettingValue(deviceId, "robot.proactive.speak");
  const wake = getDeviceSettingValue(deviceId, "robot.proactive.wake_to_speak");
  const mayAddress = getSettingValueForPerson(owner.id, ROBOT_MAY_ADDRESS_KEY) === true && !(minor && getPersonSettingSource(owner.id, ROBOT_MAY_ADDRESS_KEY) !== "user");
  void nowMs;
  return {
    enabled: getHouseholdSettingValue("robot.initiative.enabled") !== false,
    dial: (getSettingValueForPerson(owner.id, "unprompted.dial") as UnpromptedLevel | undefined) ?? "normal",
    mayAddress,
    speak: typeof speak === "string" && SPEAK_MODES.includes(speak) ? (speak as SpeakMode) : minor ? "safety_only" : "safety_and_timely",
    wake: typeof wake === "string" && WAKE_MODES.includes(wake) ? (wake as WakeMode) : minor ? "safety_only" : "safety_and_timely",
    hourlyLimit: unpromptedLimit(),
  };
}

export function ownerOf(deviceId: string): PersonRow | undefined {
  const device = db.select().from(devices).where(eq(devices.id, deviceId)).get();
  return device ? (db.select().from(people).where(eq(people.id, device.personId)).get() as PersonRow | undefined) : undefined;
}
