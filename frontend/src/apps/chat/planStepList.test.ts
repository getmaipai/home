import { expect, test } from "bun:test";
import { planStepList } from "./planStepList";

test("one step per tool call, in order, with its state", () => {
  expect(planStepList([
    { toolName: "search", result: "ok" },
    { toolName: "add to list", result: "no", isError: true },
    { toolName: "set alarm" },
  ])).toEqual([
    { label: "search", state: "done" },
    { label: "add to list", state: "failed" },
    { label: "set alarm", state: "running" },
  ]);
});

test("a single call is not a plan", () => {
  expect(planStepList([{ toolName: "search", result: "ok" }])).toEqual([]);
  expect(planStepList([])).toEqual([]);
});
