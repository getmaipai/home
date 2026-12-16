// PLACE-03: a robot's survey, frame by frame, then matched. The Stack is faked; nothing here touches a picture after the call returns.
import { beforeEach, describe, expect, test } from "bun:test";
import { resetDb } from "./reset-db";
import { db } from "@/db";
import { entities, placeLandmarks, placeViews } from "@/db/schema";
import { acceptSurveyFrame, finishSurvey, __resetSurveysForTests, type SurveyDeps } from "@/lib/placeSurvey";
import { listPlaces } from "@/lib/placeMemory";

beforeEach(() => {
  resetDb();
  __resetSurveysForTests();
});

const SHA = "320d1012a6fc65b101fc85ca30ee7a47b2e4f6a2e8bd78fb9d7036def0e30cb0";
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xd9]);

/** A fake room: every frame looks like `vector`, and the detector sees `objects` (label, box centre x). */
function fakeStack(room: { vector: number[]; objects: Array<{ label: string; x: number }> }, log: { masks: number[][][] } = { masks: [] }): SurveyDeps {
  return {
    async look() {
      return { objects: room.objects.map((one) => ({ label: one.label, score: 0.9, box: [one.x - 0.05, 0.4, one.x + 0.05, 0.6] })) };
    },
    async fingerprint(_jpeg, options) {
      log.masks.push(options.masks);
      return { vector: room.vector, model_id: "image-tool-dinov2-base", model_sha256: SHA };
    },
  };
}

const sweep = async (id: string, deps: SurveyDeps, yaws = [-90, 0, 90]) => {
  for (const yaw of yaws) {
    const out = await acceptSurveyFrame({ deviceId: "dev-1", surveyId: id, jpeg: JPEG, yawDeg: yaw, pitchDeg: 0, light: "bright" }, deps);
    expect(out.ok).toBe(true);
  }
};

describe("a survey of a new room", () => {
  test("is named by the robot from what it sees, and kept as records", async () => {
    const deps = fakeStack({ vector: [1, 0, 0], objects: [{ label: "couch", x: 0.5 }, { label: "potted plant", x: 0.7 }] });
    await sweep("s1", deps);
    const done = await finishSurvey({ deviceId: "dev-1", surveyId: "s1", now: "2026-12-16T01:00:00.000Z" });
    expect(done).toMatchObject({ ok: true, verdict: "new" });
    expect(done.ok && done.place_name).toBe("The room with the couch and the potted plant");
    expect(db.select().from(entities).all().length).toBe(1);
    expect(db.select().from(placeViews).all().length).toBe(3);
    expect(listPlaces()[0]!.things.length).toBeGreaterThan(0);
  });

  test("people and screens are masked before a fingerprint, and a person is never kept as a thing", async () => {
    const log = { masks: [] as number[][][] };
    const deps = fakeStack({ vector: [1, 0, 0], objects: [{ label: "person", x: 0.3 }, { label: "tv", x: 0.8 }, { label: "couch", x: 0.5 }] }, log);
    await sweep("s2", deps, [0]);
    expect(log.masks[0]!.length).toBe(2);
    await finishSurvey({ deviceId: "dev-1", surveyId: "s2", now: "2026-12-16T01:00:00.000Z" });
    const labels = listPlaces()[0]!.things.map((one) => one.label);
    expect(labels).toEqual(["couch"]);
  });
});

describe("a return visit", () => {
  test("the same room is known and its things are seen again", async () => {
    const deps = fakeStack({ vector: [1, 0, 0], objects: [{ label: "couch", x: 0.5 }] });
    await sweep("a", deps, [0]);
    await finishSurvey({ deviceId: "dev-1", surveyId: "a", now: "2026-12-16T01:00:00.000Z" });
    await sweep("b", fakeStack({ vector: [0.99, 0.1, 0], objects: [{ label: "couch", x: 0.52 }, { label: "lamp", x: 0.9 }] }), [0]);
    const again = await finishSurvey({ deviceId: "dev-1", surveyId: "b", now: "2026-12-17T01:00:00.000Z" });
    expect(again).toMatchObject({ ok: true, verdict: "known", seen_again: 1, added: 1 });
    expect(listPlaces().length).toBe(1);
  });

  test("a different room is a second place", async () => {
    await sweep("a", fakeStack({ vector: [1, 0, 0], objects: [{ label: "couch", x: 0.5 }] }));
    await finishSurvey({ deviceId: "dev-1", surveyId: "a", now: "2026-12-16T01:00:00.000Z" });
    await sweep("b", fakeStack({ vector: [0, 0, 1], objects: [{ label: "bed", x: 0.5 }] }));
    const other = await finishSurvey({ deviceId: "dev-1", surveyId: "b", now: "2026-12-16T02:00:00.000Z" });
    expect(other).toMatchObject({ ok: true, verdict: "new" });
    expect(listPlaces().length).toBe(2);
  });
});

describe("limits and failures", () => {
  test("finishing a survey with no frames says so", async () => {
    const out = await finishSurvey({ deviceId: "dev-1", surveyId: "none", now: "2026-12-16T01:00:00.000Z" });
    expect(out).toMatchObject({ ok: false, code: "no_frames" });
  });

  test("a survey belongs to its robot", async () => {
    await sweep("mine", fakeStack({ vector: [1, 0, 0], objects: [] }), [0]);
    const out = await finishSurvey({ deviceId: "dev-2", surveyId: "mine", now: "2026-12-16T01:00:00.000Z" });
    expect(out).toMatchObject({ ok: false, code: "no_frames" });
  });

  test("a frame is refused when the Stack cannot fingerprint, and nothing is kept", async () => {
    const deps: SurveyDeps = { look: async () => ({ objects: [] }), fingerprint: async () => null };
    const out = await acceptSurveyFrame({ deviceId: "dev-1", surveyId: "x", jpeg: JPEG, yawDeg: 0, pitchDeg: 0, light: "dim" }, deps);
    expect(out).toMatchObject({ ok: false, code: "stack_unavailable" });
    expect(db.select().from(placeViews).all()).toEqual([]);
  });

  test("a survey takes at most 12 frames", async () => {
    const deps = fakeStack({ vector: [1, 0, 0], objects: [] });
    for (let i = 0; i < 12; i++) expect((await acceptSurveyFrame({ deviceId: "dev-1", surveyId: "big", jpeg: JPEG, yawDeg: i, pitchDeg: 0, light: "bright" }, deps)).ok).toBe(true);
    expect(await acceptSurveyFrame({ deviceId: "dev-1", surveyId: "big", jpeg: JPEG, yawDeg: 99, pitchDeg: 0, light: "bright" }, deps)).toMatchObject({ ok: false, code: "too_many_frames" });
  });

  test("only counted things reach the database as rows", async () => {
    await sweep("p", fakeStack({ vector: [1, 0, 0], objects: [{ label: "dog", x: 0.5 }, { label: "laptop", x: 0.2 }, { label: "chair", x: 0.8 }] }), [0]);
    await finishSurvey({ deviceId: "dev-1", surveyId: "p", now: "2026-12-16T01:00:00.000Z" });
    const classes = db.select().from(placeLandmarks).all().map((row) => row.class);
    expect(classes).toEqual(["object"]);
  });
});
