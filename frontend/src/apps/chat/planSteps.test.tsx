import { expect, test } from "bun:test";
import { planStepList } from "./planStepList";
import { planProgress } from "./planProgress";

test("research plan titles follow the reply lifecycle without pairing to tools", () => {
  const calls = [
    { toolName: "research_plan", label: "Compare the latest studies" },
    { toolName: "research_plan", label: "Summarize the evidence" },
  ];

  expect(planStepList(calls, "running")).toEqual([
    { label: "Compare the latest studies", state: "running" },
    { label: "Summarize the evidence", state: "running" },
  ]);
  expect(planProgress(planStepList(calls, "running"))).toBeNull();
  expect(planProgress(planStepList(calls, "done"))).toBe("2 of 2 done");
  expect(planProgress(planStepList(calls, "failed"))).toBe("0 of 2 done, 2 failed");
});

test("a lone research plan step is displayed", () => {
  expect(planStepList([{ toolName: "research_plan", label: "Research" }], "running")).toEqual([
    { label: "Research", state: "running" },
  ]);
});
