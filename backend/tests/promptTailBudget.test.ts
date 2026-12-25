import { describe, expect, test } from "bun:test";
import { PROMPT_TAIL_BUDGET_TOKENS } from "../src/lib/turnMachine/promptModules";
import { SCENARIOS, assembleScenario } from "../src/lib/turnMachine/promptBudget";

describe("tail budget apart from the cached prefix (COMPANION-PROMPT-01)", () => {
  test("the tail budget is spoken 1100 and written 800", () => {
    expect(PROMPT_TAIL_BUDGET_TOKENS).toEqual({ written: 1100 - 300, spoken: 1100 });
  });
  test("a longer cached prefix never drops a per-turn block", () => {
    const s = SCENARIOS.find((x) => x.id === "robot-see-me")!;
    const base = assembleScenario(s);
    const long = assembleScenario({ ...s, topicBlock: "word ".repeat(6000) });
    expect(long.blocks.filter((b) => b.zone === "turn").map((b) => b.id)).toEqual(base.blocks.filter((b) => b.zone === "turn").map((b) => b.id));
  });
});
