// CODE-13 (pure parts): the rules an unattended coding run follows. Each cycle is edit then test. A run stops as BLOCKED after
// three failed cycles in a row, commits once per successful step on its own branch, and never pushes.
import { describe, expect, test } from "bun:test";
import { nextAction, branchNameFor, commitMessageFor, isPushCommand } from "@/lib/codingUnattended";

describe("nextAction", () => {
  test("keeps going while the last three cycles are not all failures", () => {
    expect(nextAction([])).toEqual({ kind: "continue" });
    expect(nextAction([{ passed: false }, { passed: false }])).toEqual({ kind: "continue" });
    expect(nextAction([{ passed: false }, { passed: false }, { passed: true }])).toEqual({ kind: "continue" });
  });
  test("three failed cycles in a row is BLOCKED, with how many and a plain reason", () => {
    const action = nextAction([{ passed: true }, { passed: false }, { passed: false }, { passed: false }]);
    expect(action.kind).toBe("blocked");
    if (action.kind === "blocked") { expect(action.failedCycles).toBe(3); expect(action.reason).toContain("3"); }
  });
  test("only the trailing run of failures counts", () => {
    expect(nextAction([{ passed: false }, { passed: false }, { passed: false }, { passed: true }, { passed: false }]).kind).toBe("continue");
  });
});

describe("branchNameFor and commitMessageFor", () => {
  test("the branch is code/unattended-<slug> from the task, lowercase, dashes, at most 50 characters", () => {
    expect(branchNameFor("Fix the thermostat bug!!", "ab12cd")).toBe("code/unattended-fix-the-thermostat-bug-ab12cd");
    expect(branchNameFor("x".repeat(200), "ab12cd").length).toBeLessThanOrEqual(50);
    expect(branchNameFor("   ", "ab12cd")).toBe("code/unattended-ab12cd");
  });
  test("one commit message per step: 'step N: summary', summary cut to 72 characters, one line", () => {
    expect(commitMessageFor(2, "Corrected spelling\nin answer.ts")).toBe("step 2: Corrected spelling in answer.ts");
    expect(commitMessageFor(1, "y".repeat(200)).length).toBeLessThanOrEqual("step 1: ".length + 72);
  });
});

describe("isPushCommand", () => {
  test("every git push form is refused, however it is spelled", () => {
    for (const argv of [["git", "push"], ["git", "push", "origin", "main"], ["git", "-C", "/w", "push", "--force"], ["git", "-c", "x=y", "push"], ["sh", "-c", "git push origin HEAD"], ["bash", "-lc", "cd /w && git  push"]]) {
      expect(isPushCommand(argv), argv.join(" ")).toBe(true);
    }
  });
  test("other git and shell commands are allowed", () => {
    for (const argv of [["git", "commit", "-m", "step 1: x"], ["git", "status"], ["git", "log", "--oneline"], ["bun", "run", "test"], ["sh", "-c", "echo pushing forward"]]) {
      expect(isPushCommand(argv), argv.join(" ")).toBe(false);
    }
  });
});
