import { expect, test } from "bun:test";
import { pausedWhen } from "./pausedWhen";

test("a paused repeating schedule still says which days", () => {
  expect(pausedWhen("18:00", [7])).toBe("Sun, 6:00 PM");
  expect(pausedWhen("07:30", [1, 2, 3, 4, 5])).toBe("Mon, Tue, Wed, Thu, Fri, 7:30 AM");
  expect(pausedWhen("07:30", [1, 2, 3, 4, 5, 6, 7])).toBe("Every day, 7:30 AM");
  expect(pausedWhen("07:30", null)).toBe("7:30 AM");
});
