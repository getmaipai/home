// PLACE-03: matching a survey against known places. Pure functions, no database.
import { describe, expect, test } from "bun:test";
import { cosine, sweepScore, landmarkScore, rankPlaces, decide, applySighting, bearingOffset, type SeenThing, type PlaceThing } from "@/lib/placeMatch";

const unit = (...v: number[]) => {
  const n = Math.hypot(...v);
  return v.map((x) => x / n);
};
const seen = (label: string, bearing: number, extra: Partial<SeenThing> = {}): SeenThing => ({ label, bearing_deg: bearing, class: "object", brand: null, ...extra });
const thing = (label: string, bearing: number, extra: Partial<PlaceThing> = {}): PlaceThing => ({
  id: `plm-${label}`, label, bearing_deg: bearing, class: "object", brand: null, stability: 0.5, distinctiveness: 0.5, times_seen: 1, times_missed: 0, ...extra,
});

describe("view scores", () => {
  test("cosine of the same direction is 1 and of perpendicular directions is 0", () => {
    expect(cosine([1, 0], [2, 0])).toBeCloseTo(1);
    expect(cosine([1, 0], [0, 1])).toBeCloseTo(0);
    expect(cosine([0, 0], [1, 0])).toBe(0);
  });
  test("a sweep scores the mean of each view's best match", () => {
    const known = [unit(1, 0), unit(0, 1)];
    expect(sweepScore([unit(1, 0), unit(0, 1)], known)).toBeCloseTo(1);
    expect(sweepScore([unit(1, 1)], known)).toBeCloseTo(Math.SQRT1_2);
    expect(sweepScore([], known)).toBe(0);
  });
  test("a sweep uses the better half of its looks", () => {
    expect(sweepScore([[1, 0], [1, 0], [0, 1], [0, 1]], [[1, 0]])).toBe(1);
  });
});

describe("landmark confirmation", () => {
  test("a stable distinctive thing counts more than a weak one", () => {
    const place = [thing("door", 40, { stability: 1, distinctiveness: 1 }), thing("mouse", -90, { stability: 0.2, distinctiveness: 0.2 })];
    expect(landmarkScore([seen("door", 45)], place)).toBeGreaterThan(0.9);
    expect(landmarkScore([seen("mouse", -90)], place)).toBeLessThan(0.1);
  });
  test("a thing at the wrong bearing or with another brand does not match", () => {
    const place = [thing("tv", 0, { brand: "Samsung", stability: 1, distinctiveness: 1 })];
    expect(landmarkScore([seen("tv", 120, { brand: "Samsung" })], place)).toBe(0);
    expect(landmarkScore([seen("tv", 5, { brand: "LG" })], place)).toBe(0);
    expect(landmarkScore([seen("tv", 5)], place)).toBe(1);
  });
  test("bearings wrap around at 180 degrees", () => {
    expect(landmarkScore([seen("lamp", -175)], [thing("lamp", 175)])).toBe(1);
  });
  test("screens, mirrors and pets never count, and a place with none has no score", () => {
    expect(landmarkScore([seen("tv", 0, { class: "screen" })], [thing("tv", 0, { class: "screen" })])).toBeNull();
    expect(landmarkScore([seen("dog", 0, { class: "pet" })], [thing("dog", 0, { class: "pet" })])).toBeNull();
    expect(landmarkScore([], [])).toBeNull();
  });
  test("windows are stable counted landmarks", () => {
    expect(landmarkScore([seen("window", 0, { class: "window" })], [thing("window", 0, { class: "window", stability: 1, distinctiveness: 1 })])).toBe(1);
  });
});

describe("a robot set down facing another way", () => {
  const place = [thing("hutch", 0, { stability: 1, distinctiveness: 1 }), thing("couch", 70, { stability: 1, distinctiveness: 1 }), thing("lamp", -100, { stability: 1, distinctiveness: 1 })];
  test("the same things in the same arrangement still match", () => {
    expect(landmarkScore([seen("hutch", 135), seen("couch", -155), seen("lamp", 35)], place)).toBe(1);
  });
  test("the turn is reported, so a sighting is stored the way the room was first seen", () => {
    expect(bearingOffset([seen("hutch", 135), seen("couch", -155)], place)).toBe(135);
    expect(bearingOffset([seen("hutch", 5), seen("couch", 70)], place)).toBe(0);
  });
  test("one thing alone never turns the room to fit", () => {
    expect(landmarkScore([seen("hutch", 135)], place)).toBe(0);
  });
  test("one seen thing cannot stand for two remembered ones", () => {
    const chairs = [thing("chair", 0, { id: "a" }), thing("chair", 20, { id: "b" })];
    expect(landmarkScore([seen("chair", 10)], chairs)).toBe(0.5);
  });
});

describe("ranking and deciding", () => {
  const office = { id: "ent-office", views: [unit(1, 0, 0)], things: [thing("desk", 0, { stability: 1, distinctiveness: 1 })] };
  const den = { id: "ent-den", views: [unit(0, 1, 0)], things: [thing("hutch", 0, { stability: 1, distinctiveness: 1 })] };
  test("the place that looks the same ranks first", () => {
    const ranked = rankPlaces({ views: [unit(1, 0.1, 0)], things: [] }, [den, office]);
    expect(ranked[0]!.id).toBe("ent-office");
    expect(ranked[0]!.score).toBeGreaterThan(0.9);
  });
  test("a confirmed landmark lifts a place above a look-alike", () => {
    const a = { id: "ent-a", views: [unit(1, 0.2, 0)], things: [thing("desk", 0, { stability: 1, distinctiveness: 1 })] };
    const b = { id: "ent-b", views: [unit(1, 0.2, 0)], things: [thing("hutch", 0, { stability: 1, distinctiveness: 1 })] };
    const ranked = rankPlaces({ views: [unit(1, 0.2, 0)], things: [seen("hutch", 3)] }, [a, b]);
    expect(ranked[0]!.id).toBe("ent-b");
  });
  test("no places is an empty ranking", () => {
    expect(rankPlaces({ views: [unit(1, 0, 0)], things: [] }, [])).toEqual([]);
  });
  test("movable thing changes do not reduce an otherwise matching room below known", () => {
    const remembered = [thing("door", 0, { stability: 1, distinctiveness: 1 }), thing("laptop", 20, { stability: 1, distinctiveness: 1 }), thing("mouse", 30, { stability: 1, distinctiveness: 1 }), thing("keyboard", 40, { stability: 1, distinctiveness: 1 })];
    const score = landmarkScore([seen("door", 0), seen("laptop", 20)], remembered)!;
    expect(score).toBeGreaterThanOrEqual(0.6);
  });
  test("shared movable things cannot override clearly different room views", () => {
    const movable = [thing("laptop", 0, { stability: 1, distinctiveness: 1 }), thing("mouse", 20, { stability: 1, distinctiveness: 1 }), thing("keyboard", 40, { stability: 1, distinctiveness: 1 })];
    const ranked = rankPlaces({ views: [[1,0,0]], things: movable.map((x) => seen(x.label, x.bearing_deg)) }, [{ id: "other", views: [[0,1,0]], things: movable }]);
    expect(ranked[0]!.score).toBeLessThan(0.45);
    expect(decide(ranked).verdict).toBe("new");
  });
  test("recognizes canonical thing names and weights fixed, furniture, and movable things", () => {
    expect(landmarkScore([seen("MacBook", 0)], [thing("laptop", 0, { stability: 1, distinctiveness: 1 })])).toBe(1);
    const remembered = [thing("door", 0, { stability: 1, distinctiveness: 1 }), thing("chair", 90, { stability: 1, distinctiveness: 1 }), thing("mouse", 180, { stability: 1, distinctiveness: 1 })];
    const score = landmarkScore([seen("door", 0), seen("mouse", 180)], remembered)!;
    expect(score).toBeCloseTo(1.1 / 1.5);
  });
  test("known only above the accept score with a clear lead; unsure on a tie; new below", () => {
    expect(decide([{ id: "a", score: 0.85 }, { id: "b", score: 0.3 }])).toEqual({ verdict: "known", id: "a" });
    expect(decide([{ id: "a", score: 0.85 }, { id: "b", score: 0.8 }])).toEqual({ verdict: "unsure", id: "a" });
    expect(decide([{ id: "a", score: 0.4 }])).toEqual({ verdict: "new", id: null });
    expect(decide([])).toEqual({ verdict: "new", id: null });
    expect(decide([{ id: "a", score: 0.7 }])).toEqual({ verdict: "known", id: "a" });
    expect(decide([{ id: "a", score: 0.6 }])).toEqual({ verdict: "known", id: "a" });
    expect(decide([{ id: "a", score: 0.5 }])).toEqual({ verdict: "unsure", id: "a" });
    expect(decide([{ id: "a", score: 0.44 }])).toEqual({ verdict: "new", id: null });
  });
});

describe("updating a place after a survey", () => {
  const now = "2026-12-16T00:00:00Z";
  test("a thing seen again gains stability and counts; a new thing is added", () => {
    const out = applySighting([thing("hutch", 40, { stability: 0.5, times_seen: 1 })], [seen("hutch", 42), seen("lamp", -60)], now);
    const hutch = out.updated.find((t) => t.label === "hutch")!;
    expect(hutch.times_seen).toBe(2);
    expect(hutch.stability).toBeGreaterThan(0.5);
    expect(out.added.map((t) => t.label)).toEqual(["lamp"]);
    expect(out.dropped).toEqual([]);
  });
  test("a missed thing loses stability and is dropped after enough misses at low stability", () => {
    let things = [thing("chair", 90, { stability: 0.3, times_seen: 1, times_missed: 0 })];
    let dropped: string[] = [];
    for (let visit = 0; visit < 6 && dropped.length === 0; visit++) {
      const out = applySighting(things, [], now);
      things = out.updated;
      dropped = out.dropped.map((t) => t.label);
    }
    expect(dropped).toEqual(["chair"]);
  });
  test("a stable thing survives a single miss", () => {
    const out = applySighting([thing("tv", 0, { stability: 0.9, times_seen: 9 })], [], now);
    expect(out.dropped).toEqual([]);
    expect(out.updated[0]!.times_missed).toBe(1);
    expect(out.updated[0]!.stability).toBeLessThan(0.9);
  });
  test("pets are never added as landmarks of a place; screens are stored without affecting matching", () => {
    const out = applySighting([], [seen("monitor", 0, { class: "screen" }), seen("dog", 10, { class: "pet" }), seen("shelf", 20)], now);
    expect(out.added.map((t) => t.label).sort()).toEqual(["monitor", "shelf"]);
  });
});
