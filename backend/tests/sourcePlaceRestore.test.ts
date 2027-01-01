// A hub restart forgets everything held in memory. The room a bot stands in comes back from the stored place records (the place its own
// looks last added to), so the source label still has its map (docs/design/source-from-room-map-2026-12-31.md, "After a restart").
import { beforeEach, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { placeLandmarks } from "@/db/schema";
import { robotBearingOffset, setRobotBearingOffset } from "@/lib/findAim";
import { createPlace, recordSighting, robotSourceId, type SurveyView } from "@/lib/placeMemory";
import { __resetRoomsForTests, currentPlace, noteFinishedSurvey, placeUnchecked, roomCueLine } from "@/lib/placeRoom";
import { __resetPlaceSightingsForTests, lookedAt } from "@/lib/placeSighting";
import { DEFAULT_ROBOT_GEOMETRY, rememberGeometry } from "@/lib/robotGeometry";
import { __resetSourceLabelsForTests, sourceLabelerFor } from "@/lib/robotSourceLabel";
import { resetDb } from "./reset-db";
import { pairedBot, rad } from "./sourceRoomRig";

const view = (vector: number[]): SurveyView => ({ yaw_deg: 0, pitch_deg: 0, light: "bright", model_id: "image-tool-dinov2-base", model_sha256: "a".repeat(64), vector });

/** The bot looked around its room (a couch, a lamp and a television 60 degrees to its right), then the hub restarted. */
function surveyedThenRestarted(deviceId: string, at = new Date().toISOString()): string {
  const source_id = robotSourceId(deviceId);
  const id = createPlace({ name: "Den", views: [view([1, 0, 0])], things: [{ label: "couch", class: "object", bearing_deg: 40, source_id }, { label: "shelf", class: "object", bearing_deg: 0, source_id }], now: at });
  recordSighting(id, { views: [], things: [{ label: "tv", class: "screen", bearing_deg: -60, source_id }] }, at, { offsetDeg: 0 });
  noteFinishedSurvey({ deviceId, verdict: "known", placeId: id, placeName: "Den", seenAgain: 0, added: 0, dropped: 0, survey: { views: [], things: [] } });
  __resetRoomsForTests();
  __resetSourceLabelsForTests();
  return id;
}

beforeEach(() => { resetDb(); __resetRoomsForTests(); __resetSourceLabelsForTests(); __resetPlaceSightingsForTests(); });

test("after a restart the bot is still in the room it last looked around, and a line from the television's bearing is a screen", async () => {
  const { deviceId } = await pairedBot();
  const id = surveyedThenRestarted(deviceId);
  expect(currentPlace(deviceId)).toEqual({ placeId: id, name: "Den" });
  expect(roomCueLine(deviceId)).toContain("Den");
  const label = sourceLabelerFor(deviceId).label({ directionRad: rad(-60) });
  expect(label.source).toBe("screen");
  expect(label.evidence).toContain("map_screen");
  expect(label.evidence).not.toContain("no_map");
});

test("another bot's room is not taken for this bot's", async () => {
  const { deviceId } = await pairedBot();
  surveyedThenRestarted("some-other-bot");
  expect(currentPlace(deviceId)).toBeNull();
});

test("records older than a day say nothing about where the bot stands now", async () => {
  const { deviceId } = await pairedBot();
  surveyedThenRestarted(deviceId, new Date(Date.now() - 30 * 3600_000).toISOString());
  expect(currentPlace(deviceId)).toBeNull();
});

test("a forgotten place does not come back", async () => {
  const { deviceId } = await pairedBot();
  const id = surveyedThenRestarted(deviceId);
  db.delete(placeLandmarks).where(eq(placeLandmarks.placeId, id)).run();
  expect(currentPlace(deviceId)).toBeNull();
});

test("a place read back is unchecked until a look finds two things where the records have them; that look sets which way the bot faces", async () => {
  const { deviceId } = await pairedBot();
  surveyedThenRestarted(deviceId);
  rememberGeometry(deviceId, DEFAULT_ROBOT_GEOMETRY);
  setRobotBearingOffset(deviceId, 0);
  expect(currentPlace(deviceId)).not.toBeNull();
  expect(placeUnchecked(deviceId)).toBe(true);
  // The bot was turned 30 degrees to its left while the hub was down: everything now reads 30 degrees further right.
  const recognize = (async () => ({ objects: [{ label: "couch", score: 0.9, box: [0.1, 0.4, 0.3, 0.6] }, { label: "shelf", score: 0.9, box: [0.7, 0.4, 0.9, 0.6] }] })) as never;
  const seen = await lookedAt(deviceId, new Uint8Array([1]), { yaw_deg: -10, pitch_deg: 0, body_yaw_deg: 0, settled: true }, { recognize });
  expect(seen.map((one) => one.label).sort()).toEqual(["couch", "shelf"]);
  expect(placeUnchecked(deviceId)).toBe(false);
  expect(Number.isFinite(robotBearingOffset(deviceId))).toBe(true);
});

test("a look in an unchecked room that finds one known thing writes nothing to that room", async () => {
  const { deviceId } = await pairedBot();
  const id = surveyedThenRestarted(deviceId);
  rememberGeometry(deviceId, DEFAULT_ROBOT_GEOMETRY);
  expect(currentPlace(deviceId)).not.toBeNull();
  const before = db.select().from(placeLandmarks).where(eq(placeLandmarks.placeId, id)).all().length;
  const recognize = (async () => ({ objects: [{ label: "couch", score: 0.9, box: [0.1, 0.4, 0.3, 0.6] }, { label: "bed", score: 0.9, box: [0.7, 0.4, 0.9, 0.6] }] })) as never;
  await lookedAt(deviceId, new Uint8Array([1]), { yaw_deg: -10, pitch_deg: 0, body_yaw_deg: 0, settled: true }, { recognize });
  expect(placeUnchecked(deviceId)).toBe(true);
  expect(db.select().from(placeLandmarks).where(eq(placeLandmarks.placeId, id)).all().length).toBe(before);
});
