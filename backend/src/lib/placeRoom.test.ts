// PLACE-04: the robot says the room name after a survey, its next turn is told where it stands, and a person's answer goes through the
// scene tool (docs/design/place-memory-2026-12-15.md section 3.2; RULES.md Place memory P2 and P5).
import { afterEach, beforeEach, expect, test } from "bun:test";
import { db } from "@/db";
import { people } from "@/db/schema";
import { eq } from "drizzle-orm";
import type { PersonRow } from "@/types";
import { createDevice } from "@/lib/devices";
import { setValue } from "@/lib/settings";
import { acceptSurveyFrame, finishSurvey, __resetSurveysForTests, __setSurveyDepsForTests } from "@/lib/placeSurvey";
import { listPlaces, renamePlace } from "@/lib/placeMemory";
import { cleanRoomName, confirmPendingRoom, currentPlace, denyPendingRoom, forgetAllPlaceMemory, forgetPlaceMemory, namePendingRoom, noteFinishedSurvey, pendingQuestion, roomCueLine, sayForFinish, __resetRoomsForTests, __setRoomSpeechForTests } from "@/lib/placeRoom";
import { runSceneTool } from "@/lib/sceneTool";
import { resetDb } from "../../tests/reset-db";

const START = Date.parse("2026-12-15T10:00:00.000Z");
const at = (ms: number) => new Date(START + ms).toISOString();

/** One view of a room: a fingerprint vector that stays close to itself and away from the other room's. */
const viewOf = (seed: number, yaw: number): { yaw_deg: number; pitch_deg: number; light: "bright"; model_id: string; model_sha256: string; vector: number[] } => ({
  yaw_deg: yaw, pitch_deg: 0, light: "bright", model_id: "image-tool-dinov2-base", model_sha256: "a".repeat(64),
  vector: Array.from({ length: 8 }, (_, index) => (index === seed ? 1 : 0.05)),
});
const chairThing = { label: "chair", class: "object" as const, bearing_deg: -10 };
const lampThing = { label: "lamp", class: "object" as const, bearing_deg: 40 };

function addPerson(id: string, displayName: string, role: string): PersonRow {
  db.insert(people).values({ id, displayName, role, avatarSeed: displayName.toLowerCase(), source: "local", createdAt: at(0), updatedAt: at(0), hlc: "1:0:test" }).run();
  return db.select().from(people).where(eq(people.id, id)).get()!;
}

const surveyDeps = {
  async look() { return { objects: [{ label: "chair", score: 0.9, box: [0, 0, 0.4, 0.6] }, { label: "lamp", score: 0.8, box: [0.6, 0, 1, 0.5] }] }; },
  async fingerprint(_jpeg: Uint8Array, _options: { masks: number[][] }) {
    return { vector: [1, 0.05, 0.05, 0.05, 0.05, 0.05, 0.05, 0.05], model_id: "image-tool-dinov2-base", model_sha256: "a".repeat(64) };
  },
};

let sage: PersonRow;
let robotId: string;

beforeEach(() => {
  resetDb();
  __resetSurveysForTests();
  __resetRoomsForTests();
  __setSurveyDepsForTests(surveyDeps);
  __setRoomSpeechForTests(null);
  sage = addPerson("person-sage-room", "Sage", "owner");
  robotId = createDevice("robot", "Rivet", sage.id).id;
});
afterEach(() => {
  __resetRoomsForTests();
  __resetSurveysForTests();
  resetDb();
});

async function survey(deviceId: string, surveyId: string, now: number) {
  await acceptSurveyFrame({ deviceId, surveyId, jpeg: new Uint8Array([0xff, 0xd8, 0x01, 0x02]), yawDeg: 0, pitchDeg: 0, light: "bright" });
  return finishSurvey({ deviceId, surveyId, now: at(now) });
}

test("a finished survey leaves the robot in that place, in this process only", async () => {
  const outcome = await survey(robotId, "s1", 0);
  expect(outcome.ok && outcome.verdict).toBe("new");
  expect(currentPlace(robotId)).toMatchObject({ placeId: outcome.ok ? outcome.place_id : null });
  // A second robot keeps its own place.
  const other = createDevice("robot", "Nova", sage.id).id;
  expect(currentPlace(other)).toBeNull();
});

test("the robot says the room name for each verdict, with audio in the robot's voice", async () => {
  const first = await survey(robotId, "s1", 0);
  const noted = noteFinishedSurvey({ deviceId: robotId, verdict: "new", placeId: first.ok ? first.place_id : null, placeName: first.ok ? first.place_name : null, seenAgain: 0, added: 2, dropped: 0, survey: { views: [viewOf(1, 0)], things: [chairThing, lampThing] } });
  const said = await sayForFinish({ deviceId: robotId, verdict: "new", placeName: "The room with the chair and the lamp", repeated: noted.repeated });
  expect(said?.text).toBe("I'm calling this room the room with the chair and the lamp. You can rename it.");
  expect(said?.ask).toBe(false);
  expect(typeof said?.audio_wav_b64).toBe("string");
  expect(Buffer.from(said!.audio_wav_b64!, "base64").length).toBeGreaterThan(0);
});

test("an unsure survey asks once, and a known place is not repeated", async () => {
  const first = await survey(robotId, "s1", 0);
  const placeId = first.ok ? first.place_id! : "";
  const asked = await sayForFinish({ deviceId: robotId, verdict: "unsure", placeName: "The study", repeated: false });
  expect(asked).toMatchObject({ text: "Is this the study?", ask: true });
  const again = await sayForFinish({ deviceId: robotId, verdict: "known", placeName: "The study", repeated: true });
  expect(again).toBeNull();
  expect(placeId.length).toBeGreaterThan(0);
});

test("a Spanish-speaking owner hears Spanish; a TTS failure gives no audio and never an error", async () => {
  setValue(sage, `person:${sage.id}`, "person.locale", "es");
  const said = await sayForFinish({ deviceId: robotId, verdict: "known", placeName: "The living room", repeated: false });
  expect(said?.text).toBe("Estoy en the living room.");
  __setRoomSpeechForTests(async () => ({ ok: false as const, status: 503, code: "unavailable" as const, error: "Home can't speak right now." }));
  const quietAudio = await sayForFinish({ deviceId: robotId, verdict: "known", placeName: "The living room", repeated: false });
  expect(quietAudio?.text).toBeTruthy();
  expect(quietAudio?.audio_wav_b64).toBeNull();
});

test("during the owner's quiet hours there is nothing to say", async () => {
  // Quiet hours are 21:00 to 07:00 by default; this test runs at 10:00 UTC, so widen them over the whole day.
  setValue(sage, `household`, "household.quiet_hours.from", "00:00");
  setValue(sage, `household`, "household.quiet_hours.to", "23:59");
  expect(await sayForFinish({ deviceId: robotId, verdict: "known", placeName: "The study", repeated: false })).toBeNull();
});

test("the robot's turn is told the room, and what it asked while a question waits", async () => {
  const first = await survey(robotId, "s1", 0);
  expect(roomCueLine(robotId)).toBe("Room: you are in the room with the chair and the lamp.");
  expect(roomCueLine(robotId)).toContain("Room: you are in ");
  noteFinishedSurvey({ deviceId: robotId, verdict: "unsure", placeId: first.ok ? first.place_id : null, placeName: "The study", seenAgain: 0, added: 0, dropped: 0, survey: { views: [viewOf(2, 0)], things: [chairThing] } });
  const cue = roomCueLine(robotId);
  expect(cue).toContain("you asked whether this is the study");
  expect(cue).toContain("room_confirm");
  expect(pendingQuestion(robotId)?.placeId).toBe(first.ok ? first.place_id : null);
});

test("confirming records the sighting and clears the question, so it asks only once", async () => {
  const first = await survey(robotId, "s1", 0);
  const placeId = first.ok ? first.place_id! : "";
  noteFinishedSurvey({ deviceId: robotId, verdict: "unsure", placeId, placeName: "The study", seenAgain: 0, added: 0, dropped: 0, survey: { views: [viewOf(1, 0)], things: [chairThing, lampThing] } });
  const confirmed = confirmPendingRoom({ deviceId: robotId, actor: sage });
  expect(confirmed.text).toContain("the study");
  expect(pendingQuestion(robotId)).toBeNull();
  expect(currentPlace(robotId)).toMatchObject({ placeId });
  expect(confirmPendingRoom({ deviceId: robotId, actor: sage }).text).toContain("no room question");
});

test("naming a room uses an existing place with that name, or makes one and renames it", async () => {
  const first = await survey(robotId, "s1", 0);
  const placeId = first.ok ? first.place_id! : "";
  renamePlace(placeId, "Craft corner");
  noteFinishedSurvey({ deviceId: robotId, verdict: "unsure", placeId, placeName: "Craft corner", seenAgain: 0, added: 0, dropped: 0, survey: { views: [viewOf(1, 0)], things: [chairThing] } });
  const named = namePendingRoom({ deviceId: robotId, actor: sage, name: "  CRAFT corner\t}" });
  expect(named.text).toContain("Craft corner");
  // The name matched case-insensitively, so no second place was made.
  expect(listPlaces().filter((place) => place.name.toLowerCase() === "craft corner")).toHaveLength(1);

  const other = createDevice("robot", "Nova", sage.id).id;
  await survey(other, "s2", 0);
  const fresh = namePendingRoom({ deviceId: other, actor: sage, name: "Music nook" });
  expect(fresh.text).toContain("Music nook");
  expect(listPlaces().find((place) => place.name === "Music nook")).toBeDefined();
});

test("denying names the room from the things it saw, and the name is cleaned", async () => {
  const first = await survey(robotId, "s1", 0);
  noteFinishedSurvey({ deviceId: robotId, verdict: "unsure", placeId: first.ok ? first.place_id : null, placeName: null, seenAgain: 0, added: 0, dropped: 0, survey: { views: [viewOf(3, 0)], things: [chairThing, lampThing] } });
  const denied = denyPendingRoom({ deviceId: robotId, actor: sage });
  expect(denied.text).toContain("the room with the chair and the lamp");
  expect(cleanRoomName("A\u0001B[c]{d}|e")).toBe("A B c d e");
  expect(cleanRoomName("   ")).toBeNull();
  expect(cleanRoomName("x".repeat(80))).toHaveLength(60);
});

test("with no pending question, naming renames the current place for an owner or admin only", async () => {
  const first = await survey(robotId, "s1", 0);
  const placeId = first.ok ? first.place_id! : "";
  const guest = addPerson("person-guest-room", "Juniper", "guest");
  const renamed = namePendingRoom({ deviceId: robotId, actor: sage, name: "Reading nook" });
  expect(renamed.text).toContain("Reading nook");
  expect(listPlaces().find((place) => place.id === placeId)?.name).toBe("Reading nook");
  const refused = namePendingRoom({ deviceId: robotId, actor: guest, name: "Guest den" });
  expect(refused.text).toContain("household member");
  expect(refused.text).toContain("Places page");
});

test("the scene tool carries the room answers, and a robot with no device refuses plainly", async () => {
  const first = await survey(robotId, "s1", 0);
  noteFinishedSurvey({ deviceId: robotId, verdict: "unsure", placeId: first.ok ? first.place_id : null, placeName: "The study", seenAgain: 0, added: 0, dropped: 0, survey: { views: [viewOf(1, 0)], things: [chairThing] } });
  const outcome = runSceneTool({ actor: sage, args: { action: "room_confirm" }, callId: "r1", conversationId: "r1", speakerId: sage.id, roster: [sage], surface: "robot", actorBand: "adult", deviceId: robotId, speakerEvidence: { person: sage.id, basis: "voice", level: "confirmed" }, observe: () => undefined });
  expect(outcome.result.reply.text).toContain("the study");
  expect(pendingQuestion(robotId)).toBeNull();
  const noDevice = runSceneTool({ actor: sage, args: { action: "room_name", name: "Nowhere" }, callId: "r2", conversationId: "r2", roster: [sage], surface: "chat", actorBand: "adult", observe: () => undefined });
  expect(noDevice.result.reply.text).toContain("device");
});

test("forgetting a place clears the robot's current place and pending question that point at it", async () => {
  const first = await survey(robotId, "s1", 0);
  const placeId = first.ok ? first.place_id! : "";
  noteFinishedSurvey({ deviceId: robotId, verdict: "unsure", placeId, placeName: "The study", seenAgain: 0, added: 0, dropped: 0, survey: { views: [viewOf(1, 0)], things: [chairThing] } });
  forgetPlaceMemory(placeId);
  expect(currentPlace(robotId)).toBeNull();
  expect(pendingQuestion(robotId)).toBeNull();
  const other = createDevice("robot", "Nova", sage.id).id;
  noteFinishedSurvey({ deviceId: other, verdict: "known", placeId, placeName: "The study", seenAgain: 1, added: 0, dropped: 0, survey: { views: [viewOf(1, 0)], things: [chairThing] } });
  forgetAllPlaceMemory();
  expect(currentPlace(other)).toBeNull();
});