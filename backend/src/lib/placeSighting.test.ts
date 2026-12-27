import { beforeEach, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { app } from "@/app";
import { db } from "@/db";
import { people } from "@/db/schema";
import { addDeviceCapability } from "@/lib/devices";
import { createPlace, listPlaces, rememberedBearing, rememberedElevation, recordSighting, type SurveyView } from "@/lib/placeMemory";
import { __resetRoomsForTests, noteFinishedSurvey } from "@/lib/placeRoom";
import { __resetPlaceSightingsForTests, __setPlaceSightingRecognizeForTests } from "@/lib/placeSighting";
import { __resetRobotGeometryForTests, rememberGeometry } from "@/lib/robotGeometry";
import { setValue, setHouseholdSettingValue } from "@/lib/settings";
import { TestClient } from "../../tests/client";
import { resetDb } from "../../tests/reset-db";
import type { PersonRow } from "@/types";

const g = { hfov_deg: 60, vfov_deg: 40, yaw_min_deg: -160, yaw_max_deg: 160, pitch_min_deg: -30, pitch_max_deg: 30 };
const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xd9]);
const pose = { yaw_deg: 20, pitch_deg: 5, body_yaw_deg: 0, settled: true };
const view = (vector: number[]): SurveyView => ({ yaw_deg: 0, pitch_deg: 0, light: "bright", model_id: "image-tool-dinov2-base", model_sha256: "a".repeat(64), vector });

beforeEach(() => { resetDb(); __resetRoomsForTests(); __resetPlaceSightingsForTests(); __setPlaceSightingRecognizeForTests(null); __resetRobotGeometryForTests(); setHouseholdSettingValue("home.robots.enabled", true); });

test("phase3 one path keeps find elevation in the shared sighting store", async () => {
  const owner = new TestClient();
  await owner.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
  const person = db.select().from(people).where(eq(people.displayName, "Sage")).get() as PersonRow;
  const { deviceId } = (await import("@/lib/deviceTokens")).issueDeviceToken(person.id, "robot", "Rivet");
  const id = createPlace({ name: "Den", views: [view([1, 0, 0])], things: [{ label: "tv", class: "object", bearing_deg: 0, elevation_deg: 1 }], now: new Date().toISOString() });
  noteFinishedSurvey({ deviceId: deviceId, verdict: "known", placeId: id, placeName: "Den", seenAgain: 0, added: 0, dropped: 0, survey: { views: [], things: [] } });
  recordSighting(id, { views: [], things: [{ label: "tv", class: "object", bearing_deg: 10, elevation_deg: 12, source_id: `source-robot-${deviceId}` }] }, new Date().toISOString(), { offsetDeg: 0 });
  expect(rememberedBearing(id, "tv")).toBe(10);
  expect(rememberedElevation(id, "tv")).toBe(12);
});

test("phase3 survey geometry uses directionOf and keeps views without geometry", async () => {
  const { acceptSurveyFrame, finishSurvey, __resetSurveysForTests } = await import("@/lib/placeSurvey");
  __resetSurveysForTests();
  const dep = { look: async () => ({ objects: [{ label: "couch", score: .9, box: [.7, .4, .9, .6] }] }), fingerprint: async () => ({ vector: [1, 0, 0], model_id: "image-tool-dinov2-base", model_sha256: "a".repeat(64) }), geometry: () => g };
  const now = new Date().toISOString();
  for (const sid of ["g1", "g2", "g3"]) {
    for (let i = 0; i < 3; i++) await acceptSurveyFrame({ deviceId: "survey-geom", surveyId: sid, jpeg, yawDeg: 20 + i, pitchDeg: 5, light: "bright" }, dep);
    await finishSurvey({ deviceId: "survey-geom", surveyId: sid, now });
  }
  const id = listPlaces()[0]!.id;
  expect(rememberedBearing(id, "couch")).not.toBeNull();
  expect(rememberedElevation(id, "couch")).toBeDefined();
  __resetSurveysForTests();
  const noGeometry = { ...dep, geometry: () => null };
  for (let i = 0; i < 3; i++) await acceptSurveyFrame({ deviceId: "survey-no-geom", surveyId: "ng", jpeg, yawDeg: 20 + i, pitchDeg: 5, light: "bright" }, noGeometry);
  const result = await finishSurvey({ deviceId: "survey-no-geom", surveyId: "ng", now });
  expect(result.ok).toBe(true);
});

test("phase3 ordinary picture records weighted things once through the real route", async () => {
  const owner = new TestClient();
  await owner.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
  const person = db.select().from(people).where(eq(people.displayName, "Sage")).get() as PersonRow;
  const { issueDeviceToken } = await import("@/lib/deviceTokens");
  const { token, deviceId } = issueDeviceToken(person.id, "robot", "Rivet");
  addDeviceCapability(deviceId, "camera");
  (await import("@/lib/robotCredentials")).storeRobotCredential(deviceId, "192.0.2.10", "pollen", "a-freshly-rotated-password");
  const robot = new TestClient();
  await robot.post("/api/auth/devices/redeem", { token });
  setValue(person, `device:${deviceId}`, "robot.vision", "continual");
  const id = createPlace({ name: "Den", views: [view([1, 0, 0])], things: [{ label: "tv", class: "object", bearing_deg: 0 }], now: new Date().toISOString() });
  noteFinishedSurvey({ deviceId, verdict: "known", placeId: id, placeName: "Den", seenAgain: 0, added: 0, dropped: 0, survey: { views: [], things: [] } });
  rememberGeometry(deviceId, g);
  const { __setPlaceSightingRecognizeForTests } = await import("@/lib/placeSighting");
  __setPlaceSightingRecognizeForTests(async () => ({ source_id: `source-robot-${deviceId}`, at: new Date().toISOString(), objects: [{ label: "tv", score: .9, box: [.6, .4, .8, .6] }, { label: "person", score: .9, box: [.1, .1, .3, .3] }, { label: "cup", score: .9, box: [.2, .2, .4, .4] }], people: [], vehicles: [], packages: [], carriers: [], narration: "", confidence: .9, tiers: [], withheld: [] }) as never);
  const response = await robot.postBytes("/api/devices/me/vision?purpose=ask&yaw=20&pitch=5&body_yaw=0&settled=1", jpeg, "image/jpeg");
  expect(response.status).toBe(200);
  await new Promise((resolve) => setTimeout(resolve, 20));
  const labels = listPlaces()[0]!.things.map((one) => one.label);
  expect(labels).toContain("tv");
  expect(labels).not.toContain("cup");
  expect(labels).not.toContain("person");
});
