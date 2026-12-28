// PLACE-05 tests: brands read from masked views and looked up by words only.
import { afterEach, beforeEach, expect, test } from "bun:test";
import sharp from "sharp";
import { db } from "@/db";
import { placeLandmarks, people } from "@/db/schema";
import { eq } from "drizzle-orm";
import { createDevice } from "@/lib/devices";
import { setHouseholdSettingValue, setValue } from "@/lib/settings";
import { resetDb } from "../../tests/reset-db";
import { acceptSurveyFrame, finishSurvey, __resetSurveysForTests, __setSurveyDepsForTests, type SeenBox } from "@/lib/placeSurvey";
import { buildQuery, guessFromRows, maskBoxes, mergeReadIntoThings, parseReadAnswer, queueLookups, sanitizeField, webSearchAllowed, __setPlaceLookupDepsForTests } from "@/lib/placeLookup";
import { createPlace, listPlaces, recordSighting, rememberedBearing, type SurveyThing } from "@/lib/placeMemory";
import { acquireTurnLease, __resetTurnActivityForTests } from "@/lib/turnActivity";

const START = Date.parse("2026-12-15T10:00:00.000Z");

test("find sightings reuse encrypted place landmarks and advance their clock stamp", () => {
  const now = new Date(START).toISOString();
  const placeId = createPlace({ name: "Study", views: [], things: [{ label: "TV", class: "object", bearing_deg: 42 }], now });
  expect(rememberedBearing(placeId, "tv")).toBe(42);
  const later = new Date(START + 60_000).toISOString();
  const counts = recordSighting(placeId, { views: [], things: [{ label: "tv", class: "object", bearing_deg: -30 }] }, later, { offsetDeg: 0, looked: [-30], onlyLabels: ["tv"] });
  expect(rememberedBearing(placeId, "TV")).toBe(-30);
  expect(listPlaces().find((place) => place.id === placeId)?.things[0]).toMatchObject({ label: "tv", times_seen: 2, last_seen_at: later });
});

let personId = "";

beforeEach(async () => {
  await resetDb();
  __resetSurveysForTests();
  __resetTurnActivityForTests();
  __setPlaceLookupDepsForTests(null);
  db.insert(people).values({ id: "person-sage-lookup", displayName: "Sage", role: "owner", avatarSeed: "sage", source: "local", createdAt: new Date(START).toISOString(), updatedAt: new Date(START).toISOString(), hlc: "1:0:test" }).run();
  const device = createDevice("robot", "StackChan", "person-sage-lookup");
  personId = device.personId;
});

afterEach(() => {
  __resetSurveysForTests();
  __resetTurnActivityForTests();
  __setPlaceLookupDepsForTests(null);
  resetDb();
});

/** A grey JPEG with a lighter band on the left half, so masking can be proven byte-wise. */
async function frame(): Promise<Uint8Array> {
  return new Uint8Array(await sharp({ create: { width: 64, height: 32, channels: 3, background: "#808080" } }).jpeg().toBuffer());
}

test("maskBoxes blacks out every given box before the vision role sees it", async () => {
  const jpeg = await frame();
  const boxes = [[0.0, 0.0, 0.5, 1.0], [0.6, 0.1, 0.9, 0.9]];
  const masked = await maskBoxes(jpeg, boxes, 64, 32);
  const { data, info } = await sharp(masked).raw().toBuffer({ resolveWithObject: true });
  // The left half was painted black: its pixels are near zero.
  let leftSum = 0;
  for (let y = 0; y < info.height; y++) for (let x = 0; x < 32; x++) leftSum += data[(y * info.width + x) * info.channels]!;
  expect(leftSum).toBeLessThan(32 * 32 * 30);
  // The right band sits inside the second box too, so it is black as well.
  let rightSum = 0;
  for (let y = 4; y < 28; y++) for (let x = 40; x < 56; x++) rightSum += data[(y * info.width + x) * info.channels]!;
  expect(rightSum).toBeLessThan(24 * 16 * 30);
});

test("parseReadAnswer keeps label brand model and drops contact-like or personal values", () => {
  const names = new Set(["sage"]);
  const read = parseReadAnswer(JSON.stringify({ things: [
    { label: "printer", brand: "Bambu Lab", model: "P1S", box: [0.1, 0.1, 0.4, 0.5] },
    { label: "note", brand: "mail@example.com", model: "+1 555 010 9999", box: [0.2, 0.2, 0.5, 0.6] },
    { label: "safe", brand: "Sage", model: null, box: [0.3, 0.3, 0.6, 0.7] },
  ] }), names);
  expect(read.length).toBe(3);
  expect(read[0]).toMatchObject({ label: "printer", brand: "Bambu Lab", model: "P1S" });
  expect(read[1]!.brand).toBeNull();
  expect(read[1]!.model).toBeNull();
  expect(read[2]!.brand).toBeNull();
});

test("sanitizeField trims to letters digits spaces hyphens and caps at 40 characters", () => {
  expect(sanitizeField("Bambu Lab!")).toBe("Bambu Lab");
  expect(sanitizeField("a".repeat(60))).toBe("a".repeat(40));
  expect(sanitizeField(42)).toBeNull();
  expect(sanitizeField("   ")).toBeNull();
});

test("mergeReadIntoThings merges by overlapping box then by label, and adds unseen labels", () => {
  const things: SurveyThing[] = [{ label: "printer", class: "object", bearing_deg: 0, box: [0.1, 0.1, 0.4, 0.5] }];
  const boxes = new Map([["printer||", [0.1, 0.1, 0.4, 0.5]]]);
  const merged = mergeReadIntoThings(things, [
    { label: "printer", brand: "Bambu Lab", model: "P1S" },
    { label: "3d printer", brand: null, model: null },
  ], boxes);
  expect(merged.length).toBe(2);
  expect(merged[0]!.brand).toBe("Bambu Lab");
  expect(merged[0]!.model).toBe("P1S");
  expect(merged[1]!.label).toBe("3d printer");
});

test("buildQuery uses only sanitized brand model and label words", () => {
  expect(buildQuery({ label: "3d printer", brand: "Bambu Lab", model: "P1S" })).toBe("bambu lab p1s 3d printer");
  expect(buildQuery({ label: "safe", brand: "Vault R8!", model: null })).toBe("vault r8 safe");
});

test("guessFromRows words the answer as a guess with confidence basis audience and sources", () => {
  const guess = guessFromRows("bambu lab p1s", [
    { title: "Bambu Lab P1S", url: "https://example.com/p1s" },
    { title: "Review", url: "https://example.com/review" },
  ], { label: "printer", brand: "Bambu Lab", model: "P1S" });
  expect(guess).not.toBeNull();
  expect(guess!.statement.startsWith("Likely ")).toBe(true);
  expect(guess!.confidence).toBeGreaterThan(0);
  expect(guess!.audience).toBe("household");
  expect(guess!.source_urls).toEqual(["https://example.com/p1s", "https://example.com/review"]);
  expect(guessFromRows("x", [], { label: "printer" })).toBeNull();
});

test("webSearchAllowed follows the household's SearXNG setting and web mode", () => {
  const admin = { id: "admin-1", role: "admin" } as never;
  expect(webSearchAllowed()).toBe(false);
  setValue(admin, "household", "search.searxng_url", "http://127.0.0.1:8080");
  expect(webSearchAllowed()).toBe(true);
  setValue(admin, "household", "search.source_mode.web", "offline");
  expect(webSearchAllowed()).toBe(false);
});

test("a survey frame masks person and screen boxes before the vision role reads brands", async () => {
  const jpeg = await frame();
  let seenByVision = "";
  __setSurveyDepsForTests({
    async look(): Promise<{ objects: SeenBox[] }> {
      return { objects: [
        { label: "person", score: 0.9, box: [0.0, 0.0, 0.3, 1.0] },
        { label: "tv", score: 0.8, box: [0.4, 0.1, 0.9, 0.6] },
        { label: "printer", score: 0.7, box: [0.1, 0.6, 0.35, 0.9] },
      ] };
    },
    async fingerprint(bytes: Uint8Array): Promise<{ vector: number[]; model_id: string; model_sha256: string }> {
      expect(bytes.length).toBe(jpeg.length);
      return { vector: Array.from({ length: 8 }, (_, i) => i / 8), model_id: "image-tool-dinov2-base", model_sha256: "320d1012a6fc65b101fc85ca30ee7a47b2e4f6a2e8bd78fb9d7036def0e30cb0" };
    },
  });
  __setPlaceLookupDepsForTests({
    complete: async (_role, messages) => {
      seenByVision = (messages[1] as { images: Array<{ url: string }> }).images[0]!.url.split(",")[1]!;
      return { ok: true as const, value: { text: JSON.stringify({ things: [{ label: "printer", brand: "Bambu Lab", model: "P1S" }] }), model: "stub", prompt_n: 0, cache_n: 0 } };
    },
    search: async () => ({ text: "", rows: [] }),
  });
  const outcome = await acceptSurveyFrame({ deviceId: "dev-1", surveyId: "sv-1", jpeg, yawDeg: 0, pitchDeg: 0, light: "bright" });
  expect(outcome.ok).toBe(true);
  // The survey still works and carries the read brand on its thing.
  const finished = await finishSurvey({ deviceId: "dev-1", surveyId: "sv-1", now: new Date(START).toISOString() });
  expect(finished.ok).toBe(true);
  // The person box (the left 30 percent) reached the model black.
  const { data, info } = await sharp(Buffer.from(seenByVision, "base64")).raw().toBuffer({ resolveWithObject: true });
  expect(data[(16 * info.width + 5) * info.channels]!).toBeLessThan(30);
});

test("finishSurvey queues lookups that use only sanitized words and store a guess", async () => {
  const admin = { id: "admin-1", role: "admin" } as never;
  void admin;
  setHouseholdSettingValue("search.searxng_url", "http://127.0.0.1:8080");
  setHouseholdSettingValue("search.source_mode.web", "mix");
  expect(webSearchAllowed()).toBe(true);
  const queries: string[] = [];
  __setSurveyDepsForTests({
    async look(): Promise<{ objects: SeenBox[] }> {
      return { objects: [
        { label: "printer", score: 0.9, box: [0.1, 0.6, 0.35, 0.9] },
        { label: "safe", score: 0.8, box: [0.5, 0.5, 0.8, 0.9] },
        { label: "microphone", score: 0.7, box: [0.2, 0.2, 0.4, 0.4] },
      ] };
    },
    async fingerprint(): Promise<{ vector: number[]; model_id: string; model_sha256: string }> {
      return { vector: Array.from({ length: 8 }, (_, i) => i / 8), model_id: "image-tool-dinov2-base", model_sha256: "320d1012a6fc65b101fc85ca30ee7a47b2e4f6a2e8bd78fb9d7036def0e30cb0" };
    },
  });
  __setPlaceLookupDepsForTests({
    complete: async (_role, _messages, _opts) => ({ ok: true as const, value: { text: JSON.stringify({ things: [
      { label: "printer", brand: "Bambu Lab", model: "P1S", box: [0.1, 0.6, 0.35, 0.9] },
      { label: "safe", brand: "Vault R8", model: null, box: [0.5, 0.5, 0.8, 0.9] },
    ] }), model: "stub", prompt_n: 0, cache_n: 0 } }),
    search: async (actor: { id: string }, args: unknown) => {
      expect(actor.id).toBe("person-sage-lookup");
      queries.push((args as { query: string }).query);
      return { text: "1. Bambu Lab (https://example.com/bambu)", rows: [{ title: "Bambu Lab", url: "https://example.com/bambu" }] };
    },
  });
  let finished: Awaited<ReturnType<typeof finishSurvey>> | undefined;
  for (const surveyId of ["sv-2a", "sv-2b"]) {
    for (const yawDeg of [0, 45, 90]) {
      const outcome = await acceptSurveyFrame({ deviceId: (await import("@/lib/devices")).listDevicesForPerson("person-sage-lookup")[0]!.id, surveyId, jpeg: await frame(), yawDeg, pitchDeg: 0, light: "bright" });
      expect(outcome.ok).toBe(true);
    }
    finished = await finishSurvey({ deviceId: (await import("@/lib/devices")).listDevicesForPerson("person-sage-lookup")[0]!.id, surveyId, now: new Date(START).toISOString() });
    expect(finished.ok).toBe(true);
  }
  if (!finished?.ok) throw new Error("The second survey did not finish.");
  const { __drainBackgroundWorkForTests } = await import("@/lib/backgroundWork");
  await __drainBackgroundWorkForTests();
  // At most three lookups per survey, one ever per thing.
  expect(queries.length).toBeLessThanOrEqual(3);
  expect(queries.length).toBeGreaterThan(0);
  for (const query of queries) {
    expect(query).not.toContain("http");
    expect(query.length).toBeLessThanOrEqual(120);
  }
  expect(queries.some((query) => query.includes("bambu lab"))).toBe(true);
  // The guess is stored on the thing, encrypted like everything else.
  const placeId = finished.ok ? finished.place_id : null;
  expect(placeId).not.toBeNull();
  const rows = db.select().from(placeLandmarks).where(eq(placeLandmarks.placeId, placeId!)).all();
  expect(rows.length).toBeGreaterThan(0);
  const withGuess = rows.some((row) => {
    try {
      const { decryptSecret } = require("@/lib/secrets") as typeof import("@/lib/secrets");
      const detail = JSON.parse(decryptSecret(row.detailEncrypted)) as { guesses?: Array<{ statement: string }> };
      return (detail.guesses ?? []).some((guess) => guess.statement.startsWith("Likely "));
    } catch {
      return false;
    }
  });
  expect(withGuess).toBe(true);
});

test("a picture that cannot be masked is never shown to the vision role", async () => {
  let calls = 0;
  __setSurveyDepsForTests({
    async look(): Promise<{ objects: SeenBox[] }> { return { objects: [{ label: "person", score: 0.9, box: [0, 0, 0.3, 1] }] }; },
    async fingerprint(): Promise<{ vector: number[]; model_id: string; model_sha256: string }> { return { vector: [1, 0], model_id: "image-tool-dinov2-base", model_sha256: "a".repeat(64) }; },
  });
  __setPlaceLookupDepsForTests({
    complete: async () => { calls++; return { ok: true as const, value: { text: "{}", model: "stub", prompt_n: 0, cache_n: 0 } }; },
    search: async () => ({ text: "", rows: [] }),
  });
  const outcome = await acceptSurveyFrame({ deviceId: "dev-4", surveyId: "sv-4", jpeg: new Uint8Array([0xff, 0xd8, 1, 2]), yawDeg: 0, pitchDeg: 0, light: "bright" });
  expect(outcome.ok).toBe(true);
  expect(calls).toBe(0);
});

test("the brand read is skipped while a chat turn is active", async () => {
  let calls = 0;
  __setSurveyDepsForTests({
    async look(): Promise<{ objects: SeenBox[] }> {
      return { objects: [{ label: "printer", score: 0.9, box: [0.1, 0.6, 0.35, 0.9] }] };
    },
    async fingerprint(): Promise<{ vector: number[]; model_id: string; model_sha256: string }> {
      return { vector: Array.from({ length: 8 }, (_, i) => i / 8), model_id: "image-tool-dinov2-base", model_sha256: "320d1012a6fc65b101fc85ca30ee7a47b2e4f6a2e8bd78fb9d7036def0e30cb0" };
    },
  });
  __setPlaceLookupDepsForTests({
    complete: async () => {
      calls++;
      return { ok: true as const, value: { text: JSON.stringify({ things: [{ label: "printer", brand: "Bambu Lab", model: "P1S" }] }), model: "stub", prompt_n: 0, cache_n: 0 } };
    },
    search: async () => ({ text: "", rows: [] }),
  });
  const lease = acquireTurnLease();
  const outcome = await acceptSurveyFrame({ deviceId: "dev-3", surveyId: "sv-3", jpeg: await frame(), yawDeg: 0, pitchDeg: 0, light: "bright" });
  expect(outcome.ok).toBe(true);
  expect(calls).toBe(0);
  lease.release();
});
