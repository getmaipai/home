import { describe, expect, test } from "bun:test";
import type { FaceAttributes } from "@maipai/spec/gen/ts/face-attributes.js";
import {
  attributesFor,
  forgetAttributes,
  noteAttributes,
  possibleMinor,
  __resetPersonAttributesForTests,
} from "../../src/lib/perception/personAttributes.js";

type Face = FaceAttributes["faces"][number];

function face(over: Partial<Face> & { years?: number | null }): Face {
  return {
    box: [0, 0, 100, 100],
    face_px: 100,
    quality: "ok",
    age: over.years == null ? null : { years: over.years, low: over.years - 3, high: over.years + 3 },
    gender: null,
    race: null,
    expression: null,
    ...over,
    age: over.age !== undefined ? over.age : over.years == null ? null : { years: over.years, low: over.years - 3, high: over.years + 3 },
  } as Face;
}
const man = (c: number) => ({ label: "man", confidence: c }) as Face["gender"];
const woman = (c: number) => ({ label: "woman", confidence: c }) as Face["gender"];
const happy = (c: number) => ({ label: "happy", confidence: c }) as Face["expression"];

const D = "dev1";

describe("personAttributes (HUM-53)", () => {
  test("one sample gives nulls for age, gender and race", () => {
    __resetPersonAttributesForTests();
    noteAttributes(D, [{ key: "p1", attrs: face({ years: 40, gender: man(0.95) as never }) }], 0);
    const got = attributesFor(D, 1_000)["p1"]!;
    expect(got.age).toBeNull();
    expect(got.gender).toBeNull();
  });

  test("age is the median of years weighted by face size", () => {
    __resetPersonAttributesForTests();
    noteAttributes(D, [{ key: "p1", attrs: face({ years: 30, face_px: 20 }) }], 0);
    noteAttributes(D, [{ key: "p1", attrs: face({ years: 50, face_px: 200 }) }], 1_000);
    noteAttributes(D, [{ key: "p1", attrs: face({ years: 52, face_px: 200 }) }], 2_000);
    expect(attributesFor(D, 3_000)["p1"]!.age).toBe(50);
  });

  test("gender needs 70 percent of the confidence on one label and a mean above 0.8", () => {
    __resetPersonAttributesForTests();
    for (let i = 0; i < 3; i += 1) noteAttributes(D, [{ key: "p1", attrs: face({ gender: man(0.9) as never }) }], i * 1000);
    expect(attributesFor(D, 4_000)["p1"]!.gender).toBe("man");

    __resetPersonAttributesForTests();
    noteAttributes(D, [{ key: "p2", attrs: face({ gender: man(0.9) as never }) }], 0);
    noteAttributes(D, [{ key: "p2", attrs: face({ gender: man(0.9) as never }) }], 1000);
    noteAttributes(D, [{ key: "p2", attrs: face({ gender: woman(0.9) as never }) }], 2000);
    noteAttributes(D, [{ key: "p2", attrs: face({ gender: woman(0.9) as never }) }], 3000);
    noteAttributes(D, [{ key: "p2", attrs: face({ gender: man(0.9) as never }) }], 4000);
    // 3 of 5 is a 60/40 split: no answer
    expect(attributesFor(D, 5_000)["p2"]!.gender).toBeNull();

    __resetPersonAttributesForTests();
    noteAttributes(D, [{ key: "p3", attrs: face({ gender: man(0.7) as never }) }], 0);
    noteAttributes(D, [{ key: "p3", attrs: face({ gender: man(0.7) as never }) }], 1000);
    expect(attributesFor(D, 2_000)["p3"]!.gender).toBeNull(); // mean confidence under the floor
  });

  test("expression comes from the newest sample when it is at least 0.6 sure", () => {
    __resetPersonAttributesForTests();
    noteAttributes(D, [{ key: "p1", attrs: face({ expression: happy(0.9) as never }) }], 0);
    noteAttributes(D, [{ key: "p1", attrs: face({ expression: happy(0.5) as never }) }], 1000);
    expect(attributesFor(D, 2_000)["p1"]!.expression).toBeNull();
    noteAttributes(D, [{ key: "p1", attrs: face({ expression: happy(0.7) as never }) }], 2000);
    expect(attributesFor(D, 3_000)["p1"]!.expression).toBe("happy");
  });

  test("nothing lives past 90 seconds, and forgetting a device clears it", () => {
    __resetPersonAttributesForTests();
    noteAttributes(D, [{ key: "p1", attrs: face({ years: 40 }) }], 0);
    noteAttributes(D, [{ key: "p1", attrs: face({ years: 40 }) }], 1000);
    expect(attributesFor(D, 89_000)["p1"]!.age).toBe(40);
    expect(attributesFor(D, 92_000)["p1"]).toBeUndefined();
    noteAttributes(D, [{ key: "p1", attrs: face({ years: 40 }) }], 100_000);
    forgetAttributes(D);
    expect(attributesFor(D, 100_500)).toEqual({});
  });

  test("possibleMinor: an unknown face under 25, or ok samples with no age; never a named person", () => {
    __resetPersonAttributesForTests();
    noteAttributes(D, [{ key: "unknown:1", attrs: face({ years: 12 }) }], 0);
    expect(possibleMinor(D, 500)).toBe(true);

    __resetPersonAttributesForTests();
    noteAttributes(D, [{ key: "unknown:1", attrs: face({ years: 40 }) }], 0);
    expect(possibleMinor(D, 500)).toBe(false);

    __resetPersonAttributesForTests();
    noteAttributes(D, [{ key: "unknown:2", attrs: face({ years: null }) }], 0);
    noteAttributes(D, [{ key: "unknown:2", attrs: face({ years: null }) }], 1000);
    expect(possibleMinor(D, 2_000)).toBe(true);

    __resetPersonAttributesForTests();
    noteAttributes(D, [{ key: "sage", attrs: face({ years: 9 }) }], 0);
    expect(possibleMinor(D, 500)).toBe(false);
  });
});
