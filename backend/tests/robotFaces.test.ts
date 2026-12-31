// ROBOT-FACE-NAMING (owner-approved 2026-12-13): a robot's camera picture carries names for the people Home can match against their own
// enrolled face print. These tests pin who may be named, when recognition runs at all, where the threshold sits and what the scene line
// tells the turn. The face models come through the test seam, so no ONNX loads here.
import { beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { eq } from "drizzle-orm";
import { TestClient } from "./client";
import { resetDb } from "./reset-db";
import { db } from "@/db";
import { biometricPrints, people } from "@/db/schema";
import { newBiometricPrintId } from "@/lib/id";
import { issueDeviceToken } from "@/lib/deviceTokens";
import type { Face } from "@/lib/pictures/likeness/faces";
import { storeRobotCredential } from "@/lib/robotCredentials";
import { __setFaceModelForTests, FACE_MATCH_THRESHOLD, recognizeFaces, type FaceModelSeam } from "@/lib/robotFaces";
import { recordSpokenRelation } from "@/lib/perception/relations";
import { __resetRobotVisionForTests, __setCaptionForTests, __setLookForTests, acceptFrame, sceneContextLine, sceneFor, SCENE_TTL_MS } from "@/lib/robotVision";
import { __setPicturedForTests } from "@/lib/picturedRegions";
import { encryptSecret } from "@/lib/secrets";
import { setHouseholdSettingValue, setValue } from "@/lib/settings";
import type { PersonRow } from "@/types";

const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0xff, 0xd9]);
const CAPTION = "A tidy living room with a sofa and two people standing near a window.";
// One look may run up to 20 s, so these tests need more than bun's 5 s default per test.
setDefaultTimeout(30_000);

const SAGE_PRINT = Array.from({ length: 128 }, (_, i) => i / 128);
// A second person whose vector sits well away from the first one's, so a face is told from the other by cosine alone.
const MARLOW_PRINT = Array.from({ length: 128 }, (_, i) => (i === 64 ? 1 : 0));
const NOVA_PRINT = Array.from({ length: 128 }, (_, i) => (i === 0 ? 1 : 0));
const KIT_PRINT = Array.from({ length: 128 }, (_, i) => (i === 96 ? 1 : 0));

beforeEach(() => {
  __setLookForTests(null);
  __setPicturedForTests(async (bytes) => bytes);
  resetDb();
  setHouseholdSettingValue("home.robots.enabled", true);
  __resetRobotVisionForTests();
  __setCaptionForTests(async () => CAPTION);
});

async function household() {
  const owner = new TestClient();
  expect((await owner.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" })).status).toBe(201);
  const ownerRow = db.select().from(people).where(eq(people.displayName, "Sage")).get()! as PersonRow;
  const { token, deviceId } = issueDeviceToken(ownerRow.id, "robot", "StackChan");
  storeRobotCredential(deviceId, "192.0.2.10", "pollen", "a-freshly-rotated-password");
  const robot = new TestClient();
  expect((await robot.post("/api/auth/devices/redeem", { token })).status).toBe(200);
  return { owner, ownerRow, deviceId, robot };
}

/** Enroll one face print directly, the way the enrollment route stores it. */
function enroll(personId: string, embedding: number[]): void {
  const now = new Date().toISOString();
  db.insert(biometricPrints)
    .values({
      id: newBiometricPrintId(),
      personId,
      modality: "face",
      modelId: "sface-2021dec",
      modelSha256: "test-sha256",
      dim: embedding.length,
      embeddingEncrypted: encryptSecret(JSON.stringify(embedding)),
      capturedBy: null,
      consentAt: now,
      consentedByPersonId: personId,
      createdAt: now,
      updatedAt: now,
      deletedAt: null,
      hlc: "1700000000000:0:robotfaces",
    })
    .run();
}

const setWatch = (row: PersonRow, personId: string, level: string) => expect(setValue(row, `person:${personId}`, "person.vision.watch", level).ok).toBe(true);
const setCameraLevel = (row: PersonRow, deviceId: string, level: string) => expect(setValue(row, `device:${deviceId}`, "robot.camera.watch_level", level).ok).toBe(true);
const rowFor = (personId: string): PersonRow => db.select().from(people).where(eq(people.id, personId)).get()! as PersonRow;

async function addPerson(client: TestClient, displayName: string, role = "adult"): Promise<{ id: string }> {
  const res = await client.post("/api/people", { displayName, role, secret: "adultpin1" });
  expect(res.status).toBe(201);
  return (await res.json()) as { id: string };
}

/** The recognized names of one scene, in order. */
const namedNames = (scene: { faces?: { names: Array<{ personId: string; name: string }> } }): string[] => (scene.faces?.names ?? []).map((entry) => entry.name);

const unit = (values: Float32Array): Float32Array => {
  const magnitude = Math.sqrt(values.reduce((sum, value) => sum + value * value, 0));
  return Float32Array.from(values, (value) => value / magnitude);
};

/** A vector whose cosine with `base` is exactly `target`, built from `base` and one direction orthogonal to it. */
function vectorAt(base: number[], target: number): Float32Array {
  const along = unit(Float32Array.from(base));
  const across = unit(Float32Array.from({ length: base.length }, (_, i) => (i % 2 === 0 ? 1 : -1)));
  const dot = along.reduce((sum, value, i) => sum + value * across[i]!, 0);
  const sideways = unit(Float32Array.from(across, (value, i) => value - dot * along[i]!));
  const t = Math.sqrt(1 / (target * target) - 1);
  return Float32Array.from(along, (value, i) => value + t * sideways[i]!);
}

const faceAt = (index: number): Face => ({
  bbox: [index * 20, 0, 16, 16],
  rightEye: [index * 20 + 4, 6],
  leftEye: [index * 20 + 12, 6],
  nose: [index * 20 + 8, 10],
  rightMouth: [index * 20 + 5, 13],
  leftMouth: [index * 20 + 11, 13],
  score: 0.9,
});

/** The local face models as a seam: one detected face per vector, embedded in order. */
function seamWith(vectors: Float32Array[]): FaceModelSeam & { calls: { detect: number; embed: number } } {
  const calls = { detect: 0, embed: 0 };
  let next = 0;
  return {
    calls,
    async toPng(jpeg) {
      return jpeg;
    },
    async detect() {
      calls.detect++;
      next = 0;
      return vectors.map((_vector, index) => faceAt(index));
    },
    async embed() {
      calls.embed++;
      return vectors[next++] ?? null;
    },
  };
}

describe("ROBOT-FACE-NAMING: who may be named", () => {
  test("a person set to identify is named, and the name lives only in the scene", async () => {
    const { ownerRow, deviceId } = await household();
    setWatch(ownerRow, ownerRow.id, "identify");
    enroll(ownerRow.id, SAGE_PRINT);
    const seam = seamWith([Float32Array.from(SAGE_PRINT)]);
    __setFaceModelForTests(seam);

    const outcome = await acceptFrame({ deviceId, bytes: JPEG, people: 1, brightness: "unknown", purpose: "ask", now: 1_000_000 });
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.scene.faces?.names).toEqual([{ personId: ownerRow.id, name: "Sage" }]);
    expect(outcome.scene.faces?.unknown).toBe(0);
    expect(namedNames(sceneFor(deviceId, 1_000_000 + SCENE_TTL_MS - 1) ?? {})).toEqual(["Sage"]);
    expect(sceneFor(deviceId, 1_000_000 + SCENE_TTL_MS)).toBeNull();
  });

  test("owner ruling 2026-12-13: a child and a teen are named, and only an explicit off keeps anyone out", async () => {
    const { owner, ownerRow, deviceId } = await household();
    const marlow = await addPerson(owner, "Marlow");
    const nova = await addPerson(owner, "Nova", "child");
    const kit = await addPerson(owner, "Kit", "teen");
    setWatch(ownerRow, ownerRow.id, "identify");
    // Marlow and Nova never touch the setting: person level "presence" is the default and counts.
    enroll(ownerRow.id, SAGE_PRINT);
    enroll(marlow.id, MARLOW_PRINT);
    enroll(nova.id, NOVA_PRINT);
    enroll(kit.id, KIT_PRINT);
    setWatch(rowFor(kit.id), kit.id, "off");
    __setFaceModelForTests(seamWith([Float32Array.from(MARLOW_PRINT), Float32Array.from(SAGE_PRINT), Float32Array.from(NOVA_PRINT), Float32Array.from(KIT_PRINT)]));

    const outcome = await acceptFrame({ deviceId, bytes: JPEG, people: 4, brightness: "unknown", purpose: "ask", now: 1_000_000 });
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(namedNames(outcome.scene)).toEqual(["Marlow", "Sage", "Nova"]);
    expect(outcome.scene.faces?.unknown).toBe(1);

    // With the robot's own camera level explicitly off, nobody is named and every face counts as unknown.
    setCameraLevel(ownerRow, deviceId, "off");
    const quiet = await acceptFrame({ deviceId, bytes: JPEG, people: 4, brightness: "unknown", purpose: "ask", now: 1_060_000 });
    expect(quiet.ok).toBe(true);
    if (!quiet.ok) return;
    expect(namedNames(quiet.scene)).toEqual([]);
    expect(quiet.scene.faces?.unknown).toBe(4);
  });

  test("the robot's own camera watch level only excludes on an explicit off", async () => {
    const { ownerRow, deviceId } = await household();
    setWatch(ownerRow, ownerRow.id, "identify");
    enroll(ownerRow.id, SAGE_PRINT);
    setCameraLevel(ownerRow, deviceId, "presence");
    __setFaceModelForTests(seamWith([Float32Array.from(SAGE_PRINT)]));

    const outcome = await acceptFrame({ deviceId, bytes: JPEG, people: 1, brightness: "unknown", purpose: "ask", now: 1_000_000 });
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(namedNames(outcome.scene)).toEqual(["Sage"]);

    // Only an explicit off on the robot's camera names nobody, and the face counts as unrecognized.
    setCameraLevel(ownerRow, deviceId, "off");
    const quiet = await acceptFrame({ deviceId, bytes: JPEG, people: 1, brightness: "unknown", purpose: "ask", now: 1_060_000 });
    expect(quiet.ok).toBe(true);
    if (!quiet.ok) return;
    expect(namedNames(quiet.scene)).toEqual([]);
    expect(quiet.scene.faces?.unknown).toBe(1);
  });

  test("with no enrolled print and appearance guesses off for this robot, no model is loaded at all", async () => {
    const { ownerRow, deviceId } = await household();
    expect(setValue(ownerRow, `device:${deviceId}`, "robot.perception.attributes", false).ok).toBe(true);
    expect(setValue(ownerRow, `device:${deviceId}`, "robot.perception.seen_before", false).ok).toBe(true);
    const seam = seamWith([Float32Array.from(SAGE_PRINT)]);
    __setFaceModelForTests(seam);

    const outcome = await acceptFrame({ deviceId, bytes: JPEG, people: 1, brightness: "unknown", purpose: "ask", now: 1_000_000 });
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(seam.calls.detect).toBe(0);
    expect(outcome.scene.faces).toBeUndefined();
  });

  test("on an adult's robot, where appearance guesses ship on (D1), faces are found even with no enrolled print", async () => {
    const { deviceId } = await household();
    const seam = seamWith([Float32Array.from(SAGE_PRINT)]);
    __setFaceModelForTests(seam);

    const outcome = await acceptFrame({ deviceId, bytes: JPEG, people: 1, brightness: "unknown", purpose: "ask", now: 1_000_000 });
    expect(outcome.ok).toBe(true);
    expect(seam.calls.detect).toBe(1);
  });

  test("recognition waits for a changed picture or a result older than 30 s", async () => {
    const { ownerRow, deviceId } = await household();
    setWatch(ownerRow, ownerRow.id, "identify");
    enroll(ownerRow.id, SAGE_PRINT);
    const seam = seamWith([Float32Array.from(SAGE_PRINT)]);
    __setFaceModelForTests(seam);

    expect((await acceptFrame({ deviceId, bytes: JPEG, people: 1, brightness: "unknown", purpose: "scene", now: 1_000_000 })).ok).toBe(true);
    expect(seam.calls.detect).toBe(1);
    // Same objects, same face count, well inside 30 s: the names already kept stand and nothing runs again.
    expect((await acceptFrame({ deviceId, bytes: JPEG, people: 1, brightness: "unknown", purpose: "scene", now: 1_010_000 })).ok).toBe(true);
    expect(seam.calls.detect).toBe(1);
    // Thirty seconds on, the same picture is matched again.
    expect((await acceptFrame({ deviceId, bytes: JPEG, people: 1, brightness: "unknown", purpose: "scene", now: 1_031_000 })).ok).toBe(true);
    expect(seam.calls.detect).toBe(2);
  });
});

describe("ROBOT-FACE-NAMING: the match and the scene line", () => {
  test(`a face is named at ${FACE_MATCH_THRESHOLD} cosine or better, and unrecognized below it`, async () => {
    const { ownerRow, deviceId } = await household();
    setWatch(ownerRow, ownerRow.id, "identify");
    enroll(ownerRow.id, SAGE_PRINT);
    __setFaceModelForTests(seamWith([vectorAt(SAGE_PRINT, 0.45), vectorAt(SAGE_PRINT, 0.35)]));

    const named = await recognizeFaces(JPEG, deviceId);
    expect(named.names.map((entry) => entry.name)).toEqual(["Sage"]);
    expect(named.unknown).toBe(1);

    // A person is never counted twice, however many of their faces are in the picture.
    __setFaceModelForTests(seamWith([Float32Array.from(SAGE_PRINT), Float32Array.from(SAGE_PRINT)]));
    const twice = await recognizeFaces(JPEG, deviceId);
    expect(twice.names.map((entry) => entry.name)).toEqual(["Sage"]);
    expect(twice.unknown).toBe(0);
  });

  test("PM-R3: a recognized person who is the asker's sister is said to be, to the asker only", async () => {
    const { owner, ownerRow, deviceId } = await household();
    const marlow = await addPerson(owner, "Marlow");
    setWatch(ownerRow, ownerRow.id, "identify");
    setWatch(rowFor(marlow.id), marlow.id, "identify");
    enroll(ownerRow.id, SAGE_PRINT);
    enroll(marlow.id, MARLOW_PRINT);
    expect(recordSpokenRelation({ speaker: ownerRow, named: { id: marlow.id }, relation: "sister" })).toEqual({ ok: true });
    __setFaceModelForTests(seamWith([Float32Array.from(SAGE_PRINT), Float32Array.from(MARLOW_PRINT)]));
    expect((await acceptFrame({ deviceId, bytes: JPEG, people: 2, brightness: "unknown", purpose: "ask", now: 1_000_000 })).ok).toBe(true);
    expect(sceneContextLine(deviceId, 1_001_000, false, "full", { id: ownerRow.id })!).toContain("Marlow is your sister.");
    expect(sceneContextLine(deviceId, 1_001_000, false, "full", { id: marlow.id })!).not.toContain("is your sister");
    expect(sceneContextLine(deviceId, 1_001_000)!).not.toContain("is your sister");
  });

  test("the scene line lists the recognized names and how many faces it did not match", async () => {
    const { owner, ownerRow, deviceId } = await household();
    const marlow = await addPerson(owner, "Marlow");
    setWatch(ownerRow, ownerRow.id, "identify");
    setWatch(rowFor(marlow.id), marlow.id, "identify");
    enroll(ownerRow.id, SAGE_PRINT);
    enroll(marlow.id, MARLOW_PRINT);
    __setFaceModelForTests(seamWith([Float32Array.from(SAGE_PRINT), Float32Array.from(MARLOW_PRINT), vectorAt(SAGE_PRINT, 0.2)]));

    expect((await acceptFrame({ deviceId, bytes: JPEG, people: 3, brightness: "unknown", purpose: "ask", now: 1_000_000 })).ok).toBe(true);
    const line = sceneContextLine(deviceId, 1_001_000)!;
    expect(line).toContain("Recognized from enrolled faces: Sage, Marlow.");
    expect(line).toContain("plus 1 not recognized.");
    expect(line).toContain(CAPTION);
    expect(line).toContain("Name only the people listed as recognized; for everyone else never name anyone from how they look.");

    // With nobody recognized the line says so instead of listing an empty set.
    __resetRobotVisionForTests();
    __setFaceModelForTests(seamWith([vectorAt(SAGE_PRINT, 0.1)]));
    expect((await acceptFrame({ deviceId, bytes: JPEG, people: 1, brightness: "unknown", purpose: "ask", now: 2_000_000 })).ok).toBe(true);
    const alone = sceneContextLine(deviceId, 2_001_000)!;
    expect(alone).toContain("Recognized from enrolled faces: none.");
    expect(alone).toContain("is not someone you named earlier");
    expect(alone).toContain("plus 1 not recognized.");
  });

  test("a revoked print drops its name from the context line while the scene still lasts", async () => {
    const { owner, ownerRow, deviceId } = await household();
    const marlow = await addPerson(owner, "Marlow");
    setWatch(ownerRow, ownerRow.id, "identify");
    setWatch(rowFor(marlow.id), marlow.id, "identify");
    enroll(ownerRow.id, SAGE_PRINT);
    enroll(marlow.id, MARLOW_PRINT);
    __setFaceModelForTests(seamWith([Float32Array.from(SAGE_PRINT), Float32Array.from(MARLOW_PRINT)]));

    expect((await acceptFrame({ deviceId, bytes: JPEG, people: 2, brightness: "unknown", purpose: "ask", now: 1_000_000 })).ok).toBe(true);
    expect(sceneContextLine(deviceId, 1_001_000)).toContain("Recognized from enrolled faces: Sage, Marlow.");

    // Revoke Marlow's print: the cached name drops out of the line, Sage stays.
    db.update(biometricPrints).set({ deletedAt: new Date().toISOString() }).where(eq(biometricPrints.personId, marlow.id)).run();
    const revoked = sceneContextLine(deviceId, 1_002_000)!;
    expect(revoked).toContain("Recognized from enrolled faces: Sage.");
    expect(revoked).not.toContain("Marlow");

    // Turning Sage off does the same for the last name: the line says none instead of listing an empty set.
    setWatch(rowFor(ownerRow.id), ownerRow.id, "off");
    const quiet = sceneContextLine(deviceId, 1_003_000)!;
    expect(quiet).toContain("Recognized from enrolled faces: none.");

    // Turning the robot camera's watch level off also removes cached identities immediately.
    setCameraLevel(ownerRow, deviceId, "off");
    const cameraOff = sceneContextLine(deviceId, 1_004_000)!;
    expect(cameraOff).not.toContain("Sage");
    expect(cameraOff).not.toContain("Recognized from enrolled faces");
  });
});

describe("PLACE-06: a pictured face is never present", () => {
  test("a picture that cannot be checked for framed pictures and screens is never matched", async () => {
    const { ownerRow, deviceId } = await household();
    setWatch(ownerRow, ownerRow.id, "identify");
    enroll(ownerRow.id, SAGE_PRINT);
    const seam = seamWith([Float32Array.from(SAGE_PRINT)]);
    __setFaceModelForTests(seam);
    __setPicturedForTests(async () => null);
    const outcome = await acceptFrame({ deviceId, bytes: JPEG, people: 1, brightness: "unknown", purpose: "ask", now: 1_000_000 });
    expect(outcome.ok).toBe(true);
    expect(seam.calls.detect).toBe(0);
    expect(namedNames(sceneFor(deviceId, 1_000_000) ?? {})).toEqual([]);
  });
});

describe("face match margin", () => {
  test("two near-equal faces give no name, and the face is not remembered as a stranger (plan P47)", async () => {
    const { owner, ownerRow, deviceId } = await household();
    const marlow = await addPerson(owner, "Marlow");
    const first = Array.from({ length: 128 }, (_, i) => (i === 0 ? 1 : 0));
    const second = Array.from({ length: 128 }, (_, i) => (i === 1 ? 1 : 0));
    enroll(ownerRow.id, first);
    enroll(marlow.id, second);
    // Cosine 0.707 to Sage and 0.69 to Marlow: both pass the threshold, neither leads by the margin.
    __setFaceModelForTests(seamWith([unit(Float32Array.from({ length: 128 }, (_, i) => (i === 0 ? 1 : i === 1 ? 0.97 : 0)))]));

    const outcome = await acceptFrame({ deviceId, bytes: JPEG, people: 1, brightness: "unknown", purpose: "ask", now: 1_000_000 });
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(namedNames(outcome.scene)).toEqual([]);
    expect(outcome.scene.faces?.unknown).toBe(1);
    expect(outcome.scene.faces?.seenBefore ?? 0).toBe(0);
    expect(db.select().from(biometricPrints).where(eq(biometricPrints.subjectKind, "met_at_home")).all()).toEqual([]);
  });
});
