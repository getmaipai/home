// PERCEPT-52: which heard lines count, and that an unknown voice writes nothing.
import { beforeEach, expect, test } from "bun:test";
import { noteHeardFact, saysSomethingLasting } from "@/lib/perception/heardFact";
import { resetDb } from "./reset-db";

beforeEach(() => resetDb());

test("only a lasting statement about oneself counts", () => {
  expect(saysSomethingLasting("I work nights at the bakery")).toBe(true);
  expect(saysSomethingLasting("My sister is coming on Fridays")).toBe(true);
  expect(saysSomethingLasting("I like that, what time is it?")).toBe(false);
  expect(saysSomethingLasting("turn the light off")).toBe(false);
  expect(saysSomethingLasting("My name is Sage")).toBe(false);
});

test("a voice nobody enrolled writes nothing", () => {
  const embedding = Array.from({ length: 192 }, (_, i) => (i === 1 ? 1 : 0));
  expect(noteHeardFact({ text: "I work nights at the bakery", embedding, actorId: "person-none", companion: null })).toEqual({ written: false });
});
