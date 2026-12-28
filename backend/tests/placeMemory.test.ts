// PLACE-03: the place store. Rooms are entities; views and things are encrypted rows (RULES.md, Place memory P1, P2, P6).
import { beforeEach, describe, expect, test } from "bun:test";
import { resetDb } from "./reset-db";
import { db } from "@/db";
import { entities, placeLandmarks, placeViews } from "@/db/schema";
import { eq } from "drizzle-orm";
import { createPlace, forgetAllPlaces, forgetPlace, forgetThing, listPlaces, matchSurvey, mergeDuplicatePlaces, recordSighting, renamePlace, MAX_VIEWS_PER_PLACE, type SurveyThing, type SurveyView } from "@/lib/placeMemory";
import { currentPlace, noteFinishedSurvey, __resetRoomsForTests } from "@/lib/placeRoom";
import { canonicalPlaceLabel } from "@/lib/placeLabels";

beforeEach(() => { resetDb(); __resetRoomsForTests(); });

const SHA = "320d1012a6fc65b101fc85ca30ee7a47b2e4f6a2e8bd78fb9d7036def0e30cb0";
const view = (vector: number[], yaw = 0): SurveyView => ({ yaw_deg: yaw, pitch_deg: 0, light: "bright", model_id: "image-tool-dinov2-base", model_sha256: SHA, vector });
const thing = (label: string, bearing: number, extra: Partial<SurveyThing> = {}): SurveyThing => ({ label, class: "object", bearing_deg: bearing, ...extra });
const NOW = "2026-12-16T01:00:00.000Z";

describe("creating and finding a place", () => {
  test("a new place is an area entity with encrypted views and things", () => {
    const id = createPlace({ name: "The room with the hutch", views: [view([1, 0, 0])], things: [thing("hutch", 40, { brand: null }), thing("3D printer", 90, { brand: "Bambu Lab", model: "P1S" })], now: NOW });
    const row = db.select().from(entities).where(eq(entities.id, id)).get()!;
    expect(row.kind).toBe("place");
    expect(row.placeKind).toBe("area");
    expect(row.name).toBe("The room with the hutch");
    expect(row.source).toBe("inferred");
    const raw = JSON.stringify([db.select().from(placeViews).all(), db.select().from(placeLandmarks).all()]);
    expect(raw).not.toContain("hutch");
    expect(raw).not.toContain("Bambu");
    expect(raw).not.toContain("P1S");
  });

  test("the same room again is known, and another room is new", () => {
    const id = createPlace({ name: "Den", views: [view([1, 0, 0])], things: [thing("hutch", 40)], now: NOW });
    const same = matchSurvey({ views: [view([0.98, 0.1, 0])], things: [thing("hutch", 42)] });
    expect(same.verdict).toBe("known");
    expect(same.placeId).toBe(id);
    const other = matchSurvey({ views: [view([0, 0, 1])], things: [thing("desk", 0)] });
    expect(other.verdict).toBe("new");
    expect(other.placeId).toBeNull();
  });
  test("a MacBook sighting updates the remembered laptop landmark", () => {
    const id = createPlace({ name: "Study", views: [view([1, 0, 0])], things: [thing("laptop", 0)], now: NOW });
    const result = recordSighting(id, { views: [view([1, 0, 0])], things: [thing("MacBook", 0, { brand: "Apple", model: "Air" })] }, "2026-12-17T01:00:00.000Z");
    expect(result).toMatchObject({ seen_again: 1, added: 0 });
    expect(listPlaces()[0]!.things).toHaveLength(1);
    expect(listPlaces()[0]!.things[0]).toMatchObject({ label: "laptop", brand: "Apple", model: "Air" });
  });
  test("windows are stored as counted landmarks, and notebook or computer stay distinct from laptops", () => {
    const id = createPlace({ name: "Sunroom", views: [view([1, 0, 0])], things: [thing("window", 0, { class: "window" })], now: NOW });
    expect(listPlaces().find((place) => place.id === id)?.things.map((one) => one.class)).toEqual(["window"]);
    expect(matchSurvey({ views: [view([1, 0, 0])], things: [thing("window", 0, { class: "window" })] }).verdict).toBe("known");
    expect(canonicalPlaceLabel("notebook")).toBe("notebook");
    expect(canonicalPlaceLabel("computer")).toBe("computer");
    expect(canonicalPlaceLabel("notebook computer")).toBe("laptop");
  });

  test("with no places yet, a survey is new", () => {
    expect(matchSurvey({ views: [view([1, 0, 0])], things: [] }).verdict).toBe("new");
  });
  test("merges matching copies after a survey, preserving the person-named place and moving records", () => {
    const older = createPlace({ name: "The room with the desk", views: [view([1, 0, 0])], things: [thing("desk", 0), thing("lamp", 25)], now: NOW });
    const personNamed = createPlace({ name: "Study", views: [view([0.99, 0.1, 0])], things: [thing("desk", 2), thing("lamp", 28)], now: "2026-12-17T01:00:00.000Z" });
    renamePlace(personNamed, "Study");
    noteFinishedSurvey({ deviceId: "robot-merge", verdict: "known", placeId: older, placeName: "The room with the desk", seenAgain: 0, added: 0, dropped: 0, survey: { views: [view([1, 0, 0])], things: [] } });
    const result = mergeDuplicatePlaces();
    expect(result).toContainEqual({ survivor: personNamed, removed: older });
    expect(listPlaces()).toHaveLength(1);
    expect(listPlaces()[0]).toMatchObject({ id: personNamed, name: "Study", views: 2, things: expect.arrayContaining([expect.objectContaining({ label: "desk" }), expect.objectContaining({ label: "lamp" })]) });
    expect(listPlaces()[0]!.things).toHaveLength(2);
    expect(db.select().from(entities).where(eq(entities.id, older)).all()).toHaveLength(0);
    expect(currentPlace("robot-merge")).toMatchObject({ placeId: personNamed, name: "Study" });
  });
  test("trims the survivor's views after merging copies", () => {
    const views = Array.from({ length: MAX_VIEWS_PER_PLACE }, (_, i) => view([1, i / 1000, 0]));
    const older = createPlace({ name: "The room with the desk", views, things: [thing("desk", 0)], now: NOW });
    const named = createPlace({ name: "Study", views, things: [thing("desk", 2)], now: "2026-12-17T01:00:00.000Z" });
    renamePlace(named, "Study");
    mergeDuplicatePlaces();
    expect(listPlaces().find((place) => place.id === named)?.views).toBeLessThanOrEqual(MAX_VIEWS_PER_PLACE);
    expect(db.select().from(placeViews).where(eq(placeViews.placeId, older)).all()).toHaveLength(0);
  });
  test("merge decisions do not chain through an absorbed room", () => {
    const a = createPlace({ name: "A", views: [view([1, 0, 0])], things: [], now: NOW });
    const b = createPlace({ name: "B", views: [view([0.8, 0.6, 0])], things: [], now: "2026-12-17T01:00:00.000Z" });
    const c = createPlace({ name: "C", views: [view([0.1, 0.8, Math.sqrt(0.35)])], things: [], now: "2026-12-18T01:00:00.000Z" });
    expect(mergeDuplicatePlaces()).toHaveLength(1);
    expect(mergeDuplicatePlaces()).toEqual([]);
    expect(listPlaces()).toHaveLength(2);
    expect([a, b, c].filter((id) => listPlaces().some((place) => place.id === id))).toHaveLength(2);
  });
  test("merge score must pass in both directions", () => {
    const many = [view([1,0,0]), view([1,0,0]), view([1,0,0]), view([1,0,0]), view([0,1,0]), view([0,1,0]), view([0,1,0]), view([0,1,0])];
    const few = [view([1,0,0]), view([0,1,0]), view([0,1,0]), view([0,1,0]), view([0,1,0]), view([0,1,0]), view([0,1,0]), view([0,1,0])];
    const manyId = createPlace({ name: "Many", views: many, things: [], now: NOW });
    const fewId = createPlace({ name: "Few", views: few, things: [], now: "2026-12-17T01:00:00.000Z" });
    renamePlace(manyId, "Many"); renamePlace(fewId, "Few");
    expect(mergeDuplicatePlaces()).toEqual([]);
  });
  test("a second merge is inert and redirects current place while retaining donor records", () => {
    const a = createPlace({ name: "A", views: [view([1,0,0])], things: [thing("door", 0), thing("desk", 10)], now: NOW });
    const b = createPlace({ name: "B", views: [view([1,0,0])], things: [thing("door", 1), thing("lamp", 20)], now: "2026-12-17T01:00:00.000Z" });
    noteFinishedSurvey({ deviceId: "merge-robot", verdict: "known", placeId: b, placeName: "B", seenAgain: 0, added: 0, dropped: 0, survey: { views: [], things: [] } });
    expect(mergeDuplicatePlaces()).toHaveLength(1);
    const survivor = listPlaces()[0]!;
    expect(mergeDuplicatePlaces()).toEqual([]);
    expect(listPlaces()[0]!.views).toBe(survivor.views);
    expect(listPlaces()[0]!.things.map((x) => x.label).sort()).toEqual(["desk", "door", "lamp"]);
    expect(currentPlace("merge-robot")?.placeId).toBe(survivor.id);
  });
  test("does not merge differently person-named places", () => {
    const a = createPlace({ name: "Office", views: [view([1, 0, 0])], things: [thing("desk", 0)], now: NOW });
    const b = createPlace({ name: "Studio", views: [view([0.99, 0.1, 0])], things: [thing("desk", 2)], now: "2026-12-17T01:00:00.000Z" });
    renamePlace(a, "Office"); renamePlace(b, "Studio");
    expect(mergeDuplicatePlaces()).toEqual([]);
    expect(listPlaces()).toHaveLength(2);
  });
});

describe("a return visit", () => {
  test("records what was seen again, adds new things, and keeps the view count bounded", () => {
    const id = createPlace({ name: "Den", views: [view([1, 0, 0])], things: [thing("hutch", 40)], now: NOW });
    const later = "2026-12-17T01:00:00.000Z";
    const result = recordSighting(id, { views: [view([0.99, 0.1, 0], 10)], things: [thing("hutch", 41), thing("lamp", -60)] }, later);
    expect(result).toMatchObject({ seen_again: 1, added: 1, dropped: 0 });
    const listed = listPlaces().find((place) => place.id === id)!;
    expect(listed.things.map((one) => one.label).sort()).toEqual(["hutch", "lamp"]);
    expect(listed.things.find((one) => one.label === "hutch")!.times_seen).toBe(2);
    for (let i = 0; i < 40; i++) recordSighting(id, { views: [view([1, i / 100, 0], i)], things: [] }, later);
    expect(db.select().from(placeViews).where(eq(placeViews.placeId, id)).all().length).toBeLessThanOrEqual(28);
  });
});

describe("back in the same room, set down facing another way", () => {
  const room = [thing("hutch", 0), thing("couch", 70), thing("lamp", -100)];
  const turned = [thing("hutch", 135), thing("couch", -155), thing("lamp", 35)];
  // cosine 0.75 with the stored view: the same room from other angles
  const otherAngle = view([0.75, Math.sqrt(1 - 0.75 ** 2), 0]);

  test("it is the room it was, not a new one, and its things are not stored twice", () => {
    const id = createPlace({ name: "Den", views: [view([1, 0, 0])], things: room, now: NOW });
    expect(matchSurvey({ views: [otherAngle], things: turned })).toMatchObject({ verdict: "known", placeId: id });
    expect(recordSighting(id, { views: [otherAngle], things: turned }, NOW)).toEqual({ seen_again: 3, added: 0, dropped: 0, offsetDeg: -135 });
    // stored the way the room was first seen, so the next visit lines up too
    expect(recordSighting(id, { views: [otherAngle], things: [...turned, thing("desk", 165)] }, NOW)).toEqual({ seen_again: 3, added: 1, dropped: 0, offsetDeg: -135 });
    expect(recordSighting(id, { views: [otherAngle], things: [...room, thing("desk", 30)] }, NOW)).toEqual({ seen_again: 4, added: 0, dropped: 0, offsetDeg: 0 });
  });
});

describe("a few glances instead of a full look", () => {
  const room = [thing("hutch", 0), thing("couch", 90), thing("lamp", -90)];

  test("what it did not look toward is neither missed nor held against the room", () => {
    const id = createPlace({ name: "Den", views: [view([1, 0, 0])], things: room, now: NOW });
    const glance = { views: [view([0.8, 0.6, 0], 0)], things: [thing("hutch", 5)] };
    expect(matchSurvey(glance)).toMatchObject({ verdict: "known", placeId: id });
    for (let i = 0; i < 5; i++) recordSighting(id, glance, NOW);
    expect(listPlaces()[0]!.things.map((one) => one.label).sort()).toEqual(["couch", "hutch", "lamp"]);
    expect(listPlaces()[0]!.things.find((one) => one.label === "couch")!.stability).toBe(0.4);
  });

  test("what it looked at and did not find still fades", () => {
    const id = createPlace({ name: "Den", views: [view([1, 0, 0])], things: room, now: NOW });
    recordSighting(id, { views: [view([1, 0, 0], 0), view([1, 0, 0], 90)], things: [thing("hutch", 0)] }, NOW);
    expect(listPlaces()[0]!.things.find((one) => one.label === "couch")!.stability).toBeLessThan(0.4);
    expect(listPlaces()[0]!.things.find((one) => one.label === "lamp")!.stability).toBe(0.4);
  });
});

describe("naming, listing and forgetting", () => {
  test("a person can rename a place and the list shows the new name", () => {
    const id = createPlace({ name: "The room with the hutch", views: [view([1, 0, 0])], things: [], now: NOW });
    expect(renamePlace(id, "Living room")).toBe(true);
    expect(listPlaces()[0]!.name).toBe("Living room");
    expect(renamePlace("ent-missing", "x")).toBe(false);
  });

  test("forgetting one thing, one place and everything really deletes the rows", () => {
    const a = createPlace({ name: "A", views: [view([1, 0, 0])], things: [thing("hutch", 0), thing("lamp", 90)], now: NOW });
    const b = createPlace({ name: "B", views: [view([0, 1, 0])], things: [thing("desk", 0)], now: NOW });
    const hutch = listPlaces().find((place) => place.id === a)!.things.find((one) => one.label === "hutch")!;
    expect(forgetThing(hutch.id)).toBe(true);
    expect(db.select().from(placeLandmarks).where(eq(placeLandmarks.id, hutch.id)).all()).toEqual([]);
    expect(forgetPlace(a)).toBe(true);
    expect(db.select().from(placeViews).where(eq(placeViews.placeId, a)).all()).toEqual([]);
    expect(db.select().from(placeLandmarks).where(eq(placeLandmarks.placeId, a)).all()).toEqual([]);
    expect(db.select().from(entities).where(eq(entities.id, a)).all()).toEqual([]);
    expect(listPlaces().map((place) => place.id)).toEqual([b]);
    forgetAllPlaces();
    expect(listPlaces()).toEqual([]);
    expect(db.select().from(placeViews).all()).toEqual([]);
    expect(db.select().from(entities).where(eq(entities.id, b)).all()).toEqual([]);
  });

  test("a vector from another model is never compared", () => {
    createPlace({ name: "Den", views: [view([1, 0, 0])], things: [], now: NOW });
    const otherModel = { ...view([1, 0, 0]), model_sha256: "a".repeat(64) };
    expect(matchSurvey({ views: [otherModel], things: [] }).verdict).toBe("new");
  });
});
