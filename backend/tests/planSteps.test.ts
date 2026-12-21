import { expect, test } from "bun:test";
import { planStepsFrom } from "@/lib/planStepsFrom";

test("tool calls become plan steps", () => {
  expect(planStepsFrom([{ label: "Search", state: "ok" }, { label: " ", state: "running" }, { label: "Read page", state: "error" }])).toEqual([{ title: "Search", state: "done" }, { title: "Read page", state: "failed" }]);
  expect(planStepsFrom([])).toEqual([]);
});
