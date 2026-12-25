// Rule D1 (owner, 2026-12-21): these robot abilities are on unless someone turned them off. Nothing that uses the camera or
// the microphone turns on by itself for a robot assigned to a minor or a guest. A stored value always wins: these are only
// what an unset setting reads as, so an update never overwrites an off choice. The shared schema default stays off.
import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import { devices, people, settingsValues } from "@/db/schema";
import { audienceBand, isAdultBand, isGuestRole } from "@/lib/audience";

export const ROBOT_ON_BY_DEFAULT: Readonly<Record<string, unknown>> = {
  "robot.follow_gaze": true,
  "robot.gaze_interest": true,
  "robot.hand_gestures": true,
  "robot.initiative.allowed_here": true,
  "robot.follow_reactions": true,
  // The returned smile needs it (R1, D1). HUM-54 turned it off for everyone; the hub still loads no face model while it reads off (robotFaces.describesFaces), as on a child's or guest's robot.
  "robot.perception.attributes": true,
  // Family-room set (owner, 2026-12-25): notice, learn and respond. A child's, teen's or guest's robot and any stored value are unchanged.
  "robot.wake.soft_word": true,
  "robot.perception.seen_before": true,
  "robot.gestures.enabled": true,
  "robot.knows_what_is_playing": true,
  "robot.addressed_self_tune": true,
  "device.ambient": "continual",
};

/** Whether this is a robot whose abilities ship on: one assigned to an adult (not a guest), with no child or teen controls set on it. */
export function robotShipsOn(deviceId: string): boolean {
  const row = db.select({ kind: devices.kind, personId: devices.personId }).from(devices).where(eq(devices.id, deviceId)).get();
  if (row?.kind !== "robot") return false;
  if (!row.personId) return true; // a shared robot
  const person = db.select().from(people).where(eq(people.id, row.personId)).get();
  if (!person || isGuestRole(person.role) || !isAdultBand(audienceBand(person as Parameters<typeof audienceBand>[0]))) return false;
  const controls = db.select({ value: settingsValues.value }).from(settingsValues)
    .where(and(eq(settingsValues.scope, `device:${deviceId}`), eq(settingsValues.key, "robot.controls"))).get()?.value;
  return controls !== '"child"' && controls !== '"teen"';
}

/** What an unset device setting reads as: the D1 value on a robot that ships on, else the declared default. */
export function unsetDeviceValue(deviceId: string, key: string, declared: unknown): unknown {
  return key in ROBOT_ON_BY_DEFAULT && robotShipsOn(deviceId) ? ROBOT_ON_BY_DEFAULT[key] : declared;
}

/** A7 under D1: how words sounded is noticed on a robot that ships on, unless the household switch was set either way. */
export function robotHearsTone(deviceId: string): boolean {
  const stored = db.select({ value: settingsValues.value }).from(settingsValues)
    .where(and(eq(settingsValues.scope, "household"), eq(settingsValues.key, "voice.tone_hints"))).get()?.value;
  return stored === undefined ? robotShipsOn(deviceId) : stored === "true";
}
