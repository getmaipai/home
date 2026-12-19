// PERCEPT-49, rules I13 and I4: an unnamed face seen again is known as the same one, kept encrypted (see unnamedPersonStored.test.ts for the restart, the admin list and the forget).
import { beforeEach, expect, test } from "bun:test";
import { resetDb } from "../reset-db";
import { db } from "@/db";
import { biometricPrints, people } from "@/db/schema";
import type { Face } from "@/lib/pictures/likeness/faces";
import { __setFaceModelForTests, recognizeFaces } from "@/lib/robotFaces";
import { __resetRobotVisionForTests, __setCaptionForTests, __setLookForTests, acceptFrame, sceneContextLine } from "@/lib/robotVision";
import { __setPicturedForTests } from "@/lib/picturedRegions";
import { setHouseholdSettingValue } from "@/lib/settings";
import { __resetSeenBeforeForTests, forgetUnnamedFaces, SEEN_BEFORE_TTL_MS, seenBefore } from "@/lib/perception/seenBefore";
import { setValue } from "@/lib/settings";
import { TestClient } from "../client";
import { newBiometricPrintId } from "@/lib/id";
import { encryptSecret } from "@/lib/secrets";
import type { PersonRow } from "@/types";

const vec = (hot: number) => Float32Array.from({ length: 128 }, (_, i) => (i === hot ? 1 : 0));
const face: Face = { bbox: [0, 0, 16, 16], rightEye: [4, 6], leftEye: [12, 6], nose: [8, 10], rightMouth: [5, 13], leftMouth: [11, 13], score: 0.9 };
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xd9]);
let shown = vec(1);

beforeEach(() => {
  resetDb();
  __resetSeenBeforeForTests();
  shown = vec(1);
  __setFaceModelForTests({ toPng: async (b) => b, detect: async () => [face], embed: async () => shown });
});

test("the same face returns as the same unnamed person, a different one does not", () => {
  const first = seenBefore(null, vec(1), 1000);
  expect(first.seenBefore).toBe(false);
  const again = seenBefore(null, vec(1), 2000);
  expect(again).toEqual({ id: first.id, seenBefore: true });
  const other = seenBefore(null, vec(2), 3000);
  expect(other.seenBefore).toBe(false);
  expect(other.id).not.toBe(first.id);
});

test("with no owner yet the face is held in memory only, so a restart forgets it, and so does 30 days, counted from the first sighting", () => {
  seenBefore(null, vec(1), 1000);
  __resetSeenBeforeForTests();
  expect(seenBefore(null, vec(1), 2000).seenBefore).toBe(false);
  expect(seenBefore(null, vec(1), 2000 + SEEN_BEFORE_TTL_MS - 1).seenBefore).toBe(true);
  expect(seenBefore(null, vec(1), 2000 + SEEN_BEFORE_TTL_MS + 1).seenBefore).toBe(false);
  expect(SEEN_BEFORE_TTL_MS).toBe(30 * 24 * 60 * 60 * 1000);
});

test("recognition remembers an unmatched face only when an admin turned it on, and keeps it only as an encrypted print with no person or name", async () => {
  const owner = new TestClient();
  expect((await owner.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" })).status).toBe(201);
  const row = db.select().from(people).get()! as PersonRow;
  const device = "device-seen-before";
  expect((await recognizeFaces(JPEG, device)).seenBefore).toBeUndefined();
  expect(seenBefore(null, vec(1)).seenBefore).toBe(false);
  expect(forgetUnnamedFaces(row)).toMatchObject({ ok: true, forgotten: 1 });   // the probe above stored one; the admin forgets it
  __resetSeenBeforeForTests();
  expect(setValue(row, `device:${device}`, "robot.perception.seen_before", true).ok).toBe(true);
  expect(await recognizeFaces(JPEG, device)).toEqual({ names: [], unknown: 1, seenBefore: 0 });
  expect(await recognizeFaces(JPEG, device)).toEqual({ names: [], unknown: 1, seenBefore: 1 });
  const kept = db.select().from(biometricPrints).all().filter((r) => r.deletedAt === null);
  expect(kept.length).toBe(1);
  expect(kept[0]).toMatchObject({ personId: null, subjectName: null, subjectKind: "met_at_home" });
  expect(kept[0]!.embeddingEncrypted).not.toMatch(/^\[/);
});

test("the store keeps no more than 200 faces, dropping the oldest", () => {
  const wide = (hot: number) => Float32Array.from({ length: 256 }, (_, i) => (i === hot ? 1 : 0));
  for (let i = 0; i < 201; i++) seenBefore(null, wide(i), i);
  expect(seenBefore(null, wide(200), 500).seenBefore).toBe(true);
  expect(seenBefore(null, wide(0), 501).seenBefore).toBe(false);
});

test("someone enrolled who opted out is not remembered as an unnamed face", async () => {
  const owner = new TestClient();
  expect((await owner.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" })).status).toBe(201);
  const row = db.select().from(people).get()! as PersonRow;
  const now = new Date().toISOString();
  db.insert(biometricPrints).values({ id: newBiometricPrintId(), personId: row.id, modality: "face", modelId: "sface-2021dec", modelSha256: "test-sha256", dim: 128, embeddingEncrypted: encryptSecret(JSON.stringify(Array.from(vec(1)))), capturedBy: null, consentAt: now, consentedByPersonId: row.id, createdAt: now, updatedAt: now, deletedAt: null, hlc: "1700000000000:0:seen" }).run();
  expect(setValue(row, `person:${row.id}`, "person.vision.watch", "off").ok).toBe(true);
  expect(setValue(row, "device:d1", "robot.perception.seen_before", true).ok).toBe(true);
  await recognizeFaces(JPEG, "d1");
  expect(await recognizeFaces(JPEG, "d1")).toEqual({ names: [], unknown: 1, seenBefore: 0 });
  expect(seenBefore(null, vec(1)).seenBefore).toBe(false);
});

test("with nobody enrolled, a frame still says an unnamed face was seen before", async () => {
  const owner = new TestClient();
  expect((await owner.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" })).status).toBe(201);
  const row = db.select().from(people).get()! as PersonRow;
  setHouseholdSettingValue("home.robots.enabled", true);
  __resetRobotVisionForTests();
  __setLookForTests(null);
  __setPicturedForTests(async (bytes) => bytes);
  __setCaptionForTests(async () => "A person by a window.");
  expect(setValue(row, "device:d2", "robot.perception.seen_before", true).ok).toBe(true);
  const frame = (now: number) => acceptFrame({ deviceId: "d2", bytes: JPEG, people: 1, brightness: "unknown", purpose: "ask", now });
  await frame(1_000_000);
  await frame(1_060_000);
  expect(sceneContextLine("d2", 1_061_000)).toContain("1 of them seen before");
}, 30_000);
