// PLACE-06a tests: the survey tells screens, framed pictures, mirrors and windows apart.
import { afterEach, beforeEach, expect, test } from "bun:test";
import sharp from "sharp";
import { db } from "@/db";
import { placeLandmarks, people } from "@/db/schema";
import { eq } from "drizzle-orm";
import { createDevice } from "@/lib/devices";
import { resetDb } from "../../tests/reset-db";
import { acceptSurveyFrame, finishSurvey, __resetSurveysForTests, __setSurveyDepsForTests, type SeenBox } from "@/lib/placeSurvey";
import { parseReadAnswer, __setPlaceLookupDepsForTests } from "@/lib/placeLookup";
import { listPlaces } from "@/lib/placeMemory";
import { __resetTurnActivityForTests } from "@/lib/turnActivity";

const START = Date.parse("2026-12-15T10:00:00.000Z");
const SHA = "320d1012a6fc65b101fc85ca30ee7a47b2e4f6a2e8bd78fb9d7036def0e30cb0";

let personId = "";

beforeEach(async () => {
  await resetDb();
  __resetSurveysForTests();
  __resetTurnActivityForTests();
  __setPlaceLookupDepsForTests(null);
  db.insert(people).values({ id: "person-sage-classes", displayName: "Sage", role: "owner", avatarSeed: "sage", source: "local", createdAt: new Date(START).toISOString(), updatedAt: new Date(START).toISOString(), hlc: "1:0:test" }).run();
  const device = createDevice("robot", "StackChan", "person-sage-classes");
  personId = (device as unknown as { personId?: string }).personId ?? "";
});

afterEach(() => {
  __resetSurveysForTests();
  __resetTurnActivityForTests();
  __setPlaceLookupDepsForTests(null);
  resetDb();
});

/** A grey JPEG, small enough to mask quickly. */
async function frame(): Promise<Uint8Array> {
  return new Uint8Array(await sharp({ create: { width: 64, height: 32, channels: 3, background: "#808080" } }).jpeg().toBuffer());
}

test("a framed picture read adds its box to the masks and keeps its class without a brand", async () => {
  const jpeg = await frame();
  const seenMasks: number[][][] = [];
  __setSurveyDepsForTests({
    async look(): Promise<{ objects: SeenBox[] }> {
      return { objects: [
        { label: "person", score: 0.9, box: [0.0, 0.0, 0.3, 1.0] },
        { label: "couch", score: 0.8, box: [0.35, 0.6, 0.7, 0.9] },
      ] };
    },
    async fingerprint(_bytes: Uint8Array, options: { masks: number[][] }): Promise<{ vector: number[]; model_id: string; model_sha256: string }> {
      seenMasks.push(options.masks);
      return { vector: Array.from({ length: 8 }, (_, i) => i / 8), model_id: "image-tool-dinov2-base", model_sha256: SHA };
    },
  });
  __setPlaceLookupDepsForTests({
    complete: async () => ({ ok: true as const, value: { text: JSON.stringify({ things: [
      { label: "portrait", brand: null, model: null, class: "framed_picture", box: [0.55, 0.1, 0.85, 0.5] },
    ] }), model: "stub", prompt_n: 0, cache_n: 0 } }),
    search: async () => ({ text: "", rows: [] }),
  });
  const outcome = await acceptSurveyFrame({ deviceId: "dev-1", surveyId: "sv-1", jpeg, yawDeg: 0, pitchDeg: 0, light: "bright" });
  expect(outcome.ok).toBe(true);
  // The person box and the framed picture's own box both reached the fingerprint.
  expect(seenMasks[0]).toContainEqual([0.0, 0.0, 0.3, 1.0]);
  expect(seenMasks[0]).toContainEqual([0.55, 0.1, 0.85, 0.5]);
  const finished = await finishSurvey({ deviceId: "dev-1", surveyId: "sv-1", now: new Date(START).toISOString() });
  expect(finished.ok).toBe(true);
  const portrait = listPlaces()[0]!.things.find((one) => one.label === "portrait");
  expect(portrait).toBeDefined();
  expect(portrait!.class).toBe("framed_picture");
  expect(portrait!.brand).toBeNull();
});

test("a mirror or a window read is kept out of the landmarks", async () => {
  __setSurveyDepsForTests({
    async look(): Promise<{ objects: SeenBox[] }> {
      return { objects: [{ label: "couch", score: 0.8, box: [0.35, 0.6, 0.7, 0.9] }] };
    },
    async fingerprint(): Promise<{ vector: number[]; model_id: string; model_sha256: string }> {
      return { vector: Array.from({ length: 8 }, (_, i) => i / 8), model_id: "image-tool-dinov2-base", model_sha256: SHA };
    },
  });
  __setPlaceLookupDepsForTests({
    complete: async () => ({ ok: true as const, value: { text: JSON.stringify({ things: [
      { label: "mirror", brand: null, model: null, class: "mirror", box: [0.1, 0.1, 0.4, 0.8] },
      { label: "window", brand: null, model: null, class: "window", box: [0.5, 0.1, 0.9, 0.6] },
    ] }), model: "stub", prompt_n: 0, cache_n: 0 } }),
    search: async () => ({ text: "", rows: [] }),
  });
  const outcome = await acceptSurveyFrame({ deviceId: "dev-2", surveyId: "sv-2", jpeg: await frame(), yawDeg: 0, pitchDeg: 0, light: "bright" });
  expect(outcome.ok).toBe(true);
  const finished = await finishSurvey({ deviceId: "dev-2", surveyId: "sv-2", now: new Date(START).toISOString() });
  expect(finished.ok).toBe(true);
  const placeId = finished.ok ? finished.place_id : null;
  expect(placeId).not.toBeNull();
  const labels = db.select().from(placeLandmarks).where(eq(placeLandmarks.placeId, placeId!)).all().map((row) => row.class);
  expect(labels).toEqual(["object"]);
});

test("parseReadAnswer drops brand and model for a screen and rejects a bad box", () => {
  const names = new Set(["sage"]);
  const read = parseReadAnswer(JSON.stringify({ things: [
    { label: "tv", brand: "Nova Vision", model: "X90", class: "screen", box: [0.1, 0.1, 0.9, 0.6] },
    { label: "window", brand: null, model: null, class: "window", box: [0.5, 0.2] },
    { label: "mirror", brand: null, model: null, class: "mirror", box: [-0.2, 0.0, 1.4, 0.5] },
    { label: "safe", brand: "Vault R8", model: null, class: "clock", box: [0.2, 0.2, 0.4, 0.4] },
  ] }), names);
  expect(read.length).toBe(4);
  expect(read[0]!.class).toBe("screen");
  expect(read[0]!.brand).toBeNull();
  expect(read[0]!.model).toBeNull();
  expect(read[0]!.box).toEqual([0.1, 0.1, 0.9, 0.6]);
  // Two numbers is not a box, and neither is a corner outside 0 to 1.
  expect(read[1]!.box).toBeUndefined();
  expect(read[2]!.box).toBeUndefined();
  // An unknown class falls back to object, which keeps its brand.
  expect(read[3]!.class).toBe("object");
  expect(read[3]!.brand).toBe("Vault R8");
});