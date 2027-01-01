import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { FULL_CHECK_BUDGET_SECONDS, MAIN_SUITE_BUDGET_SECONDS, speedLine } from "./speedBudget";

describe("check speed budget (GATE-SPEED-05)", () => {
  test("the budgets are a handful of minutes", () => {
    expect(FULL_CHECK_BUDGET_SECONDS).toBeLessThanOrEqual(300);
    expect(MAIN_SUITE_BUDGET_SECONDS).toBeLessThanOrEqual(600);
  });
  test("a fast history is inside the budget", () => {
    const { line, over } = speedLine([{ scope: "full", exit: 0, seconds: 200 }, { scope: "full", exit: 0, seconds: 240 }], [{ result: "green", seconds: 300 }]);
    expect(over).toBe(false);
    expect(line).not.toContain("OVER BUDGET");
  });
  test("the 2027-01-01 history is flagged, with queue time left out and red runs ignored", () => {
    const runs = [{ scope: "full", exit: 0, seconds: 5000, lock_wait_seconds: 100 }, { scope: "full", exit: 1, seconds: 10 }, { scope: "backend", exit: 0, seconds: 9000 }];
    const { line, over } = speedLine(runs, [{ result: "green", seconds: 728 }, { result: "red", seconds: 5 }]);
    expect(over).toBe(true);
    expect(line).toContain("full check 81.7 min");
    expect(line).toContain("main suite 12.1 min");
    expect(line).toContain("Fix:");
  });
  test("a long queue alone is not a slow check", () => {
    expect(speedLine([{ scope: "full", exit: 0, seconds: 4000, lock_wait_seconds: 3800 }], []).over).toBe(false);
  });
  test("pipeline.sh status prints the line", () => {
    expect(readFileSync(join(import.meta.dir, "..", "pipeline.sh"), "utf8")).toContain("scripts/gate/speedBudget.ts");
  });
});
