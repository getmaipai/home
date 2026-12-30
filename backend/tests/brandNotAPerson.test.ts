// PREP-27: a reply ended "Who's Bambu?" after "what bed temp should my Bambu p1s be for printing pla".
// A model code right after a name (P1S, X1C, MK4) is part of a product's name, so nobody is asked about.
import { describe, expect, test } from "bun:test";
import { resolveNames } from "@/lib/unknownNames";
import { classifyTurnSignal } from "@/lib/turnSignal";

const ROSTER = ["Sage", "Bramble"];
const known = { names: ROSTER, resolveEntity: (n: string) => `ent-${n.toLowerCase().padEnd(6, "x")}` };
const asks = (text: string) =>
  resolveNames(text, classifyTurnSignal({ text, roster: ROSTER, ageBand: "adult" }), known, "turn-t")
    .unknown.filter((u) => u.ask)
    .map((u) => u.name);

describe("a brand with a model code is a thing, not a person", () => {
  test("the sentence from the reply", () => {
    expect(asks("what bed temp should my Bambu p1s be for printing pla")).toEqual([]);
  });
  test("other model codes", () => {
    for (const text of ["my Bambu X1C keeps stringing", "is my Prusa MK4 worth upgrading", "can you reset our Bambu P1S?"]) {
      expect([text, asks(text)]).toEqual([text, []]);
    }
  });
  test("an age, a time or a date after a name still leaves the name", () => {
    expect(asks("my Clover 3rd birthday is coming")).toEqual(["Clover"]);
    expect(asks("pick up our Clover 5pm today")).toEqual(["Clover"]);
  });
});
