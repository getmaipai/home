import { beforeEach, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { entities, placeLandmarks, placeViews } from "@/db/schema";
import { addCamera, __setCameraFetchForTests } from "@/lib/perception/cameraSource";
import { createPlace } from "@/lib/placeMemory";
import { __recordWhereSighting, __resetWhereIsForTests, __setWhereIsRecognizeForTests, parseWhereTarget, whereIs } from "@/lib/whereIs";
import { TestClient } from "../../tests/client";
import { resetDb } from "../../tests/reset-db";
import { setHouseholdSettingValue } from "@/lib/settings";
import type { PersonRow } from "@/types";

const now = new Date().toISOString();
const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xd9]);
let adult: PersonRow;
beforeEach(async () => {
  resetDb(); __resetWhereIsForTests(); __setCameraFetchForTests(null);
  const owner = new TestClient();
  await owner.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
  adult = db.select().from((await import("@/db/schema")).people).where(eq((await import("@/db/schema")).people.displayName, "Sage")).get() as PersonRow;
});
const room = (name: string, label: string) => createPlace({ name, views: [], things: [{ label, class: "object", bearing_deg: 0 }], now });
const child = () => ({ ...adult, id: "child", role: "child" } as PersonRow);

test("phase4 memory answers a remembered TV by room, refuses guest detail, and never locates people or pets from landmarks", async () => {
  room("Den", "tv");
  expect(parseWhereTarget("where's the tv")).toBe("tv");
  expect(await whereIs(adult, "tv")).toMatch(/^I last saw the tv in the Den /);
  expect(await whereIs({ ...adult, role: "guest" } as PersonRow, "tv")).toBe("I can't say where that is.");
  room("Hall", "person"); room("Yard", "dog"); room("Kitchen", "cat");
  expect(await whereIs(adult, "person")).toBeNull();
  expect(await whereIs(adult, "dog")).toBeNull();
  expect(await whereIs(adult, "cat")).toBeNull();
});

test("phase4 cameras ask each added camera once, stop at first hit, and gate children", async () => {
  expect(addCamera(adult, "camera.den").ok).toBe(true); expect(addCamera(adult, "camera.hall").ok).toBe(true);
  setHouseholdSettingValue("home.base_url", "http://ha"); setHouseholdSettingValue("home.access_token", "token");
  setHouseholdSettingValue("perception.camera_rooms", JSON.stringify({ "camera.den": "Den", "camera.hall": "Hall" }));
  const asked: string[] = []; let recognized: string[] = [];
  __setCameraFetchForTests(async (url) => { asked.push(url); return new Response(jpeg, { headers: { "content-type": "image/jpeg" } }); });
  __setWhereIsRecognizeForTests(async (request) => { recognized.push(request.context.surface); return { objects: [{ label: "tv", score: .9, box: [.4,.4,.6,.6] }], people: [], vehicles: [], packages: [], carriers: [], narration: "", confidence: .9, tiers: [], withheld: [] } as never; });
  expect(await whereIs(adult, "tv")).toBe("I see the tv in the Den now.");
  expect(asked).toEqual(["http://ha/api/camera_proxy/camera.den"]); expect(recognized).toHaveLength(1);
  asked.length = 0;
  expect(await whereIs(child(), "couch")).toBeNull(); expect(asked).toEqual([]);
});

test("phase4 cameras answer recent dog sightings first, reject stale ones, and persist no sighting", async () => {
  expect(addCamera(adult, "camera.den").ok).toBe(true); setHouseholdSettingValue("home.base_url", "http://ha"); setHouseholdSettingValue("home.access_token", "token"); setHouseholdSettingValue("perception.camera_rooms", JSON.stringify({ "camera.den": "Den" }));
  __setWhereIsRecognizeForTests(async () => ({ objects: [], people: [], vehicles: [], packages: [], carriers: [], narration: "", confidence: .9, tiers: [], withheld: [] }) as never);
  const entitiesBefore = db.select().from(entities).all().length;
  let fetches = 0; __setCameraFetchForTests(async () => { fetches++; return new Response(jpeg, { headers: { "content-type": "image/jpeg" } }); });
  __recordWhereSighting("dog", "camera.den");
  expect(await whereIs(adult, "dog")).toBe("I see the dog in the Den now."); expect(fetches).toBe(0);
  __recordWhereSighting("cat", "camera.den", Date.now() - 601_000);
  expect(await whereIs(adult, "cat")).toBeNull(); expect(fetches).toBe(1);
  expect(db.select().from(entities).all()).toHaveLength(entitiesBefore); // no place/sighting row
  expect(db.select().from(placeLandmarks).all()).toHaveLength(0); expect(db.select().from(placeViews).all()).toHaveLength(0);
});
