// PERCEPT-51 (rules I12, I13): name an unnamed person from speech, correct it, forget them. Library only; nothing is kept without a yes.
import { beforeEach, expect, test } from "bun:test";
import { createMetAtHome, type MetEntry, type MetStore } from "@/lib/perception/metAtHome";
import { createNaming, parseNaming } from "@/lib/perception/naming";
import { resetDb } from "../reset-db";

const vec = (hot: number) => Array.from({ length: 8 }, (_, i) => (i === hot ? 1 : 0));
const gates = { switchOn: true, cameraOn: true, quietHours: false, dontLearnToday: false };
const self = { from: "self" as const, personId: "person-sam" };
let rows: MetEntry[] = [];
const store: MetStore = { put: (e) => { rows = [...rows.filter((r) => r.id !== e.id), e]; }, all: () => rows, remove: (id) => { rows = rows.filter((r) => r.id !== id); } };
const make = () => createNaming(createMetAtHome(store, () => 1000));
const seen = { gates, source: "room" as const, embedding: vec(1), age: "adult" as const };

beforeEach(() => { resetDb(); rows = []; });

test("only clear naming, correction and forget lines are read", () => {
  expect(parseNaming("This is Sam.")).toEqual({ kind: "name", name: "Sam" });
  expect(parseNaming("Hey Reachy, this is my friend Sam")).toEqual({ kind: "name", name: "Sam" });
  expect(parseNaming("No, her name is Samantha")).toEqual({ kind: "correct", name: "Samantha" });
  expect(parseNaming("Actually that's Samuel")).toEqual({ kind: "correct", name: "Samuel" });
  expect(parseNaming("forget me")).toEqual({ kind: "forget" });
  for (const line of ["this is delicious", "this is the kitchen", "that's great", "is this Sam?", "forget it", "this is Sam's dog", "my dog's name is Rex", "this is Big Ben", "that's Great", "this is not Sam"]) expect(parseNaming(line)).toBeNull();
});

test("a name is asked about and kept only after a yes", () => {
  const naming = make();
  const step = naming.hear("This is Sam", seen)!;
  expect(step).toMatchObject({ kind: "ask", name: "Sam" });
  expect(rows).toEqual([]);
  expect(naming.reply("yes", self)).toBe(true);
  expect(naming.recognize(vec(1))).toEqual({ name: "Sam" });
});

test("a no keeps nothing", () => {
  const naming = make();
  naming.hear("This is Sam", seen);
  expect(naming.reply("no", self)).toBe(false);
  expect(rows).toEqual([]);
});

test("a correction wins, before the yes and after it", () => {
  const naming = make();
  naming.hear("This is Sam", seen);
  expect(naming.hear("No, her name is Samantha", seen)).toMatchObject({ kind: "ask", name: "Samantha" });
  expect(naming.reply("yes", self)).toBe(true);
  expect(rows.map((r) => r.name)).toEqual(["Samantha"]);
  expect(naming.hear("Actually that's Samuel", seen)).toEqual({ kind: "renamed", name: "Samuel" });
  expect(rows.map((r) => r.name)).toEqual(["Samuel"]);
});

test("a correction about nobody known changes nothing", () => {
  const naming = make();
  expect(naming.hear("Actually that's Samuel", seen)).toBeNull();
  expect(rows).toEqual([]);
});

test("forget me removes the person in front, and only them", () => {
  const naming = make();
  naming.hear("This is Sam", seen); naming.reply("yes", self);
  naming.hear("This is Riff", { ...seen, embedding: vec(2) }); naming.reply("yes", { from: "self", personId: "person-riff" });
  expect(naming.hear("forget me", seen)).toEqual({ kind: "forgotten" });
  expect(rows.map((r) => r.name)).toEqual(["Riff"]);
  expect(naming.recognize(vec(1))).toBeNull();
});

test("a television never renames or forgets anyone, and nothing is claimed forgotten that was not held", () => {
  const naming = make();
  expect(naming.hear("forget me", seen)).toBeNull();
  naming.hear("This is Sam", seen); naming.reply("yes", self);
  expect(naming.hear("forget me", { ...seen, source: "media" as never })).toBeNull();
  expect(naming.hear("Actually that's Samuel", { ...seen, source: "media" as never })).toBeNull();
  expect(rows.map((r) => r.name)).toEqual(["Sam"]);
});
