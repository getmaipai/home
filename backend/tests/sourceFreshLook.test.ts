// A bearing that keeps talking with no screen on the room map earns one aimed look, so the map can learn what is there
// (docs/design/source-from-room-map-2026-12-31.md, rule I9): after three unexplained lines, once, and never when the camera is not on
// all the time or the bot is in quiet hours.
import { afterEach, beforeEach, expect, test } from "bun:test";
import { __resetAimersForTests, deliver, registerRobotAimer, type AimCommand } from "@/lib/findAim";
import { rememberedScreens } from "@/lib/placeMemory";
import { __resetRoomsForTests, currentPlace } from "@/lib/placeRoom";
import { __resetPlaceSightingsForTests, __setPlaceSightingRecognizeForTests } from "@/lib/placeSighting";
import { DEFAULT_ROBOT_GEOMETRY, rememberGeometry } from "@/lib/robotGeometry";
import { setValue } from "@/lib/settings";
import { __setStackClientForTests } from "@/lib/stackEngine";
import { ROBOT_VISION_KEY } from "@/settings/robotVisionKeys";
import { resetDb } from "./reset-db";
import { PERSON, room, TV } from "./sourceRoomRig";

const LINES: Array<[string, number]> = [
  ["Tonight the council voted to close the old bridge for repairs", TV],
  ["And in sports the home team won again in front of a full house last night", TV + 0.03],
  ["Stay with us for the weather right after this short break everyone", TV - 0.03],
  ["Coming up next a look at the weekend and what to expect on the roads", TV],
];

let sent: AimCommand[] = [];
beforeEach(() => {
  resetDb();
  __resetRoomsForTests();
  __resetAimersForTests();
  __resetPlaceSightingsForTests();
  sent = [];
  __setStackClientForTests({ speakerEmbedding: async () => { throw new Error("no engine in this test"); } } as never);
  // The picture taken there shows a television in the middle of the frame.
  __setPlaceSightingRecognizeForTests((async () => ({ objects: [{ label: "tv", score: 0.9, box: [0.4, 0.4, 0.6, 0.6] }] })) as never);
});
afterEach(() => { __setStackClientForTests(null); __setPlaceSightingRecognizeForTests(null); __resetAimersForTests(); });

const aimer = (deviceId: string) => { rememberGeometry(deviceId, DEFAULT_ROBOT_GEOMETRY); return registerRobotAimer(deviceId, (message) => {
  sent.push(message);
  if (message.hold_s) deliver(deviceId, message.aim_id, { jpeg: new Uint8Array([1]), pose: { yaw_deg: message.yaw_deg ?? 0, pitch_deg: 0, body_yaw_deg: 0, settled: true } });
}); };
const looks = () => sent.filter((message) => message.hold_s > 0);

test("three unexplained lines from one bearing: one look is taken there, and the map learns the television", async () => {
  const { deviceId } = await room({ hello: { woke: "wake_word", wake_rad: PERSON }, surveyed: true, withTv: false, floorClosed: true, lines: LINES, setup: ({ deviceId: id }) => { aimer(id); } });
  expect(looks()).toHaveLength(1); // the fourth line does not earn a second look
  expect(Math.abs((looks()[0]!.yaw_deg as number) + 60)).toBeLessThan(4);
  await new Promise((resolve) => setTimeout(resolve, 50));
  const screens = rememberedScreens(currentPlace(deviceId)!.placeId);
  expect(screens.map((one) => one.thing)).toEqual(["tv"]);
  expect(Math.abs(screens[0]!.bearingDeg + 60)).toBeLessThan(5);
}, 30_000);

test("the camera is only on when asked: no look is taken", async () => {
  await room({ hello: { woke: "wake_word", wake_rad: PERSON }, surveyed: true, withTv: false, lines: LINES, setup: ({ actor, deviceId: id }) => { aimer(id); expect(setValue(actor, `device:${id}`, ROBOT_VISION_KEY, "on_demand").ok).toBe(true); } });
  expect(looks()).toEqual([]);
}, 30_000);

test("a television the map already has: no look is needed", async () => {
  await room({ hello: { woke: "wake_word", wake_rad: PERSON }, surveyed: true, lines: LINES, setup: ({ deviceId: id }) => { aimer(id); } });
  expect(looks()).toEqual([]);
}, 30_000);
