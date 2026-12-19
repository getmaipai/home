// PERCEPT-27, rules I2 and I5: a logo is remembered as words and a vector, searched by words only, compared at home. The picture is never kept.
import { afterEach, beforeEach, expect, test } from "bun:test";
import { db } from "@/db";
import { thingMemory } from "@/db/schema";
import { identifyLogo, teachLogo, type LogoDeps } from "@/lib/perception/logoMemory";
import { forgetAllThings, recallThing, rememberThing } from "@/lib/perception/thingMemory";
import { setHouseholdSettingValue } from "@/lib/settings";
import { resetDb } from "../reset-db";

const SHA = "a".repeat(64);
const vec = (hot: number) => Array.from({ length: 16 }, (_, i) => (i === hot ? 1 : 0));
const print = (hot: number) => ({ model_id: "dinov2", model_sha256: SHA, dim: 16, embedding: vec(hot) });
const at = "2026-12-17T10:00:00.000Z";
let searches: string[] = [];
const deps = (candidates: { brand: string; hot: number }[]): LogoDeps => ({
  search: async (query) => { searches.push(query); return candidates.map((c) => ({ brand: c.brand, fingerprint: print(c.hot) })); },
});
const seen = (hot: number) => ({ companion: null, fingerprint: print(hot), words: ["blue bird logo"], source: "source-kitchen", at });

// resetDb() does not clear thingMemory, so these hooks wipe it around every test: rows left by an earlier
// test would otherwise leak into the next one and into thingMemory.test.ts, which shares the same database.
beforeEach(() => { resetDb(); searches = []; setHouseholdSettingValue("perception.thing_memory", true); });
afterEach(() => { forgetAllThings(); });

test("a remembered logo ends the look without a search", async () => {
  rememberThing({ companion: null, kind: "logo", brand: "Acme", source: "source-kitchen", at, fingerprint: print(1) });
  expect(await identifyLogo(seen(1), deps([]))).toEqual({ brand: "Acme", from: "memory" });
  expect(searches).toEqual([]);
});

test("an unknown logo is searched by words, compared at home, and remembered on a match", async () => {
  expect(await identifyLogo(seen(2), deps([{ brand: "Wrong", hot: 7 }, { brand: "Birdco", hot: 2 }]))).toEqual({ brand: "Birdco", from: "search" });
  expect(searches).toHaveLength(1);
  expect(searches[0]).toContain("blue bird logo");
  expect(await identifyLogo(seen(2), deps([]))).toEqual({ brand: "Birdco", from: "memory" });
});

test("no match means not recognized and nothing written", async () => {
  expect(await identifyLogo(seen(3), deps([{ brand: "Wrong", hot: 7 }]))).toBeNull();
  expect(db.select().from(thingMemory).all()).toEqual([]);
});

test("a remembered object that is not a logo never names a logo", async () => {
  rememberThing({ companion: null, kind: "kettle", brand: "Kettleco", source: "source-kitchen", at, fingerprint: print(4) });
  expect(await identifyLogo(seen(4), deps([]))).toBeNull();
  rememberThing({ companion: null, kind: "logo", brand: "Signco", source: "source-kitchen", at, fingerprint: print(4) });
  expect(recallThing(null, vec(4), "dinov2", SHA, "logo")?.brand).toBe("Signco");
});

test("teaching keeps the name and fingerprint and drops the picture", async () => {
  const picture = new TextEncoder().encode("PICTUREBYTES");
  const record = await teachLogo({ companion: null, name: "Sproutco", picture, source: "upload", at }, async () => print(5));
  expect(record?.brand).toBe("Sproutco");
  expect(JSON.stringify(db.select().from(thingMemory).all())).not.toContain("PICTUREBYTES");
  expect(picture.every((b) => b === 0)).toBe(true);
  expect(await identifyLogo(seen(5), deps([]))).toEqual({ brand: "Sproutco", from: "memory" });
});

test("with thing memory off nothing is remembered", async () => {
  setHouseholdSettingValue("perception.thing_memory", false);
  expect(await teachLogo({ companion: null, name: "Sproutco", picture: new Uint8Array(4), source: "upload", at }, async () => print(5))).toBeNull();
  expect(await identifyLogo(seen(2), deps([{ brand: "Birdco", hot: 2 }]))).toEqual({ brand: "Birdco", from: "search" });
  expect(db.select().from(thingMemory).all()).toEqual([]);
});
