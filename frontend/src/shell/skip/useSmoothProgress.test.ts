import { expect, test } from "bun:test";
import { stepCeiling } from "./useSmoothProgress";

test("each step has a ceiling just before its end, so the bar never runs ahead of the real step", () => {
  expect(stepCeiling(3)).toEqual({ ceiling: 24, perSecond: 1 });
  expect(stepCeiling(30)).toEqual({ ceiling: 84, perSecond: 0.17 });
  expect(stepCeiling(90)).toEqual({ ceiling: 99, perSecond: 0.5 });
});
