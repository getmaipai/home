import { expect, test } from "bun:test";
import { planSteps } from "@/lib/planSteps";

test("a short plan from the model's lines is bounded and clean", () => {
  expect(planSteps("1. Find the school calendar\n2) Read the dates\n- Make a list\n\n* Tell me", 6)).toEqual(["Find the school calendar", "Read the dates", "Make a list", "Tell me"]);
  expect(planSteps("a\nb\nc\nd", 2)).toEqual(["a", "b"]);
  expect(planSteps("1. same\n2. Same", 6)).toEqual(["same"]);
  expect(planSteps("  \n", 6)).toEqual([]);
  expect(planSteps("2026 budget review", 6)).toEqual(["2026 budget review"]);
});
