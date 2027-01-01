// "What are we watching" turns the bot to the screen the source label points at (docs/design/source-from-room-map-2026-12-31.md): the
// room map's television when it is known, else the other voice in the room, and nowhere when nothing says where a screen is.
import { afterEach, beforeEach, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { people } from "@/db/schema";
import { issueDeviceToken } from "@/lib/deviceTokens";
import { __resetAimersForTests, deliver, registerRobotAimer, setRobotBearingOffset } from "@/lib/findAim";
import { setHouseholdSettingValue } from "@/lib/settings";
import { pictureOfScreen } from "@/lib/investigateScreen";
import { createPlace, recordSighting, type SurveyView } from "@/lib/placeMemory";
import { __resetRoomsForTests, noteFinishedSurvey } from "@/lib/placeRoom";
import { sourceLabelerFor } from "@/lib/robotSourceLabel";
import { __resetTurnTraceForTests, beginTurnTrace, setDeviceTurnTrace, turnTraces } from "@/lib/robotTurnTrace";
import { TURN_TRACE_KEY } from "@/settings/diagnosticKeys";
import { TestClient } from "./client";
import { resetDb } from "./reset-db";

const rad = (yawDeg: number) => ((90 - yawDeg) * Math.PI) / 180;
const view = (vector: number[]): SurveyView => ({ yaw_deg: 0, pitch_deg: 0, light: "bright", model_id: "image-tool-dinov2-base", model_sha256: "a".repeat(64), vector });
const jpeg = new Uint8Array([1, 2, 3]);

beforeEach(() => { resetDb(); __resetRoomsForTests(); __resetAimersForTests(); __resetTurnTraceForTests(); setHouseholdSettingValue(TURN_TRACE_KEY, true); });
afterEach(() => { setHouseholdSettingValue(TURN_TRACE_KEY, false); __resetTurnTraceForTests(); __resetAimersForTests(); });

async function robot(surveyed: boolean): Promise<{ deviceId: string; sent: Array<Record<string, unknown>>; tokens: () => Array<string | undefined> }> {
  await new TestClient().post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
  const actor = db.select().from(people).where(eq(people.displayName, "Sage")).get()!;
  const { deviceId } = issueDeviceToken(actor.id, "robot", "Rivet");
  if (surveyed) {
    const now = new Date().toISOString();
    const id = createPlace({ name: "Den", views: [view([1, 0, 0])], things: [{ label: "couch", class: "object", bearing_deg: 40 }], now });
    recordSighting(id, { views: [], things: [{ label: "tv", class: "screen", bearing_deg: -60 }] }, now, { offsetDeg: 0 });
    noteFinishedSurvey({ deviceId, verdict: "known", placeId: id, placeName: "Den", seenAgain: 0, added: 0, dropped: 0, survey: { views: [], things: [] } });
    setRobotBearingOffset(deviceId, 0);
  }
  const sent: Array<Record<string, unknown>> = [];
  registerRobotAimer(deviceId, (message) => { sent.push(message); if (message.hold_s) deliver(deviceId, String(message.aim_id), { jpeg, pose: { yaw_deg: message.yaw_deg ?? 0, pitch_deg: 0 } as never }); });
  const trace = beginTurnTrace();
  setDeviceTurnTrace(deviceId, trace);
  return { deviceId, sent, tokens: () => turnTraces().flatMap((row) => row.stages.filter((s) => s.stage === "robot_action").map((s) => s.reason)) };
}

test("a surveyed room: the head turns to the map's television, with no sound heard from it yet", async () => {
  const { deviceId, sent, tokens } = await robot(true);
  expect(await pictureOfScreen(deviceId)).toBe(jpeg);
  expect(sent[0]).toMatchObject({ type: "command", name: "aim" });
  expect(Math.abs((sent[0]!.yaw_deg as number) + 60)).toBeLessThan(2);
  expect(sent[1]).toMatchObject({ name: "aim", hold_s: 0 }); // the head is let go
  expect(tokens()).toEqual(["aim:map_screen", "aim:picture"]);
});

test("no map: the head turns to the other voice in the room, away from whoever woke the bot", async () => {
  const { deviceId, sent, tokens } = await robot(false);
  const labeler = sourceLabelerFor(deviceId);
  labeler.woke(rad(0));
  for (let i = 0; i < 5; i += 1) labeler.noteDirection(rad(-58));
  expect(await pictureOfScreen(deviceId)).toBe(jpeg);
  expect(Math.abs((sent[0]!.yaw_deg as number) + 58)).toBeLessThan(3);
  expect(tokens()).toEqual(["aim:other_voice", "aim:picture"]);
});

test("nothing says where a screen is: the head stays put and the record says so", async () => {
  const { deviceId, sent, tokens } = await robot(false);
  expect(await pictureOfScreen(deviceId)).toBeNull();
  expect(sent).toEqual([]);
  expect(tokens()).toEqual(["aim:none"]);
});
