import { expect, test } from "bun:test";
import { planProgress } from "./planProgress";

test("how far a plan has got", () => {
  expect(planProgress([])).toBeNull();
  expect(planProgress([{ state: "done" }, { state: "running" }, { state: "running" }])).toBe("1 of 3 done");
  expect(planProgress([{ state: "done" }, { state: "failed" }])).toBe("1 of 2 done, 1 failed");
});
