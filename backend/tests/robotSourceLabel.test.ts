// One source label per heard line (docs/design/source-from-room-map-2026-12-31.md): person, screen, own voice or unknown, from the room map,
// live faces and the wake direction. Each test is a row of the design's cases table.
import { beforeEach, expect, test } from "bun:test";
import { createPlace, recordSighting, type SurveyView } from "@/lib/placeMemory";
import { __resetRoomsForTests, noteFinishedSurvey } from "@/lib/placeRoom";
import { setRobotBearingOffset } from "@/lib/findAim";
import { __resetSourceLabelsForTests, sourceLabelerFor } from "@/lib/robotSourceLabel";
import { summarizeEvidence, type EvidenceSummary } from "@/lib/robotSourceEvidence";
import { resetDb } from "./reset-db";

const D = "robot-label-1";
const view = (vector: number[]): SurveyView => ({ yaw_deg: 0, pitch_deg: 0, light: "bright", model_id: "image-tool-dinov2-base", model_sha256: "a".repeat(64), vector });
const NOW = 1_800_000_000_000;
const iso = (ms: number) => new Date(ms).toISOString();
/** A direction message for a head angle in degrees, left positive: pi/2 is straight ahead. */
const rad = (yawDeg: number) => ((90 - yawDeg) * Math.PI) / 180;
const FRONT = rad(0);
const TV = rad(-60); // sixty degrees to the robot's right

const face: EvidenceSummary = { samples: 3, faceAtVoice: true, looked: true, noFaceAtVoice: false, faceElsewhere: false };
const empty: EvidenceSummary = { samples: 3, faceAtVoice: false, looked: true, noFaceAtVoice: true, faceElsewhere: false };

/** The robot stands in a surveyed room whose television is sixty degrees to its right. */
function surveyedRoom(things: Array<{ label: string; bearing_deg: number }> = [{ label: "tv", bearing_deg: -60 }], seenAt = NOW): string {
  const id = createPlace({ name: "Den", views: [view([1, 0, 0])], things: [{ label: "couch", class: "object", bearing_deg: 40 }], now: iso(seenAt) });
  recordSighting(id, { views: [], things: things.map((one) => ({ ...one, class: "screen" as const })) }, iso(seenAt), { offsetDeg: 0 });
  noteFinishedSurvey({ deviceId: D, verdict: "known", placeId: id, placeName: "Den", seenAgain: 0, added: 0, dropped: 0, survey: { views: [], things: [] } });
  setRobotBearingOffset(D, 0);
  return id;
}

beforeEach(() => { resetDb(); __resetRoomsForTests(); __resetSourceLabelsForTests(); setRobotBearingOffset(D, 0); });

test("speech from the television's place in the map is a screen, and says which one", () => {
  surveyedRoom();
  const label = sourceLabelerFor(D).label({ directionRad: TV, nowMs: NOW });
  expect(label).toMatchObject({ source: "screen", thing: "tv", confidence: 0.6 });
  expect(label.evidence).toContain("map_screen");
  expect(Math.round(label.bearingDeg!)).toBe(-60);
  expect(Math.round(label.screenBearingDeg!)).toBe(-60);
});

test("the map is read in the robot's own frame: a robot that faces another way still finds the television", () => {
  surveyedRoom();
  setRobotBearingOffset(D, 30); // the room's zero is thirty degrees to the robot's right
  expect(sourceLabelerFor(D).label({ directionRad: rad(-90), nowMs: NOW }).source).toBe("screen");
  expect(sourceLabelerFor(D).label({ directionRad: TV, nowMs: NOW }).source).toBe("unknown");
});

test("a live face at the voice is a person, even in line with the television", () => {
  surveyedRoom();
  const label = sourceLabelerFor(D).label({ directionRad: TV, evidence: face, nowMs: NOW });
  expect(label).toMatchObject({ source: "person", confidence: 0.9 });
  expect(label.evidence).toEqual(expect.arrayContaining(["face_at_voice", "screen_in_line"]));
  expect(label.thing).toBeUndefined();
});

test("after a wake word, the place it was said from is the person, and speech from elsewhere is not the waker", () => {
  const labeler = sourceLabelerFor(D);
  labeler.woke(FRONT, NOW);
  const person = labeler.label({ directionRad: FRONT + 0.05, wakeOpen: true, nowMs: NOW + 1000 });
  expect(person).toMatchObject({ source: "person", confidence: 0.6 });
  expect(person.evidence).toContain("wake_direction");
  const other = labeler.label({ directionRad: FRONT + 0.6, wakeOpen: true, nowMs: NOW + 2000 });
  expect(other.source).toBe("unknown");
  expect(other.evidence).toEqual(expect.arrayContaining(["away_from_wake", "no_map"]));
});

test("the wake word said from the television's bearing is still the person who said it, unless the robot looked there and saw nobody", () => {
  surveyedRoom();
  const labeler = sourceLabelerFor(D);
  labeler.woke(TV, NOW);
  const inLine = labeler.label({ directionRad: TV, wakeOpen: true, nowMs: NOW + 1000 });
  expect(inLine).toMatchObject({ source: "person", confidence: 0.55 });
  expect(inLine.evidence).toEqual(expect.arrayContaining(["wake_direction", "screen_in_line"]));
  const looked = labeler.label({ directionRad: TV, wakeOpen: true, evidence: empty, nowMs: NOW + 2000 });
  expect(looked).toMatchObject({ source: "screen", thing: "tv", confidence: 0.8 });
});

test("room not surveyed: a place found empty twice is a screen with no name, and one empty look alone is not", () => {
  const labeler = sourceLabelerFor(D);
  const first = labeler.label({ directionRad: TV, evidence: empty, nowMs: NOW });
  expect(first.source).toBe("unknown");
  expect(first.evidence).toEqual(expect.arrayContaining(["looked_empty", "no_map"]));
  labeler.label({ directionRad: TV, evidence: empty, nowMs: NOW + 1000 });
  const third = labeler.label({ directionRad: TV + 0.05, nowMs: NOW + 2000 });
  expect(third.source).toBe("screen");
  expect(third.thing).toBeUndefined();
  expect(third.evidence).toContain("empty_before");
});

test("judging a kept clip changes nothing until it is applied", () => {
  const labeler = sourceLabelerFor(D);
  const one = labeler.label({ directionRad: TV, evidence: empty, nowMs: NOW, readOnly: true });
  const two = labeler.label({ directionRad: TV, evidence: empty, nowMs: NOW + 1, readOnly: true });
  expect(labeler.label({ directionRad: TV, nowMs: NOW + 2, readOnly: true }).source).toBe("unknown");
  one.apply?.(); two.apply?.();
  expect(labeler.label({ directionRad: TV, nowMs: NOW + 3, readOnly: true }).source).toBe("screen");
});

test("a voice learned as media makes an unknown line a screen, and never overrides a face", () => {
  const labeler = sourceLabelerFor(D);
  const base = labeler.label({ directionRad: TV, nowMs: NOW });
  expect(labeler.withVoice(base, "media")).toMatchObject({ source: "screen", confidence: 0.6 });
  const seen = labeler.label({ directionRad: TV, evidence: face, nowMs: NOW });
  expect(labeler.withVoice(seen, "media").source).toBe("person");
  expect(labeler.withVoice(base, "person")).toMatchObject({ source: "person" });
});

test("the robot's own playback is its own voice", () => {
  const sample = { v: 2, t_ns: 1, speech: true, voice_bearing_deg: 0, align_ms: 0, self_voice: true, faces: [] };
  const label = sourceLabelerFor(D).label({ directionRad: FRONT, evidence: summarizeEvidence([sample, sample]), nowMs: NOW });
  expect(label).toMatchObject({ source: "own_voice", confidence: 0.9 });
});

test("a robot with no microphone array gets unknown labels and nothing else changes", () => {
  surveyedRoom();
  expect(sourceLabelerFor(D).label({ nowMs: NOW })).toMatchObject({ source: "unknown", confidence: 0, evidence: ["no_direction"] });
});

test("a laptop is trusted for two hours after it was last seen; a television for as long as the robot stays", () => {
  surveyedRoom([{ label: "tv", bearing_deg: -60 }, { label: "laptop", bearing_deg: 70 }], NOW - 3 * 3600_000);
  const labeler = sourceLabelerFor(D);
  expect(labeler.label({ directionRad: rad(70), nowMs: NOW }).source).toBe("unknown");
  expect(labeler.label({ directionRad: TV, nowMs: NOW })).toMatchObject({ source: "screen", thing: "tv" });
});

test("what to look at for a screen: the screen that last spoke, else the map's television, else the other voice, else nothing", () => {
  const labeler = sourceLabelerFor(D);
  expect(labeler.screenToLookAt(NOW)).toBeNull();
  labeler.answered(FRONT, NOW);
  for (let i = 0; i < 4; i += 1) labeler.noteDirection(rad(-59), NOW + i);
  expect(labeler.screenToLookAt(NOW + 10)).toMatchObject({ why: "other_voice" });
  expect(Math.round(labeler.screenToLookAt(NOW + 10)!.yawDeg)).toBe(-59);
  surveyedRoom([{ label: "laptop", bearing_deg: 70 }, { label: "tv", bearing_deg: -60 }]);
  expect(labeler.screenToLookAt(NOW + 10)).toMatchObject({ why: "map_screen", yawDeg: -60 });
  labeler.label({ directionRad: rad(72), evidence: empty, nowMs: NOW + 20 }); // a laptop's bearing needs that second cue
  expect(labeler.screenToLookAt(NOW + 30)).toMatchObject({ why: "screen_spoke", yawDeg: 70 });
  expect(labeler.screenToLookAt(NOW + 30 + 120_000)).toMatchObject({ why: "map_screen", yawDeg: -60 });
});

// A robot on 2027-01-02 (turn tr-8d72609652): the owner sits on the television's bearing and the camera never holds his face. Home answered
// him, the head looked and saw nobody, and his next line ("turn it back on") was set aside as a screen.
test("the place Home just answered stays a person for the follow-up, even after the robot looked there and saw nobody", () => {
  surveyedRoom();
  const labeler = sourceLabelerFor(D);
  labeler.answered(TV, NOW);
  const followUp = labeler.label({ directionRad: TV, evidence: empty, nowMs: NOW + 20_000 });
  expect(followUp).toMatchObject({ source: "person", confidence: 0.55 });
  expect(followUp.evidence).toEqual(expect.arrayContaining(["answered_direction", "looked_empty", "screen_in_line"]));
  // Once the answer is older than the keep window the map decides again.
  expect(labeler.label({ directionRad: TV, evidence: empty, nowMs: NOW + 130_000 }).source).toBe("screen");
});

test("a laptop, a monitor or a phone alone does not make a line the screen: a person sits in front of one", () => {
  for (const thing of ["laptop", "computer monitor", "phone"]) {
    resetDb(); __resetRoomsForTests(); __resetSourceLabelsForTests();
    surveyedRoom([{ label: thing, bearing_deg: 0 }]);
    const label = sourceLabelerFor(D).label({ directionRad: FRONT, nowMs: NOW });
    expect([thing, label.source]).toEqual([thing, "unknown"]);
    expect(label.thing).toBeUndefined();
    expect(label.evidence).toEqual(expect.arrayContaining(["map_screen", "screen_in_line"]));
  }
});

test("a second loudspeaker cue on a laptop's bearing makes it the screen, and a voice heard before with a face keeps the person", () => {
  surveyedRoom([{ label: "laptop", bearing_deg: 0 }]);
  const labeler = sourceLabelerFor(D);
  const plain = labeler.label({ directionRad: FRONT, nowMs: NOW });
  expect(labeler.withVoice(plain, "person").source).toBe("person");
  expect(labeler.withVoice(plain, "media")).toMatchObject({ source: "screen", confidence: 0.8 });
  expect(labeler.label({ directionRad: FRONT, evidence: empty, nowMs: NOW + 1000 })).toMatchObject({ source: "screen", thing: "laptop" });
});

test("a television behind a laptop on the same bearing is still the screen", () => {
  surveyedRoom([{ label: "laptop", bearing_deg: 0 }, { label: "tv", bearing_deg: 12 }]);
  expect(sourceLabelerFor(D).label({ directionRad: FRONT, nowMs: NOW })).toMatchObject({ source: "screen", thing: "tv" });
});
