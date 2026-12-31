// SHB-03: where the lock guard meets a turn. The spoken code is taken out of a robot turn's words before anything else sees them,
// and out of the diagnostics turn trace. Nothing here logs.
import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import { devices } from "@/db/schema";
import { getDeviceSettingValue } from "@/lib/settings";
import { isUnlockHash, takeSpokenCodes, voiceGuard } from "./voiceGuard";

export const UNLOCK_ON_KEY = "device.house.unlock_by_voice";
export const UNLOCK_CODE_KEY = "device.house.unlock_code";

/** True when an admin turned unlocking by voice on for this bot and gave it a code. */
export function unlockByVoiceReady(deviceId: string | undefined): boolean {
  return !!deviceId && getDeviceSettingValue(deviceId, UNLOCK_ON_KEY) === true && isUnlockHash(getDeviceSettingValue(deviceId, UNLOCK_CODE_KEY));
}

/** A robot turn's words with any spoken code checked and masked. Other surfaces, and a bot without a code, pass through untouched. */
export function takeCodeFromRobotWords(surface: string, text: string, deviceId: string | undefined): string {
  if (surface !== "robot" || !deviceId || !unlockByVoiceReady(deviceId)) return text;
  const taken = takeSpokenCodes(text);
  if (!taken.codes.length) return text;
  voiceGuard.hearCodes(deviceId, taken.codes, getDeviceSettingValue(deviceId, UNLOCK_CODE_KEY));
  return taken.text;
}

let anyCache: { at: number; on: boolean } | null = null;
export function __resetVoiceTurnForTests(): void { anyCache = null; }
/** Heard words for the diagnostics trace: while any bot in the home takes a spoken code, digit runs are masked there too. */
export function maskHeardCodes(text: string, now: number = Date.now()): string {
  if (!anyCache || now - anyCache.at > 30_000) {
    let on = false;
    try { on = db.select({ id: devices.id }).from(devices).where(and(eq(devices.kind, "robot"))).all().some((row) => unlockByVoiceReady(row.id)); } catch { on = true; }
    anyCache = { at: now, on };
  }
  return anyCache.on ? takeSpokenCodes(text).text : text;
}
