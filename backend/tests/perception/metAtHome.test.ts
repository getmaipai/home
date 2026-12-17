// PERCEPT-29 (rules I12, I13): a person met at home is kept only after a clear yes. Library only; storage is injected.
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
  put: (e) => { puts++; rows = [...rows.filter((r) => r.id !== e.id), e]; },
  all: () => rows,
  remove: (id) => { rows = rows.filter((r) => r.id !== id); },
};
const make = () => createMetAtHome(store, () => clock);
const intro = (name = "Juniper", age: "adult" | "child" | "unsure" = "adult", hot = 1) => ({ gates: on, source: "room" as const, name, embedding: vec(hot), age });
const self = { from: "self" as const, personId: "person-juniper" };

beforeEach(() => { resetDb(); rows = []; puts = 0; clock = 1_000_000; });

test("nothing is asked or stored while any gate is closed, or for media, a call, or a child's device", () => {
  const met = make();
  for (const gates of [{ ...on, switchOn: false }, { ...on, cameraOn: false }, { ...on, quietHours: true }, { ...on, dontLearnToday: true }]) {
    expect(met.introduce({ ...intro(), gates })).toBeNull();
  }
  expect(met.introduce({ ...intro(), source: "media" })).toBeNull();
  expect(met.introduce({ ...intro(), source: "call" })).toBeNull();
  expect(puts).toBe(0);
});

test("nothing is stored before a clear yes, and no, silence or unclear drop it for the visit", () => {
  for (const reply of ["no", "silence", "unclear"] as const) {
    const met = make();
    const pending = met.introduce(intro())!;
    expect(puts).toBe(0);
    expect(met.answer(pending, reply, self)).toBe(false);
    expect(met.answer(pending, "yes", self)).toBe(false);
    expect(met.introduce(intro())).toBeNull();
    expect(puts).toBe(0);
  }
});

test("a yes keeps only an encrypted print, the name, who consented and times", () => {
  const met = make();
  expect(met.answer(met.introduce(intro())!, "yes", self)).toBe(true);
  expect(rows).toHaveLength(1);
  expect(Object.keys(rows[0]!).sort()).toEqual(["consentAt", "consentedBy", "embeddingEncrypted", "id", "lastSeenAt", "name", "subjectKind"]);
  expect(rows[0]!.subjectKind).toBe("met_at_home");
  expect(rows[0]!.embeddingEncrypted).not.toContain("0,1,0");
  expect(met.recognize(vec(1))).toEqual({ name: "Juniper" });
  expect(met.recognize(vec(5))).toBeNull();
  expect(db.select().from(biometricPrints).all()).toEqual([]);
});

test("a child or unsure age needs a verified own parent", () => {
  for (const age of ["child", "unsure"] as const) {
    for (const consenter of [self, { from: "child" as const, personId: "person-juniper" }, { from: "parent" as const, personId: "person-x", verifiedOwnParent: false }]) {
      const met = make();
      expect(met.answer(met.introduce(intro("Nova", age))!, "yes", consenter)).toBe(false);
    }
  }
  for (const consenter of [{ from: "child" as const, personId: "person-nova" }, { from: "parent" as const, personId: "person-x", verifiedOwnParent: true }]) {
    const grown = make();
    expect(grown.answer(grown.introduce(intro())!, "yes", consenter)).toBe(false);
  }
  expect(puts).toBe(0);
  const met = make();
  expect(met.answer(met.introduce(intro("Nova", "child"))!, "yes", { from: "parent", personId: "person-sage", verifiedOwnParent: true })).toBe(true);
});

test("forget removes it, a year unseen expires it, and a restart drops what was pending", () => {
  const met = make();
  expect(met.answer(met.introduce(intro())!, "yes", self)).toBe(true);
  expect(met.list().map((e) => e.name)).toEqual(["Juniper"]);
  expect(met.forget("juniper")).toBe(1);
  expect(rows).toEqual([]);
  expect(met.answer(met.introduce(intro("Clover", "adult", 2))!, "yes", self)).toBe(true);
  clock += MET_EXPIRY_MS + 1;
  expect(met.recognize(vec(2))).toBeNull();
  expect(rows).toEqual([]);
  const pending = make().introduce(intro("Raven", "adult", 3))!;
  expect(make().answer(pending, "yes", self)).toBe(false);
});
