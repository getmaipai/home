// PLACE-03: a robot's survey, frame by frame, then matched. The Stack is faked; nothing here touches a picture after the call returns.
import { beforeEach, describe, expect, test } from "bun:test";
import { resetDb } from "./reset-db";
import { db } from "@/db";
import { entities, placeLandmarks, placeViews } from "@/db/schema";
import { acceptSurveyFrame, finishSurvey, nameFor, __resetSurveysForTests, type SurveyDeps } from "@/lib/placeSurvey";
import { AUTOMATIC_PLACE_AND_THING_RECORD_MERGING_ENABLED, createPlace, listPlaces, rememberedScreens, renamePlace, type SurveyThing, type SurveyView } from "@/lib/placeMemory";
import { robotBearingOffset, setRobotBearingOffset } from "@/lib/findAim";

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
    geometry() { return { hfov_deg: 70, vfov_deg: 45, yaw_min_deg: -160, yaw_max_deg: 160, pitch_min_deg: -30, pitch_max_deg: 30 }; },
    async fingerprint(_jpeg, options) {
      log.masks.push(options.masks);
      return { vector: room.vector, model_id: "image-tool-dinov2-base", model_sha256: SHA };
    },
  };
}

const sweep = async (id: string, deps: SurveyDeps, yaws = [0, 0, 0]) => {
  for (const yaw of yaws) {
    const out = await acceptSurveyFrame({ deviceId: "dev-1", surveyId: id, jpeg: JPEG, yawDeg: yaw, pitchDeg: 0, light: "bright" }, deps);
    expect(out.ok).toBe(true);
  }
};

describe("a survey of a new room", () => {
  test("a monitor a person sits at is kept as a monitor, not a television, and is masked like any screen", async () => {
    const log = { masks: [] as number[][][] };
    const deps = fakeStack({ vector: [1, 0, 0], objects: [{ label: "monitor", x: 0.5 }, { label: "tv", x: 0.9 }, { label: "couch", x: 0.2 }] }, log);
    await sweep("m1", deps);
    expect(log.masks[0]!.length).toBe(2);
    await finishSurvey({ deviceId: "dev-1", surveyId: "m1", now: "2026-12-16T01:00:00.000Z" });
    await sweep("m2", deps);
    await finishSurvey({ deviceId: "dev-1", surveyId: "m2", now: "2026-12-16T02:00:00.000Z" });
    expect(rememberedScreens(listPlaces()[0]!.id).map((one) => one.thing)).toEqual(["tv", "monitor"]);
  });
  test("room names start with fixed features before furniture and movable things", () => {
    expect(nameFor([{ label: "laptop", class: "object", bearing_deg: 0 }, { label: "chair", class: "object", bearing_deg: 0 }, { label: "door", class: "object", bearing_deg: 0 }])).toBe("The room with the door and the chair");
  });
  test("is named by the robot from what it sees, and kept as records", async () => {
    const deps = fakeStack({ vector: [1, 0, 0], objects: [{ label: "couch", x: 0.5 }, { label: "potted plant", x: 0.7 }] });
    await sweep("s1", deps);
    const done = await finishSurvey({ deviceId: "dev-1", surveyId: "s1", now: "2026-12-16T01:00:00.000Z" });
    expect(done).toMatchObject({ ok: true, verdict: "unsure", place_id: null });
    expect(db.select().from(entities).all()).toHaveLength(0);
    await sweep("s2", deps);
    const confirmed = await finishSurvey({ deviceId: "dev-1", surveyId: "s2", now: "2026-12-16T02:00:00.000Z" });
    expect(confirmed).toMatchObject({ ok: true, verdict: "new" });
    expect(confirmed.ok && confirmed.place_name).toBe("The room with the couch and the potted plant");
    expect(db.select().from(entities).all().length).toBe(1);
    expect(db.select().from(placeViews).all().length).toBe(6);
    expect(listPlaces()[0]!.things.length).toBeGreaterThan(0);
  });

  test("a new room resets the device bearing offset instead of carrying another room's offset", async () => {
    setRobotBearingOffset("dev-offset", 73);
    const deps = fakeStack({ vector: [0,1,0], objects: [{ label: "desk", x: 0.5 }] });
    for (let n = 0; n < 2; n++) { const sid = `offset-${n}`; for (const yaw of [0,10,20]) await acceptSurveyFrame({ deviceId: "dev-offset", surveyId: sid, jpeg: JPEG, yawDeg: yaw, pitchDeg: 0, light: "bright" }, deps); await finishSurvey({ deviceId: "dev-offset", surveyId: sid, now: `2026-12-16T0${n+1}:00:00.000Z` }); }
    expect(robotBearingOffset("dev-offset")).toBe(0);
  });
  test("people and screens are masked before a fingerprint, and a person is never kept as a thing", async () => {
    const log = { masks: [] as number[][][] };
    const deps = fakeStack({ vector: [1, 0, 0], objects: [{ label: "person", x: 0.3 }, { label: "tv", x: 0.8 }, { label: "couch", x: 0.5 }] }, log);
    await sweep("s2", deps);
    expect(log.masks[0]!.length).toBe(2);
    await finishSurvey({ deviceId: "dev-1", surveyId: "s2", now: "2026-12-16T01:00:00.000Z" });
    await sweep("s2-again", deps);
    await finishSurvey({ deviceId: "dev-1", surveyId: "s2-again", now: "2026-12-16T02:00:00.000Z" });
    const labels = listPlaces()[0]!.things.map((one) => one.label);
    // The television's place is kept (kind and bearing only); the person never is.
    expect(labels.sort()).toEqual(["couch", "tv"]);
  });
});

describe("a return visit", () => {
  test("a survey with duplicate saved rooms deletes nothing", async () => {
    expect(AUTOMATIC_PLACE_AND_THING_RECORD_MERGING_ENABLED).toBe(false);
    const view = (vector: number[]): SurveyView => ({ yaw_deg: 0, pitch_deg: 0, light: "bright", model_id: "image-tool-dinov2-base", model_sha256: SHA, vector });
    const things: SurveyThing[] = [{ label: "door", class: "object", bearing_deg: 0 }];
    createPlace({ name: "The room with the door", views: [view([1, 0, 0])], things, now: "2026-12-16T01:00:00.000Z" });
    const named = createPlace({ name: "Hall", views: [view([0.99, 0.1, 0])], things, now: "2026-12-17T01:00:00.000Z" });
    renamePlace(named, "Hall");
    await sweep("merge", fakeStack({ vector: [1, 0, 0], objects: [{ label: "door", x: 0.5 }] }));
    await finishSurvey({ deviceId: "dev-1", surveyId: "merge", now: "2026-12-18T01:00:00.000Z" });
    expect(listPlaces()).toHaveLength(2);
    expect(listPlaces().map((place) => place.id)).toContain(named);
    expect(db.select().from(entities).all()).toHaveLength(2);
    expect(db.select().from(placeViews).all()).toHaveLength(2);
    expect(db.select().from(placeLandmarks).all()).toHaveLength(2);
  });
  test("the same room is known and its things are seen again", async () => {
    const deps = fakeStack({ vector: [1, 0, 0], objects: [{ label: "couch", x: 0.5 }] });
    await sweep("a", deps);
    await finishSurvey({ deviceId: "dev-1", surveyId: "a", now: "2026-12-16T01:00:00.000Z" });
    await sweep("b", fakeStack({ vector: [1, 0, 0], objects: [{ label: "couch", x: 0.52 }, { label: "lamp", x: 0.9 }] }));
    expect(await finishSurvey({ deviceId: "dev-1", surveyId: "b", now: "2026-12-16T02:00:00.000Z" })).toMatchObject({ verdict: "new" });
    await sweep("c", fakeStack({ vector: [0.99, 0.1, 0], objects: [{ label: "couch", x: 0.52 }, { label: "lamp", x: 0.9 }] }));
    const again = await finishSurvey({ deviceId: "dev-1", surveyId: "c", now: "2026-12-17T01:00:00.000Z" });
    expect(again).toMatchObject({ ok: true, verdict: "known", seen_again: 2, added: 0 });
    expect(listPlaces().length).toBe(1);
  });

  test("a different room is a second place", async () => {
    await sweep("a", fakeStack({ vector: [1, 0, 0], objects: [{ label: "couch", x: 0.5 }] }));
    expect(await finishSurvey({ deviceId: "dev-1", surveyId: "a", now: "2026-12-16T01:00:00.000Z" })).toMatchObject({ verdict: "unsure", place_id: null });
    await sweep("b", fakeStack({ vector: [0, 0, 1], objects: [{ label: "bed", x: 0.5 }] }));
    const other = await finishSurvey({ deviceId: "dev-1", surveyId: "b", now: "2026-12-16T02:00:00.000Z" });
    expect(other).toMatchObject({ ok: true, verdict: "unsure", place_id: null });
    expect(listPlaces()).toHaveLength(0);
    await sweep("c", fakeStack({ vector: [0, 0, 1], objects: [{ label: "bed", x: 0.5 }] }));
    expect(await finishSurvey({ deviceId: "dev-1", surveyId: "c", now: "2026-12-16T03:00:00.000Z" })).toMatchObject({ verdict: "new" });
    expect(listPlaces()).toHaveLength(1);
  });
  test("a partly different sweep with only movable things remains the one known room", async () => {
    await sweep("a", fakeStack({ vector: [1, 0, 0], objects: [{ label: "keyboard", x: 0.3 }, { label: "chair", x: 0.7 }] }));
    await finishSurvey({ deviceId: "dev-1", surveyId: "a", now: "2026-12-16T01:00:00.000Z" });
    await sweep("a2", fakeStack({ vector: [1, 0, 0], objects: [{ label: "keyboard", x: 0.3 }, { label: "chair", x: 0.7 }] }));
    const first = await finishSurvey({ deviceId: "dev-1", surveyId: "a2", now: "2026-12-16T02:00:00.000Z" });
    expect(first).toMatchObject({ ok: true, verdict: "new" });
    const vectors = [[0.9, Math.sqrt(0.19), 0], [0.1, Math.sqrt(0.99), 0], [0.55, Math.sqrt(0.6975), 0]];
    const deps: SurveyDeps = {
      async look() { return { objects: [{ label: "mouse", score: 0.9, box: [0.25, 0.4, 0.35, 0.6] }, { label: "laptop", score: 0.9, box: [0.65, 0.4, 0.75, 0.6] }] }; },
      async fingerprint() { return { vector: vectors.shift()!, model_id: "image-tool-dinov2-base", model_sha256: SHA }; },
    };
    await sweep("b", deps);
    const again = await finishSurvey({ deviceId: "dev-1", surveyId: "b", now: "2026-12-17T01:00:00.000Z" });
    expect(again).toMatchObject({ ok: true, verdict: "known", place_id: first.ok ? first.place_id : null });
    expect(listPlaces()).toHaveLength(1);
  });
  test("does not create a place from fewer than three looks, even on a first survey", async () => {
    await sweep("thin", fakeStack({ vector: [1, 0, 0], objects: [{ label: "couch", x: 0.5 }] }), [0, 20]);
    expect(await finishSurvey({ deviceId: "dev-1", surveyId: "thin", now: "2026-12-16T01:00:00.000Z" })).toMatchObject({ ok: true, verdict: "unsure", place_id: null });
    expect(listPlaces()).toHaveLength(0);
  });
});

describe("limits and failures", () => {
  test("finishing a survey with no frames says so", async () => {
    const out = await finishSurvey({ deviceId: "dev-1", surveyId: "none", now: "2026-12-16T01:00:00.000Z" });
    expect(out).toMatchObject({ ok: false, code: "no_frames" });
  });

  test("a survey belongs to its robot", async () => {
    await sweep("mine", fakeStack({ vector: [1, 0, 0], objects: [] }));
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

  test("only counted things and screens reach the database as rows", async () => {
    await sweep("p", fakeStack({ vector: [1, 0, 0], objects: [{ label: "dog", x: 0.5 }, { label: "laptop", x: 0.2 }, { label: "chair", x: 0.8 }] }));
    await finishSurvey({ deviceId: "dev-1", surveyId: "p", now: "2026-12-16T01:00:00.000Z" });
    await sweep("p2", fakeStack({ vector: [1, 0, 0], objects: [{ label: "dog", x: 0.5 }, { label: "laptop", x: 0.2 }, { label: "chair", x: 0.8 }] }));
    await finishSurvey({ deviceId: "dev-1", surveyId: "p2", now: "2026-12-16T02:00:00.000Z" });
    const classes = db.select().from(placeLandmarks).all().map((row) => row.class);
    expect(classes.sort()).toEqual(["object", "screen"]);
  });
});
