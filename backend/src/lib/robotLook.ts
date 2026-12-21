// Look to wake (robot.wake.stare) as it applies to one robot. RULES D1: on by default, except that nothing using the
// camera turns on by itself on a robot assigned to a minor or a guest. A stored admin choice always wins.
import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import { devices, people, settingsValues } from "@/db/schema";
import { audienceBand, isGuestRole, isMinorBand } from "@/lib/audience";
import { getDeviceSettingValue } from "@/lib/settings";
import type { PersonRow } from "@/types";

export const ROBOT_LOOK_TO_WAKE_KEY = "robot.wake.stare";

export function robotLookToWake(deviceId: string): boolean {
  const stored = db.select({ key: settingsValues.key }).from(settingsValues)
    .where(and(eq(settingsValues.scope, `device:${deviceId}`), eq(settingsValues.key, ROBOT_LOOK_TO_WAKE_KEY))).get();
  if (stored) return getDeviceSettingValue(deviceId, ROBOT_LOOK_TO_WAKE_KEY) === true;
  const personId = db.select({ personId: devices.personId }).from(devices).where(eq(devices.id, deviceId)).get()?.personId;
  if (!personId) return true; // a shared robot
  const person = db.select().from(people).where(eq(people.id, personId)).get() as PersonRow | undefined;
  return !!person && !isGuestRole(person.role) && !isMinorBand(audienceBand(person));
}
