// The waker sample per bot (docs/design/voice-separation-2027-01-01.md, "Who joins the waker sample"): held in memory only, dropped after
// seven days unused, when the bot is removed, or when it stops listening all the time.
import { beforeEach, expect, test } from "bun:test";
import { BUSY_ROOM } from "@/lib/busyRoomThresholds";
import { deleteDevice } from "@/lib/devices";
import { setHouseholdSettingValue, setValue } from "@/lib/settings";
import { __resetWakerSamplesForTests, wakerSampleFor } from "@/lib/wakerSample";
import { DEVICE_AMBIENT_KEY, HOUSE_AMBIENT_ENABLED_KEY } from "@/settings/ambientKeys";
import { resetDb } from "./reset-db";
import { pairedBot } from "./sourceRoomRig";

const VOICE = [1, 0, 0, 0];
beforeEach(() => { resetDb(); __resetWakerSamplesForTests(); });

test("a sample is dropped after seven days unused, and use keeps it", () => {
  wakerSampleFor("bot-a", 0).add(VOICE, 0);
  wakerSampleFor("bot-a", BUSY_ROOM.SAMPLE_TTL_MS).touch(BUSY_ROOM.SAMPLE_TTL_MS);
  expect(wakerSampleFor("bot-a", 2 * BUSY_ROOM.SAMPLE_TTL_MS).vectors(2 * BUSY_ROOM.SAMPLE_TTL_MS).length).toBe(1);
  expect(wakerSampleFor("bot-a", 3 * BUSY_ROOM.SAMPLE_TTL_MS + 1).vectors(3 * BUSY_ROOM.SAMPLE_TTL_MS + 1)).toEqual([]);
});

test("only so many bots are held", () => {
  for (let i = 0; i <= BUSY_ROOM.MAX_BOTS; i++) wakerSampleFor(`bot-${i}`, 0).add(VOICE, 0);
  expect(wakerSampleFor("bot-0", 0).vectors(0)).toEqual([]);
  expect(wakerSampleFor(`bot-${BUSY_ROOM.MAX_BOTS}`, 0).vectors(0).length).toBe(1);
});

test("removing the bot, or stopping it listening all the time, drops its sample", async () => {
  const { actor, deviceId } = await pairedBot();
  const fill = () => wakerSampleFor(deviceId).add(VOICE);
  const held = () => wakerSampleFor(deviceId).vectors().length;
  fill();
  expect(setValue(actor, `device:${deviceId}`, DEVICE_AMBIENT_KEY, "on_demand").ok).toBe(true);
  expect(held()).toBe(0);
  fill();
  setHouseholdSettingValue(HOUSE_AMBIENT_ENABLED_KEY, false);
  expect(held()).toBe(0);
  setHouseholdSettingValue(HOUSE_AMBIENT_ENABLED_KEY, true);
  fill();
  expect(deleteDevice(deviceId, actor.id)).toBe(true);
  expect(held()).toBe(0);
});

test("a sample that keeps giving weak results is forgotten, and one strong result starts the count again", () => {
  const sample = wakerSampleFor("bot-a", 0);
  sample.add(VOICE, 0);
  const weak = (times: number) => { for (let i = 0; i < times; i++) sample.judged(false, 0); };
  weak(BUSY_ROOM.SAMPLE_WEAK_RESET - 1);
  sample.judged(true, 0);
  weak(BUSY_ROOM.SAMPLE_WEAK_RESET - 1);
  expect(sample.vectors(0).length).toBe(1);
  weak(1);
  expect(sample.vectors(0)).toEqual([]);
  sample.add(VOICE, 0); // a new sample starts with its own count
  weak(BUSY_ROOM.SAMPLE_WEAK_RESET - 1);
  expect(sample.vectors(0).length).toBe(1);
});
