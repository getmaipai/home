// A line the source label gives to a screen marks media as heard for that bot, so a title lookup may ask it for a dialogue clip
// (docs/design/source-from-room-map-2026-12-31.md). Only a bot that follows reactions and listens all the time keeps that mark.
import { afterEach, beforeEach, expect, test } from "bun:test";
import { __resetMediaDialogueForTests, mediaHeardRecently } from "@/lib/perception/mediaDialogue";
import { __resetRoomsForTests } from "@/lib/placeRoom";
import { setValue } from "@/lib/settings";
import { __setStackClientForTests } from "@/lib/stackEngine";
import { ROBOT_FOLLOW_REACTIONS_KEY } from "@/settings/robotJustNowKeys";
import { resetDb } from "./reset-db";
import { PERSON, room, TV } from "./sourceRoomRig";

const NEWS = "Tonight the council voted to close the old bridge for repairs";
const ASK = "what is the weather today";

beforeEach(() => {
  resetDb();
  __resetRoomsForTests();
  __resetMediaDialogueForTests();
  __setStackClientForTests({ speakerEmbedding: async () => { throw new Error("no engine in this test"); } } as never);
});
afterEach(() => __setStackClientForTests(null));

test("the bot follows reactions: a line from the map's television marks media heard, with no sound classifier saying so", async () => {
  const { deviceId, turns } = await room({
    hello: { woke: "wake_word", wake_rad: PERSON }, surveyed: true, floorClosed: true, lines: [[NEWS, TV]],
    setup: ({ actor, deviceId: id }) => {
      expect(setValue(actor, `device:${id}`, "device.ambient", "continual").ok).toBe(true);
      expect(setValue(actor, `device:${id}`, ROBOT_FOLLOW_REACTIONS_KEY, true).ok).toBe(true);
    },
  });
  expect(turns).toEqual([]);
  expect(mediaHeardRecently(deviceId)).toBe(true);
});

test("a person's line marks nothing", async () => {
  const { deviceId, turns } = await room({
    hello: { woke: "wake_word", wake_rad: PERSON }, surveyed: true, lines: [[ASK, PERSON]],
    setup: ({ actor, deviceId: id }) => {
      expect(setValue(actor, `device:${id}`, "device.ambient", "continual").ok).toBe(true);
      expect(setValue(actor, `device:${id}`, ROBOT_FOLLOW_REACTIONS_KEY, true).ok).toBe(true);
    },
  });
  expect(turns).toEqual([ASK]);
  expect(mediaHeardRecently(deviceId)).toBe(false);
});

test("following reactions is off: the television line is still dropped and nothing is marked", async () => {
  const { deviceId, turns } = await room({
    hello: { woke: "wake_word", wake_rad: PERSON }, surveyed: true, floorClosed: true, lines: [[NEWS, TV]],
    setup: ({ actor, deviceId: id }) => { expect(setValue(actor, `device:${id}`, ROBOT_FOLLOW_REACTIONS_KEY, false).ok).toBe(true); },
  });
  expect(turns).toEqual([]);
  expect(mediaHeardRecently(deviceId)).toBe(false);
});
