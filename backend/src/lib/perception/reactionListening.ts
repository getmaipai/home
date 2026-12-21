// HUM-97 stage 2: whether one robot may send speech right now, and what happens to a clip it sends. The audio is transcribed and
// dropped; only the words stay, in memory (lib/perception/mediaDialogue.ts).
import { db } from "@/db";
import { people } from "@/db/schema";
import { eq } from "drizzle-orm";
import { getDeviceById } from "@/lib/devices";
import { getDeviceSettingValue, getHouseholdSettingValue } from "@/lib/settings";
import { transcribeAudioClip } from "@/lib/stt";
import { ambientAllowedFor, DEVICE_AMBIENT_KEY, HOUSE_AMBIENT_ENABLED_KEY } from "@/settings/ambientKeys";
import { classifyWindow } from "@/lib/hearStack";
import { dropMediaWords, keepMediaWords, mediaPlayingNow, noteMediaSound } from "@/lib/perception/mediaDialogue";
import { ROBOT_FOLLOW_REACTIONS_KEY } from "@/settings/robotJustNowKeys";
import type { PersonRow } from "@/types";

/** 4 seconds of 16 kHz 16-bit mono, with its header. */
export const MAX_REACTION_CLIP_BYTES = 4 * 16_000 * 2 + 1024;

let transcribe = (bytes: Uint8Array) => transcribeAudioClip(bytes, "audio/wav");
let classify = classifyWindow;
export function __setReactionClassifierForTests(fn: typeof classifyWindow | null): void {
  classify = fn ?? classifyWindow;
}

/** An idle robot gives the hub no other way to know a television is on (sounds are classified only in a voice session), so the clip is
 * classified first (A1: classified and dropped) and becomes text only when it is a television or music. */
async function noteIfMedia(deviceId: string, wav: Uint8Array): Promise<void> {
  const heard = await classify(wav.subarray(44), 16_000).catch(() => ({ events: [] as Array<{ class: string }> }));
  if (heard.events.some((event) => event.class === "music_tv")) noteMediaSound(deviceId, "music_tv");
}

export function __setReactionTranscriberForTests(fn: ((bytes: Uint8Array) => Promise<string>) | null): void {
  transcribe = fn ?? ((bytes) => transcribeAudioClip(bytes, "audio/wav"));
}

/** The setting is on, the robot listens all the time, and it is an adult's robot. Anything else drops what was kept. */
export function reactionFollowingOn(deviceId: string): boolean {
  const device = getDeviceById(deviceId);
  const person = device ? ((db.select().from(people).where(eq(people.id, device.personId)).get() as PersonRow | undefined) ?? null) : null;
  const deviceMode = getDeviceSettingValue(deviceId, DEVICE_AMBIENT_KEY);
  const on = !!device && getDeviceSettingValue(deviceId, ROBOT_FOLLOW_REACTIONS_KEY) === true && deviceMode === "continual"
    && ambientAllowedFor(deviceId, person, { householdEnabled: getHouseholdSettingValue(HOUSE_AMBIENT_ENABLED_KEY), deviceMode, deviceKind: "robot" });
  if (!on) dropMediaWords(deviceId);
  return on;
}

export async function takeReactionClip(deviceId: string, bytes: Uint8Array): Promise<"off" | "no_media" | "kept"> {
  if (!reactionFollowingOn(deviceId)) return "off";
  await noteIfMedia(deviceId, bytes);
  if (!mediaPlayingNow(deviceId)) return "no_media";
  const text = await transcribe(bytes).catch(() => "");
  if (!reactionFollowingOn(deviceId)) return "off";
  if (!mediaPlayingNow(deviceId)) return "no_media";
  keepMediaWords(deviceId, text);
  return "kept";
}
