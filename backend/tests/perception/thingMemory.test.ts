// PERCEPT-19, rules I2 and I4: things are remembered encrypted, an admin can see and forget them, and no label reaches a log.
import { beforeEach, expect, spyOn, test } from "bun:test";
import { db } from "@/db";
import { thingMemory } from "@/db/schema";
import { forgetAllThings, forgetThing, listThings, recallThing, rememberThing, THING_MATCH_THRESHOLD } from "@/lib/perception/thingMemory";
import { setHouseholdSettingValue } from "@/lib/settings";
import { TestClient } from "../client";
import { resetDb } from "../reset-db";

const vec = (hot: number) => Array.from({ length: 16 }, (_, i) => (i === hot ? 1 : 0));
const input = (kind: string, hot: number) => ({ companion: null as string | null, kind, brand: "Acme", model: null, source: "source-kitchen", at: "2026-12-17T10:00:00.000Z", fingerprint: { model_id: "dinov2", model_sha256: "a".repeat(64), dim: 16, embedding: vec(hot) } });

beforeEach(() => { resetDb(); });

test("off until an admin turns it on", () => {
  expect(rememberThing(input("zanzibar kettle", 1))).toBeNull();
  expect(recallThing(null, vec(1), "dinov2", "a".repeat(64))).toBeNull();
  expect(db.select().from(thingMemory).all()).toEqual([]);
});

test("a thing is stored encrypted, recalled by a close vector from the same model only, and forgotten for good", () => {
  setHouseholdSettingValue("perception.thing_memory", true);
  const written: string[] = [];
  const spies = (["log", "info", "warn", "error", "debug"] as const).map((level) => spyOn(console, level).mockImplementation((...args: unknown[]) => { written.push(args.map(String).join(" ")); }));
  const kettle = rememberThing(input("zanzibar kettle", 1))!;
  rememberThing(input("router", 2));
  const row = db.select().from(thingMemory).all();
  expect(row).toHaveLength(2);
  expect(JSON.stringify(row)).not.toContain("zanzibar");
  expect(JSON.stringify(row)).not.toContain("Acme");
  expect(recallThing(null, vec(1), "dinov2", "a".repeat(64))?.kind).toBe("zanzibar kettle");
  expect(recallThing(null, vec(9), "dinov2", "a".repeat(64))).toBeNull();
  expect(recallThing(null, vec(1), "dinov2", "b".repeat(64))).toBeNull();
  expect(listThings().map((t) => t.kind).sort()).toEqual(["router", "zanzibar kettle"]);
  expect(listThings()[0]!.fingerprint).toBeNull();
  expect(forgetThing(kettle.id)).toBe(true);
  expect(forgetThing(kettle.id)).toBe(false);
  expect(recallThing(null, vec(1), "dinov2", "a".repeat(64))).toBeNull();
  forgetAllThings();
  expect(db.select().from(thingMemory).all()).toEqual([]);
  expect(written.join("\n")).not.toContain("zanzibar");
  spies.forEach((spy) => spy.mockRestore());
  expect(THING_MATCH_THRESHOLD).toBeGreaterThanOrEqual(0.8);
});

test("only an owner or admin can see and forget them over the API", async () => {
  setHouseholdSettingValue("perception.thing_memory", true);
  const owner = new TestClient();
  expect((await owner.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" })).status).toBe(201);
  const adult = (await (await owner.post("/api/people", { displayName: "Marlow", role: "adult", secret: "adultpin1" })).json()) as { id: string };
  const other = new TestClient();
  expect((await other.post("/api/auth/verify-secret", { personId: adult.id, secret: "adultpin1" })).status).toBe(200);
  const kettle = rememberThing(input("kettle", 1))!;
  expect((await other.get("/api/perception/things")).status).toBe(403);
  expect((await other.delete(`/api/perception/things/${kettle.id}`)).status).toBe(403);
  const list = (await (await owner.get("/api/perception/things")).json()) as { things: Array<{ id: string; kind: string }> };
  expect(list.things.map((t) => t.id)).toEqual([kettle.id]);
  expect(JSON.stringify(list)).not.toContain("embedding");
  expect((await owner.delete(`/api/perception/things/${kettle.id}`)).status).toBe(200);
  expect((await owner.delete(`/api/perception/things/${kettle.id}`)).status).toBe(404);
  rememberThing(input("router", 2));
  expect((await other.delete("/api/perception/things")).status).toBe(403);
  expect((await owner.delete("/api/perception/things")).status).toBe(200);
  expect(listThings()).toEqual([]);
});

test("a vector that does not match its own length is not stored", () => {
  setHouseholdSettingValue("perception.thing_memory", true);
  const short = input("mug", 1);
  expect(rememberThing({ ...short, fingerprint: { ...short.fingerprint, dim: 768 } })).toBeNull();
  expect(listThings()).toEqual([]);
});

test("matching thing fingerprints update the same companion and kind record without duplicate facts", () => {
  setHouseholdSettingValue("perception.thing_memory", true);
  const first = rememberThing({ ...input("laptop", 1), companion: "sage", brand: null, facts: ["aluminum case"] })!;
  const updated = rememberThing({ ...input("laptop", 1), companion: "sage", brand: "Apple", model: "MacBook Air", facts: ["aluminum case", "13 inch display"] })!;
  expect(updated.id).toBe(first.id);
  expect(listThings()).toHaveLength(1);
  expect(updated).toMatchObject({ brand: "Apple", model: "MacBook Air" });
  expect(updated.facts.map((fact) => fact.text)).toEqual(["aluminum case", "13 inch display"]);
  const other = rememberThing({ ...input("laptop", 1), companion: "nova", brand: "Other" })!;
  expect(other.id).not.toBe(first.id);
  expect(listThings()).toHaveLength(2);
  expect(listThings().find((row) => row.id === first.id)?.brand).toBe("Apple");
});
