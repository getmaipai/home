// The one reader of whether a robot may speak first. It reads the stored rows itself, so a value it cannot read counts as quiet
// (never as "go ahead"). Alarms, timers and safety alerts do not ask here.
import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import { settingsValues } from "@/db/schema";
import { ROBOT_MUTED_KEY, ROBOT_QUIET_UNTIL_KEY } from "@/settings/robotQuietKeys";

/** The stored JSON value for one robot, undefined when nothing is stored, null when it cannot be read. */
function stored(deviceId: string, key: string): unknown {
  try {
    const row = db.select({ value: settingsValues.value }).from(settingsValues)
      .where(and(eq(settingsValues.scope, `device:${deviceId}`), eq(settingsValues.key, key))).get();
    return row ? JSON.parse(row.value) : undefined;
  } catch {
    return null;
  }
}

export function robotQuiet(deviceId: string, now = Date.now()): boolean {
  const until = stored(deviceId, ROBOT_QUIET_UNTIL_KEY);
  if (until === undefined || until === "") return false;
  const end = typeof until === "string" ? Date.parse(until) : Number.NaN;
  return !Number.isFinite(end) || now < end;
}

/** True unless nothing is stored or the stored value is exactly off. */
export function robotMuted(deviceId: string): boolean {
  const value = stored(deviceId, ROBOT_MUTED_KEY);
  return value !== undefined && value !== false;
}
