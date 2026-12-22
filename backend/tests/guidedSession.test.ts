// HOME-07 (pure core): a guided session holds "step N of M" across turns. The state is a small JSON value a package can store between turns.
import { describe, expect, test } from "bun:test";
import { startGuided, advance, goBack, stepLabel, parseGuided } from "@/lib/guidedSession";

describe("guided session state", () => {
  test("starts on step 1 of M, not done", () => {
    expect(startGuided(3)).toEqual({ step: 1, total: 3, done: false });
    expect(stepLabel(startGuided(3))).toBe("Step 1 of 3");
  });
  test("advance moves forward one step; past the last step it is done and stays on the last step", () => {
    let s = startGuided(2);
    s = advance(s);
    expect(s).toEqual({ step: 2, total: 2, done: false });
    s = advance(s);
    expect(s).toEqual({ step: 2, total: 2, done: true });
    expect(advance(s)).toEqual(s);
    expect(stepLabel(s)).toBe("Done: 2 of 2 steps");
  });
  test("goBack moves back one step, never before step 1, and reopens a finished session", () => {
    expect(goBack(startGuided(3))).toEqual({ step: 1, total: 3, done: false });
    expect(goBack(advance(advance(startGuided(2))))).toEqual({ step: 2, total: 2, done: false });
    expect(goBack(advance(startGuided(3)))).toEqual({ step: 1, total: 3, done: false });
  });
  test("the total must be a whole number from 1 to 50", () => {
    for (const bad of [0, -1, 1.5, 51, Number.NaN]) expect(() => startGuided(bad)).toThrow(/total/i);
  });
});

describe("parseGuided", () => {
  test("accepts a stored value and returns it", () => {
    expect(parseGuided({ step: 2, total: 5, done: false })).toEqual({ step: 2, total: 5, done: false });
  });
  test("rejects anything out of range or the wrong shape with null, never a crash", () => {
    for (const bad of [null, undefined, "x", 4, {}, { step: 0, total: 3, done: false }, { step: 4, total: 3, done: false }, { step: 1, total: 3 }, { step: "1", total: 3, done: false }, { step: 1, total: 3, done: "no" }]) {
      expect(parseGuided(bad as never), JSON.stringify(bad)).toBeNull();
    }
  });
});
