// PERCEPT-29 (rules I12, I13): a person met at home is stored as soon as their name is heard. Library only; storage is injected.
import { beforeEach, expect, test } from "bun:test";
import { db } from "@/db";
import { biometricPrints } from "@/db/schema";
import { createMetAtHome, MET_EXPIRY_MS, type MetEntry, type MetStore } from "@/lib/perception/metAtHome";
import { resetDb } from "../reset-db";

const vec = (hot: number) => Array.from({ length: 8 }, (_, i) => (i === hot ? 1 : 0));
const on = { switchOn: true, cameraOn: true, quietHours: false, dontLearnToday: false };
let clock = 1_000_000;
let rows: MetEntry[] = [];
let puts = 0;
const store: MetStore = {
  put: (e) => { puts++; rows = [...rows.filter((r) => r.id !== e.id), e]; return e.id; },
  all: () => rows,
  remove: (id) => { rows = rows.filter((r) => r.id !== id); },
};
const make = () => createMetAtHome(store, () => clock);
const intro = (name = "Juniper", age: "adult" | "child" | "unsure" = "adult", hot = 1) => ({ gates: on, source: "room" as const, name, embedding: vec(hot), age });

beforeEach(() => { resetDb(); rows = []; puts = 0; clock = 1_000_000; });

test("nothing is stored while any gate is closed, or for media, a call, or a child's device", () => {
  const met = make();
  for (const gates of [{ ...on, switchOn: false }, { ...on, cameraOn: false }, { ...on, quietHours: true }, { ...on, dontLearnToday: true }]) {
    expect(met.introduce({ ...intro(), gates })).toBeNull();
  }
  expect(met.introduce({ ...intro(), source: "media" })).toBeNull();
  expect(met.introduce({ ...intro(), source: "call" })).toBeNull();
  expect(puts).toBe(0);
});

test("a name is kept on the spot and hands back its id", () => {
  const met = make();
  const id = met.introduce(intro())!;
  expect(id).toMatch(/^met-/);
  expect(rows).toHaveLength(1);
  expect(rows[0]!.id).toBe(id);
  expect(Object.keys(rows[0]!).sort()).toEqual(["embeddingEncrypted", "id", "lastSeenAt", "name", "subjectKind"]);
  expect(rows[0]!.subjectKind).toBe("met_at_home");
  expect(rows[0]!.embeddingEncrypted).not.toContain("0,1,0");
  expect(met.recognize(vec(1))).toEqual({ name: "Juniper" });
  expect(met.recognize(vec(5))).toBeNull();
  expect(db.select().from(biometricPrints).all()).toEqual([]);
});

test("an empty name stores nothing", () => {
  const met = make();
  expect(met.introduce(intro("   "))).toBeNull();
  expect(puts).toBe(0);
});

test("rename keeps the print, forget drops by name, and a year unseen expires the entry", () => {
  const met = make();
  met.introduce(intro());
  expect(met.list().map((e) => e.name)).toEqual(["Juniper"]);
  expect(met.rename(met.list()[0]!.id, "Samantha")).toBe(true);
  expect(met.list().map((e) => e.name)).toEqual(["Samantha"]);
  expect(met.forget("samantha")).toBe(1);
  expect(rows).toEqual([]);
  met.introduce(intro("Clover", "adult", 2));
  clock += MET_EXPIRY_MS + 1;
  expect(met.recognize(vec(2))).toBeNull();
  expect(rows).toEqual([]);
});