// Hearing help for one bot (docs/design/voice-separation-2027-01-01.md, "When it runs"): the one test of which bot it may run for, the
// room readings a bot sends for the busy-room switch, and what Home decided, for the bot and its page. Memory only: room readings are
// never logged, traced or written.
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { people } from "@/db/schema";
import { busyRoomFor, type BusyReason } from "@/lib/busyRoom";
import { sourceEvidenceSchema } from "@/lib/peopleGate";
import { sourceLabelerFor } from "@/lib/robotSourceLabel";
import { askToInstallSeparation } from "@/lib/voiceSeparateInstallAsk";
import { getDeviceSettingValue, getHouseholdSettingValue } from "@/lib/settings";
import { ambientAllowedFor, DEVICE_AMBIENT_KEY, HOUSE_AMBIENT_ENABLED_KEY } from "@/settings/ambientKeys";
import type { PersonRow } from "@/types";

export type HearingHelp = { on: boolean; reason: BusyReason | "ambient" };

/** Only a bot that listens to its room the whole time: a minor's or guest's bot is off through the defaults of device.ambient. */
export function robotListens(deviceId: string, actor: PersonRow): boolean {
  const deviceMode = getDeviceSettingValue(deviceId, DEVICE_AMBIENT_KEY);
  return deviceMode === "continual" && ambientAllowedFor(deviceId, actor, { householdEnabled: getHouseholdSettingValue(HOUSE_AMBIENT_ENABLED_KEY), deviceMode, deviceKind: "robot" });
}

export function hearingHelp(deviceId: string, actor: PersonRow, nowMs: number = Date.now()): HearingHelp {
  return robotListens(deviceId, actor) ? busyRoomFor(deviceId).state(nowMs) : { on: false, reason: "ambient" };
}

/** One evidence sample's `room` block, if it carries one, goes to the busy-room switch. */
export function noteRoomReading(deviceId: string, actor: PersonRow, sample: unknown, nowMs: number = Date.now()): void {
  const parsed = sourceEvidenceSchema.safeParse(sample);
  if (!parsed.success || parsed.data.v !== 2 || !parsed.data.room || !robotListens(deviceId, actor)) return;
  const room = parsed.data.room;
  const bearings = room.directions_deg;
  busyRoomFor(deviceId).note({
    talkShare: room.talk_share,
    talkThroughWake: room.talk_through_wake === null ? null : room.talk_through_wake === 1,
    directions: bearings === null ? null : bearings.length,
    screenSound: (bearings ?? []).some((bearing) => sourceLabelerFor(deviceId).hasScreenAt(bearing, nowMs)),
    backgroundDbfs: room.background_dbfs,
  }, nowMs);
  if (busyRoomFor(deviceId).state(nowMs).on) askToInstallSeparation();
}

const lastUsed = new Map<string, boolean>();
export function noteSeparationUse(deviceId: string, used: boolean): void { lastUsed.set(deviceId, used); }

/** The bot page's answer: the decision now, and whether the last line used the separated words. */
export function hearingHelpPage(deviceId: string, ownerId: string, nowMs: number = Date.now()): HearingHelp & { used_last_turn: boolean } {
  const owner = db.select().from(people).where(eq(people.id, ownerId)).get();
  return { ...(owner ? hearingHelp(deviceId, owner, nowMs) : { on: false, reason: "ambient" as const }), used_last_turn: lastUsed.get(deviceId) ?? false };
}

export function __resetHearingHelpForTests(): void { lastUsed.clear(); }
