import { expect, test } from "bun:test";
import { refusalFor } from "@/lib/projects/steps";
import type { PlanStep } from "@/lib/projects/types";

const step = (tool: string): PlanStep => ({ id: "look", kind: "tool", needs: [], params: { tool, args: {} } });

test("a project may look things up", () => {
  expect(refusalFor([step("weather")])).toBeNull();
});

test("a project step never runs a tool that changes something", () => {
  for (const tool of ["mail", "house", "lock-doors", "calendar"]) expect(refusalFor([step(tool)])).toContain("is not a lookup tool");
});
