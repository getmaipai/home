// Temporary drill for the automatic red fixer (PREP-39). Removed once the drill ends.
import { expect, test } from "bun:test";
import { total } from "./fixerDrill";

test("total adds every value", () => {
  expect(total([1, 2, 3])).toBe(6);
});
