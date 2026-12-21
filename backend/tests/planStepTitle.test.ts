import { expect, test } from "bun:test";
import { planStepTitle } from "@/lib/planStepTitle";

test("a step title is one short plain line", () => {
  expect(planStepTitle("  Look up\nthe   opening hours ")).toBe("Look up the opening hours");
  expect(planStepTitle("a".repeat(100))).toBe("a".repeat(79) + "…");
  expect(planStepTitle("   ")).toBeNull();
});
