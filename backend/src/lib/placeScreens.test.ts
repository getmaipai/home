// The room map keeps where each screen is: a survey that sees a television stores its bearing, and one reader returns every screen of a place.
import { beforeEach, expect, test } from "bun:test";
import { createPlace, recordSighting, rememberedScreens, listPlaces, type SurveyView } from "@/lib/placeMemory";
import { resetDb } from "../../tests/reset-db";

const view = (vector: number[]): SurveyView => ({ yaw_deg: 0, pitch_deg: 0, light: "bright", model_id: "image-tool-dinov2-base", model_sha256: "a".repeat(64), vector });
const now = "2026-12-31T12:00:00.000Z";
const later = "2026-12-31T13:00:00.000Z";

beforeEach(() => resetDb());

test("a surveyed television is kept with its bearing, and seeing it again moves it instead of adding a second one", () => {
  const id = createPlace({ name: "Den", views: [view([1, 0, 0])], things: [{ label: "couch", class: "object", bearing_deg: 40 }], now });
  recordSighting(id, { views: [view([1, 0, 0])], things: [{ label: "couch", class: "object", bearing_deg: 40 }, { label: "tv", class: "screen", bearing_deg: -62 }] }, now);
  expect(rememberedScreens(id)).toEqual([{ thing: "tv", bearingDeg: -62, lastSeenAt: now, timesSeen: 1 }]);
  recordSighting(id, { views: [view([1, 0, 0])], things: [{ label: "couch", class: "object", bearing_deg: 40 }, { label: "television", class: "screen", bearing_deg: -58 }] }, later);
  expect(rememberedScreens(id)).toEqual([{ thing: "tv", bearingDeg: -58, lastSeenAt: later, timesSeen: 2 }]);
  // An admin sees it on the Places page like any other thing, so it can be forgotten (rule P6).
  expect(listPlaces()[0]!.things.some((thing) => thing.label === "tv" && thing.class === "screen")).toBe(true);
});

test("a television an ordinary picture stored as an object is a screen of the place too, and the newest sighting of one screen wins", () => {
  const id = createPlace({ name: "Den", views: [view([1, 0, 0])], things: [{ label: "tv", class: "object", bearing_deg: 30 }], now });
  recordSighting(id, { views: [], things: [{ label: "laptop", class: "screen", bearing_deg: 120 }, { label: "cell phone", class: "screen", bearing_deg: 10 }] }, later, { offsetDeg: 0 });
  expect(rememberedScreens(id).map((one) => [one.thing, one.bearingDeg])).toEqual([["tv", 30], ["laptop", 120], ["phone", 10]]);
});

test("a place with no screen has none, and a couch is not one", () => {
  const id = createPlace({ name: "Hall", views: [view([0, 1, 0])], things: [{ label: "couch", class: "object", bearing_deg: 5 }], now });
  expect(rememberedScreens(id)).toEqual([]);
});

// Before a monitor kept its own name it was stored as "tv", and the raw word is gone. No migration: the next look that sees the monitor
// there, and no television, stops the old record counting.
test("an old television record is set aside by a later sighting of a monitor at the same place, and kept when both are seen together", () => {
  const id = createPlace({ name: "Den", views: [view([1, 0, 0])], things: [{ label: "tv", class: "screen", bearing_deg: 0 }], now });
  recordSighting(id, { views: [], things: [{ label: "monitor", class: "screen", bearing_deg: 6 }] }, later, { offsetDeg: 0 });
  expect(rememberedScreens(id).map((one) => one.thing)).toEqual(["monitor"]);
  recordSighting(id, { views: [], things: [{ label: "monitor", class: "screen", bearing_deg: 6 }, { label: "tv", class: "screen", bearing_deg: 0 }] }, "2026-12-31T14:00:00.000Z", { offsetDeg: 0 });
  expect(rememberedScreens(id).map((one) => one.thing)).toEqual(["tv", "monitor"]);
});
