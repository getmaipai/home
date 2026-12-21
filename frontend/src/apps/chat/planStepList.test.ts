import { expect, test } from "bun:test";
import { planStepList } from "./planStepList";

test("short turns have no plan", () => {
  expect(planStepList([
    { toolName: "search", result: "ok" },
    { toolName: "add to list", result: "no", isError: true },
  ])).toEqual([]);
});

test("a single call is not a plan", () => {
  expect(planStepList([{ toolName: "search", result: "ok" }])).toEqual([]);
  expect(planStepList([])).toEqual([]);
});
