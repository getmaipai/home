// "What are we watching" with no room map, or with a map look that shows no screen: the head looks around its range until a picture
// shows a screen, and the map and the source label learn where it is (docs/design/source-from-room-map-2026-12-31.md, "No map").
// The live case: the bot's room was lost in a hub restart, the television is to its right, and the head never turned.
import { afterEach, beforeEach, expect, test } from "bun:test";
import { __resetAimersForTests, deliver, registerRobotAimer, setRobotBearingOffset, type AimCommand } from "@/lib/findAim";
import { pictureOfScreen } from "@/lib/investigateScreen";
import { createPlace, rememberedScreens, robotSourceId, type SurveyView } from "@/lib/placeMemory";
import { __resetRoomsForTests, currentPlace, noteFinishedSurvey } from "@/lib/placeRoom";
import { __resetPlaceSightingsForTests, __setPlaceSightingRecognizeForTests } from "@/lib/placeSighting";
import { DEFAULT_ROBOT_GEOMETRY, rememberGeometry } from "@/lib/robotGeometry";
import { __resetSourceLabelsForTests, sourceLabelerFor } from "@/lib/robotSourceLabel";
import { __resetTurnTraceForTests, beginTurnTrace, setDeviceTurnTrace, turnTraces } from "@/lib/robotTurnTrace";
import { setHouseholdSettingValue, setValue } from "@/lib/settings";
import { TURN_TRACE_KEY } from "@/settings/diagnosticKeys";
import { ROBOT_VISION_KEY } from "@/settings/robotVisionKeys";
import { resetDb } from "./reset-db";
import { pairedBot, rad } from "./sourceRoomRig";

const view = (vector: number[]): SurveyView => ({ yaw_deg: 0, pitch_deg: 0, light: "bright", model_id: "image-tool-dinov2-base", model_sha256: "a".repeat(64), vector });
/** Where the television really is, in degrees from the bot's front (right is negative). */
let tvAt = -100;
let sent: AimCommand[] = [];
/** The yaw of the picture being looked at: each picture carries it as its one byte. */
const yawOf = (jpeg: Uint8Array) => jpeg[0]! - 128;

beforeEach(() => {
  resetDb(); __resetRoomsForTests(); __resetAimersForTests(); __resetSourceLabelsForTests(); __resetPlaceSightingsForTests(); __resetTurnTraceForTests();
  setHouseholdSettingValue(TURN_TRACE_KEY, true);
  sent = [];
  tvAt = -100;
  // A picture shows the television only when the head points within 30 degrees of it; a chair is always in view.
  __setPlaceSightingRecognizeForTests((async (_request: unknown, jpeg: Uint8Array) => {
    const off = tvAt - yawOf(jpeg);
    const x = 0.5 - off / 70;
    return { objects: [{ label: "chair", score: 0.9, box: [0.1, 0.6, 0.2, 0.8] }, ...(Math.abs(off) <= 30 ? [{ label: "tv", score: 0.9, box: [x - 0.1, 0.4, x + 0.1, 0.6] }] : [])] };
  }) as never);
});
afterEach(() => { setHouseholdSettingValue(TURN_TRACE_KEY, false); __setPlaceSightingRecognizeForTests(null); __resetAimersForTests(); __resetTurnTraceForTests(); });

async function bot(options: { surveyed?: boolean; geometry?: boolean } = {}) {
  const { actor, deviceId } = await pairedBot();
  if (options.geometry !== false) rememberGeometry(deviceId, DEFAULT_ROBOT_GEOMETRY);
  if (options.surveyed) {
    const now = new Date().toISOString();
    const id = createPlace({ name: "Den", views: [view([1, 0, 0])], things: [{ label: "couch", class: "object", bearing_deg: 40, source_id: robotSourceId(deviceId) }], now });
    noteFinishedSurvey({ deviceId, verdict: "known", placeId: id, placeName: "Den", seenAgain: 0, added: 0, dropped: 0, survey: { views: [], things: [] } });
    setRobotBearingOffset(deviceId, 0);
  }
  registerRobotAimer(deviceId, (message) => {
    sent.push(message);
    const yaw = Math.round(message.yaw_deg ?? 0);
    if (message.hold_s) deliver(deviceId, message.aim_id, { jpeg: new Uint8Array([yaw + 128]), pose: { yaw_deg: yaw, pitch_deg: 0, body_yaw_deg: 0, settled: true } });
  });
  setDeviceTurnTrace(deviceId, beginTurnTrace());
  return { actor, deviceId, looks: () => sent.filter((one) => one.hold_s > 0).map((one) => Math.round(one.yaw_deg ?? 0)), tokens: () => turnTraces().flatMap((row) => row.stages.filter((s) => s.stage === "robot_action").map((s) => s.reason)) };
}

test("no map and nothing heard: the head looks around until a picture shows the television, and that picture is the answer's", async () => {
  const { deviceId, looks, tokens } = await bot();
  const picture = await pictureOfScreen(deviceId);
  expect(looks()).toEqual([0, -60, 60, -110]);
  expect(yawOf(picture!)).toBe(-110);
  expect(sent.at(-1)).toMatchObject({ name: "aim", hold_s: 0 }); // the head is let go
  expect(tokens()).toEqual(["aim:none", "aim:look_around", "aim:found_screen"]);
});

test("after that look the label knows the screen: the next question turns straight to it, and a line from there is a screen", async () => {
  const { deviceId, looks } = await bot();
  await pictureOfScreen(deviceId);
  sent = [];
  const picture = await pictureOfScreen(deviceId);
  expect(looks()).toHaveLength(1);
  expect(Math.abs(looks()[0]! + 100)).toBeLessThan(6);
  expect(Math.abs(yawOf(picture!) + 100)).toBeLessThan(6);
  const label = sourceLabelerFor(deviceId).label({ directionRad: rad(-100) });
  expect(label.source).toBe("screen");
  expect(label.evidence).not.toContain("no_map");
});

test("a surveyed room with no screen on its map: the look-around finds the television and the room map keeps it", async () => {
  const { deviceId } = await bot({ surveyed: true });
  tvAt = 60;
  await pictureOfScreen(deviceId);
  const screens = rememberedScreens(currentPlace(deviceId)!.placeId);
  expect(screens.map((one) => one.thing)).toEqual(["tv"]);
  expect(Math.abs(screens[0]!.bearingDeg - 60)).toBeLessThan(6);
});

test("the map's television was moved: the look there shows no screen, so the head looks around and finds it", async () => {
  const { deviceId, looks, tokens } = await bot({ surveyed: true });
  sourceLabelerFor(deviceId).sawScreen("tv", 60);
  tvAt = -60;
  const picture = await pictureOfScreen(deviceId);
  expect(looks()).toEqual([60, 0, -60]);
  expect(yawOf(picture!)).toBe(-60);
  expect(tokens()).toEqual(["aim:map_screen", "aim:picture", "aim:look_around", "aim:found_screen"]);
});

test("no screen anywhere: five looks at most, the first picture is kept, and the record says none was found", async () => {
  const { deviceId, looks, tokens } = await bot();
  tvAt = 999;
  const picture = await pictureOfScreen(deviceId);
  expect(looks()).toEqual([0, -60, 60, -110, 110]);
  expect(yawOf(picture!)).toBe(0);
  expect(tokens()).toEqual(["aim:none", "aim:look_around", "aim:no_screen_found"]);
});

test("a bot whose camera is off does not look around", async () => {
  const { actor, deviceId, looks } = await bot();
  expect(setValue(actor, `device:${deviceId}`, ROBOT_VISION_KEY, "none").ok).toBe(true);
  expect(await pictureOfScreen(deviceId)).toBeNull();
  expect(looks()).toEqual([]);
});
