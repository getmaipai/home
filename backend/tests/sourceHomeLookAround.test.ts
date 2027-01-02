// A bot with no room map, in a room where a television keeps talking: its own look-around stops whenever anyone speaks, so the map
// never came back (live, 2027-01-01). Home runs the look-around itself through the aim command, and only a line the bot answers
// stops it (docs/design/source-from-room-map-2026-12-31.md, "A map that cannot heal while a screen plays").
import { afterEach, beforeEach, expect, test } from "bun:test";
import { __resetAimersForTests, deliver, registerRobotAimer, type AimCommand } from "@/lib/findAim";
import { forgetAllPlaces as resetPlaces, rememberedScreens } from "@/lib/placeMemory";
import { __resetRoomsForTests, currentPlace, placeUnchecked } from "@/lib/placeRoom";
import { __resetPlaceSightingsForTests } from "@/lib/placeSighting";
import { __resetSurveysForTests, __setSurveyDepsForTests } from "@/lib/placeSurvey";
import { DEFAULT_ROBOT_GEOMETRY, rememberGeometry } from "@/lib/robotGeometry";
import { __resetRoomLooksForTests, lookAroundRoom, roomLookDue, stopRoomLook } from "@/lib/robotRoomLook";
import { __resetSourceLabelsForTests } from "@/lib/robotSourceLabel";
import { setValue } from "@/lib/settings";
import { __setStackClientForTests } from "@/lib/stackEngine";
import { ROBOT_VISION_KEY } from "@/settings/robotVisionKeys";
import { resetDb } from "./reset-db";
import { pairedBot, PERSON, room, TV } from "./sourceRoomRig";

const NEWS: Array<[string, number]> = [
  ["Tonight the council voted to close the old bridge for repairs", TV],
  ["And in sports the home team won again in front of a full house last night", TV + 0.03],
];
let sent: AimCommand[] = [];
const yawOf = (jpeg: Uint8Array) => jpeg[0]! - 128;
/** The room: a couch ahead, a shelf to the left, a television 60 degrees to the right. Each picture shows what is within 35 degrees. */
const ROOM = [{ label: "couch", at: 10 }, { label: "shelf", at: 70 }, { label: "tv", at: -60 }, { label: "door", at: -110 }];

beforeEach(() => {
  resetDb(); __resetRoomsForTests(); __resetAimersForTests(); __resetSourceLabelsForTests(); __resetPlaceSightingsForTests(); __resetSurveysForTests(); __resetRoomLooksForTests();
  sent = [];
  __setStackClientForTests({ speakerEmbedding: async () => { throw new Error("no engine in this test"); } } as never);
  __setSurveyDepsForTests({
    look: async (jpeg) => ({ objects: ROOM.filter((one) => Math.abs(one.at - yawOf(jpeg)) <= 35).map((one) => { const x = 0.5 - (one.at - yawOf(jpeg)) / 70; return { label: one.label, score: 0.9, box: [x - 0.05, 0.4, x + 0.05, 0.6] }; }) }),
    fingerprint: async (jpeg) => ({ vector: [Math.cos(yawOf(jpeg) / 60), Math.sin(yawOf(jpeg) / 60), 0.2], model_id: "image-tool-dinov2-base", model_sha256: "a".repeat(64) }),
  });
});
afterEach(() => { __setStackClientForTests(null); __setSurveyDepsForTests(null); __resetAimersForTests(); });

/** Forget the room Home just made, as an admin would, so the bot is without one again. */
const ROOM_GONE = () => { __resetRoomsForTests(); resetPlaces(); };
const aimer = (deviceId: string, onAim?: (message: AimCommand) => void) => { rememberGeometry(deviceId, DEFAULT_ROBOT_GEOMETRY); registerRobotAimer(deviceId, (message) => {
  sent.push(message);
  onAim?.(message);
  const yaw = Math.round(message.yaw_deg ?? 0);
  if (message.hold_s) deliver(deviceId, message.aim_id, { jpeg: new Uint8Array([yaw + 128]), pose: { yaw_deg: yaw, pitch_deg: 0, body_yaw_deg: 0, settled: true } });
}); };
const looks = () => sent.filter((one) => one.hold_s > 0).map((one) => Math.round(one.yaw_deg ?? 0));

test("no room yet: Home takes five pictures around the head's range and the survey keeps what it saw", async () => {
  const { deviceId } = await pairedBot();
  aimer(deviceId);
  expect(roomLookDue(deviceId)).toBe(true);
  const first = await lookAroundRoom(deviceId);
  expect(looks()).toEqual([0, -60, 60, -110, 110]);
  expect(["unsure", "new"]).toContain(first!);
});

test("a second look agrees with the first: the room exists, the bot stands in it, and its television is on the map", async () => {
  const { deviceId } = await pairedBot();
  aimer(deviceId);
  const started = Date.now();
  await lookAroundRoom(deviceId, started);
  expect(roomLookDue(deviceId, started + 30_000)).toBe(false);
  const outcome = await lookAroundRoom(deviceId, started + 61_000); // the confirming look comes a minute later, not ten
  expect(outcome).toBe("new");
  const place = currentPlace(deviceId);
  expect(place).not.toBeNull();
  expect(placeUnchecked(deviceId)).toBe(false);
  const screens = rememberedScreens(place!.placeId);
  expect(screens.map((one) => one.thing)).toEqual(["tv"]);
  expect(Math.abs(screens[0]!.bearingDeg + 60)).toBeLessThan(8);
  expect(roomLookDue(deviceId)).toBe(false); // a bot with a room is left alone
});

test("over the voice route: a television talking to nobody starts the look, and its talk does not stop it", async () => {
  await room({ hello: { woke: "wake_word", wake_rad: PERSON }, surveyed: false, floorClosed: true, lines: [["what is the weather today", PERSON], ...NEWS], setup: ({ deviceId }) => { aimer(deviceId); } });
  expect(looks()).toEqual([0, -60, 60, -110, 110]);
}, 30_000);

test("a line the bot answers stops the look before its next picture", async () => {
  const { deviceId } = await pairedBot();
  aimer(deviceId, (message) => { if (message.hold_s && Math.round(message.yaw_deg ?? 0) === -60) stopRoomLook(deviceId); });
  expect(await lookAroundRoom(deviceId)).toBe("stopped");
  expect(looks()).toEqual([0, -60]);
  expect(currentPlace(deviceId)).toBeNull();
});

test("after the confirming look the wait is ten minutes, and never for a bot whose camera is only on when asked", async () => {
  const { actor, deviceId } = await pairedBot();
  aimer(deviceId);
  const t = Date.now();
  await lookAroundRoom(deviceId, t);
  await lookAroundRoom(deviceId, t + 61_000); // both looks taken: the room is proposed, then made
  ROOM_GONE();
  expect(roomLookDue(deviceId, t + 5 * 60_000)).toBe(false);
  sent = [];
  __resetRoomLooksForTests();
  expect(setValue(actor, `device:${deviceId}`, ROBOT_VISION_KEY, "on_demand").ok).toBe(true);
  await room({ hello: { woke: "wake_word", wake_rad: PERSON }, surveyed: false, lines: NEWS, setup: () => undefined }).catch(() => undefined);
  expect(looks()).toEqual([]);
}, 30_000);
