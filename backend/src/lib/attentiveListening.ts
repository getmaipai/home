// ATTENTIVE-01: a robot that listens with no wake word and still keeps quiet. The robot posts one small "attention frame" per
// utterance (who faces it, how far, whether people or a TV are talking); this file answers one question: may it answer?
// Pure decision (`decideAttention`) plus one tiny per-robot memory of when it last spoke. Nothing is stored; no audio or picture
// reaches this file. Age and surface gates are not decided here: an allowed utterance still goes through the normal turn, which
// applies every age and surface gate. This only makes the robot quieter, never louder, than the turn would allow.
import { getDeviceById } from "@/lib/devices";
import { speakerAgeBand } from "@/lib/ageBand";
import { quietHours } from "@/lib/notifications";
import { callInProgress, mediaPlaying } from "@/lib/sceneAutoStates";
import { getDeviceSettingValue, getPersonSettingValue } from "@/lib/settings";
import { db } from "@/db";
import { people } from "@/db/schema";
import { eq } from "drizzle-orm";
import type { PersonRow } from "@/types";
import { ATTENTIVE_COOLDOWN_KEY, ATTENTIVE_ENABLED_KEY, ATTENTIVE_WHO_KEY } from "@/settings/robotAttentiveKeys";

import { noteUnprompted, unpromptedSpent } from "@/lib/unpromptedBudget";
import { peopleTalking } from "@/lib/robotPeopleTalking";
import { robotQuiet } from "@/lib/robotQuiet";
import { clearEngagement, ENGAGED_SCORE, noteEngagement } from "@/lib/engagementScore";
export type WhoCounts = "facing_me" | "facing_or_close" | "anyone_near";
export type AttentionFrame = {
  /** Is the nearest face turned toward the robot's camera? "unknown" means no face or no reading. */
  facing: "toward" | "away" | "unknown";
  distance_m?: number | null;
  face_count: number;
  /** Household person the voice or face matched, when it did. */
  speaker_person_id?: string | null;
  /** Two or more people are talking to each other. */
  side_talk?: boolean;
  /** The robot's own mic hears a TV, music or a call (the robot's classifier; the hub's own playback is read here too). */
  media_audio?: boolean;
  /** The robot is speaking right now. */
  robot_speaking?: boolean;
  spoke?: boolean;
};
export type AttentionSettings = { enabled: boolean; who: WhoCounts; cooldownMs: number; followUpMs: number };
export type AttentionReason =
  | "off" | "robot_speaking" | "in_call" | "quiet_hours" | "media" | "not_allowed" | "side_talk" | "cooling_down" | "not_addressed"
  | "addressed" | "follow_up" | "rate_limit";
export type AttentionState = { lastSpokeAt: number | null; lastPersonId: string | null; wasNear?: boolean; wasInRange?: boolean };
export type AttentionDecision = { speak: boolean; reason: AttentionReason };
export type AttentionContext = { deviceId: string; speaker: PersonRow | null; quiet: boolean; media: boolean; inCall: boolean; mayAddress: boolean; minor: boolean; budgetSpent?: boolean };

/** The nearest a person may stand and still count, in meters. Each range is entered at the first distance and left only past the second, so
 * a person standing on the line does not flicker in and out. */
export const NEAR_M = 1;
export const NEAR_LEAVE_M = 1.3;
export const FAR_M = 2.5;
export const FAR_LEAVE_M = 3;
/** A person not measured for this long has to enter again. */
const RANGE_MEMORY_MS = 15_000;

/** The decision order is fixed: silence reasons first, then the addressee test. Safety alarms never come through here. */
export function decideAttention(frame: AttentionFrame, settings: AttentionSettings, state: AttentionState, ctx: AttentionContext, now: number): AttentionDecision {
  const silent = (reason: AttentionReason): AttentionDecision => ({ speak: false, reason });
  if (!settings.enabled) return silent("off");
  if (frame.robot_speaking) return silent("robot_speaking");
  if (ctx.inCall) return silent("in_call");
  if (ctx.quiet) return silent("quiet_hours");
  if (ctx.media || frame.media_audio) return silent("media");
  if (!ctx.mayAddress) return silent("not_allowed");

  const since = state.lastSpokeAt === null ? Infinity : now - state.lastSpokeAt;
  const inWindow = since < settings.followUpMs;
  const sameSpeaker = !!frame.speaker_person_id && frame.speaker_person_id === state.lastPersonId;
  const distance = frame.distance_m ?? null;
  const facing = frame.facing === "toward";

  // A reply right after the robot spoke: whoever it spoke to may answer without looking at it, unless they turned away on purpose.
  if (inWindow && frame.facing !== "away" && (facing || sameSpeaker) && !frame.side_talk) return { speak: true, reason: "follow_up" };
  if (since < settings.cooldownMs) return silent("cooling_down");
  if (frame.side_talk && !facing) return silent("side_talk");

  const near = distance !== null && distance <= (state.wasNear ? NEAR_LEAVE_M : NEAR_M);
  const inRange = distance === null || distance <= (state.wasInRange ? FAR_LEAVE_M : FAR_M);
  let addressed: boolean;
  // A child, or a voice nobody recognized, always needs the strict test, whatever the room is set to.
  const who: WhoCounts = ctx.minor ? "facing_me" : settings.who;
  if (who === "anyone_near") addressed = frame.face_count > 0 && inRange;
  else if (who === "facing_or_close") addressed = (facing && inRange) || (near && !!ctx.speaker && frame.face_count === 1);
  else addressed = facing && inRange;
  if (addressed && ctx.budgetSpent) return silent("rate_limit"); // FEEL-6: speaking first is one shared hourly budget
  return addressed ? { speak: true, reason: "addressed" } : silent("not_addressed");
}

const states = new Map<string, AttentionState>();
const faceSeen = new Map<string, number>();
const turnSeen = new Map<string, number>();
/** Which range each person (or the unknown one) was last in, per robot. Memory only. */
const ranges = new Map<string, { near: boolean; inRange: boolean; at: number }>();
export function attentionFaceSeenAt(deviceId: string): number | null { return faceSeen.get(deviceId) ?? null; }
export function recentRobotTurnAt(deviceId: string): number | null { return turnSeen.get(deviceId) ?? null; }
export function noteRobotTurn(deviceId: string, now = Date.now()): void { turnSeen.set(deviceId, now); }
const MAX_ROBOTS = 200;

export function attentionStateFor(deviceId: string): AttentionState { return states.get(deviceId) ?? { lastSpokeAt: null, lastPersonId: null }; }
/** The robot finished speaking at `now` to this person (or nobody known). Starts the follow-up window and the pause. */
export function noteRobotSpoke(deviceId: string, personId: string | null, now = Date.now()): void {
  if (states.size >= MAX_ROBOTS && !states.has(deviceId)) states.delete(states.keys().next().value!);
  states.set(deviceId, { lastSpokeAt: now, lastPersonId: personId });
}
/** The person dismissed the robot ("never mind", "thanks"): the follow-up window ends now. Who it last spoke to is kept. */
export function closeFollowUp(deviceId: string): void {
  const state = states.get(deviceId);
  if (state) states.set(deviceId, { ...state, lastSpokeAt: null });
}

export function clearAttentionStates(): void { states.clear(); faceSeen.clear(); turnSeen.clear(); ranges.clear(); clearEngagement(); }

export function attentionSettings(deviceId: string): AttentionSettings {
  const who = getDeviceSettingValue(deviceId, ATTENTIVE_WHO_KEY);
  const cooldown = Number(getDeviceSettingValue(deviceId, ATTENTIVE_COOLDOWN_KEY));
  const followUp = Number(getDeviceSettingValue(deviceId, "robot.follow_up.seconds"));
  return {
    enabled: getDeviceSettingValue(deviceId, ATTENTIVE_ENABLED_KEY) === true,
    who: who === "facing_or_close" || who === "anyone_near" ? who : "facing_me",
    cooldownMs: (Number.isFinite(cooldown) ? Math.min(120, Math.max(0, cooldown)) : 20) * 1000,
    followUpMs: (Number.isFinite(followUp) ? Math.min(60, Math.max(0, followUp)) : 8) * 1000,
  };
}

function contextFor(deviceId: string, frame: Pick<AttentionFrame, "speaker_person_id">, now: number): { ctx: AttentionContext; quietPerson: PersonRow | null } {
  const device = getDeviceById(deviceId);
  const speakerId = frame.speaker_person_id ?? null;
  const speaker = speakerId ? db.select().from(people).where(eq(people.id, speakerId)).get() ?? null : null;
  // Quiet hours follow the speaker; an unknown voice follows the person this robot belongs to.
  const quietPerson = speaker ?? (device ? db.select().from(people).where(eq(people.id, device.personId)).get() ?? null : null);
  const minor = speaker ? speakerAgeBand(speaker, new Date(now)) !== "adult" : true; // an unidentified voice may be a child: strict test
  const mayAddress = speaker ? getPersonSettingValue(speaker, "person.robot.may_address") !== false : true;
  const ctx: AttentionContext = {
    deviceId, speaker, minor, mayAddress,
    quiet: robotQuiet(deviceId, now) || (quietPerson ? quietHours(quietPerson, new Date(now)).active : false),
    media: mediaPlaying(deviceId, now),
    inCall: callInProgress(deviceId),
    budgetSpent: quietPerson ? unpromptedSpent(quietPerson.id, now) : false,
  };
  return { ctx, quietPerson };
}

/** The route's one call: read the settings and the hub's own context, decide, and remember nothing but the spoke time. */
export function attentionFor(deviceId: string, frame: AttentionFrame, now = Date.now()): AttentionDecision {
  if (frame.face_count > 0) faceSeen.set(deviceId, now);
  if (frame.spoke || frame.robot_speaking) turnSeen.set(deviceId, now);
  const { ctx, quietPerson } = contextFor(deviceId, frame, now);
  const key = `${deviceId}:${frame.speaker_person_id ?? ""}`;
  const held = ranges.get(key);
  const was = held && now - held.at <= RANGE_MEMORY_MS ? held : undefined;
  let decision = decideAttention(frame, attentionSettings(deviceId), { ...attentionStateFor(deviceId), wasNear: was?.near ?? false, wasInRange: was?.inRange ?? false }, ctx, now);
  const distance = frame.distance_m ?? null;
  if (distance !== null) {
    if (ranges.size >= MAX_ROBOTS && !ranges.has(key)) ranges.delete(ranges.keys().next().value!);
    ranges.set(key, { near: distance <= (was?.near ? NEAR_LEAVE_M : NEAR_M), inRange: distance <= (was?.inRange ? FAR_LEAVE_M : FAR_M), at: now });
  }
  const score = noteEngagement(deviceId, frame.speaker_person_id ?? null, frame.facing, now);
  if (decision.reason === "addressed" && frame.facing === "toward" && score !== null && score < ENGAGED_SCORE) decision = { speak: false, reason: "not_addressed" };
  // A facing person in the middle of talking with someone else is not asking the robot to speak first.
  if (decision.reason === "addressed" && peopleTalking(deviceId, now)) decision = { speak: false, reason: "side_talk" };
  if (decision.speak && decision.reason === "addressed" && quietPerson) noteUnprompted(quietPerson.id, now);
  return decision;
}

/**
 * OVERHEARD-01: the silence reasons that hold for a clip the robot kept in memory, read from the same context as attention (quiet hours
 * of the speaker or the robot's person, media playing, a call, the person's "may address me" switch). Null means the clip may be judged.
 * The clip never bypasses these; it only adds a way to start the turn.
 */
export function overheardSilenceReason(deviceId: string, speakerPersonId: string | null, now = Date.now()): AttentionReason | null {
  const { ctx } = contextFor(deviceId, { speaker_person_id: speakerPersonId }, now);
  if (ctx.inCall) return "in_call";
  if (ctx.quiet) return "quiet_hours";
  if (ctx.media) return "media";
  if (!ctx.mayAddress) return "not_allowed";
  return null;
}
