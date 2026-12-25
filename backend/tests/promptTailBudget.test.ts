import { beforeEach, describe, expect, test } from "bun:test";
import { setHouseholdSettingValue } from "../src/lib/settings";
import { resetDb } from "./reset-db";

beforeEach(() => resetDb());
import { PROMPT_TAIL_BUDGET_TOKENS } from "../src/lib/turnMachine/promptModules";
import { SCENARIOS, assembleScenario } from "../src/lib/turnMachine/promptBudget";

describe("tail budget apart from the cached prefix (COMPANION-PROMPT-01)", () => {
  test("the tail budget is spoken 1100 and written 800", () => {
    expect(PROMPT_TAIL_BUDGET_TOKENS).toEqual({ written: 1100 - 300, spoken: 1100 });
  });
  test("a longer cached prefix never drops a per-turn block", () => {
    setHouseholdSettingValue("chat.companion_prompt", true);
    const s = SCENARIOS.find((x) => x.id === "robot-see-me")!;
    const base = assembleScenario(s);
    const long = assembleScenario({ ...s, topicBlock: "word ".repeat(6000) });
    expect(long.blocks.filter((b) => b.zone === "turn").map((b) => b.id)).toEqual(base.blocks.filter((b) => b.zone === "turn").map((b) => b.id));
  });
});

import { PROMPT_BUDGET_TOKENS_LEGACY, promptBudgetFor } from "../src/lib/turnMachine/promptModules";
describe("the old whole-prompt budget stays the default (COMPANION-PROMPT-01)", () => {
  test("off: the prefix counts and the budget is 1500 written, 1700 spoken, as at 8fad0d9", () => {
    expect(PROMPT_BUDGET_TOKENS_LEGACY).toEqual({ written: 1500, spoken: 1700 });
    expect(promptBudgetFor("spoken", 775, false)).toEqual({ budget: 1700, systemTokens: 775 });
    expect(promptBudgetFor("written", 90, false)).toEqual({ budget: 1500, systemTokens: 90 });
  });
  test("on: the prefix does not count and the tail has its own budget", () => {
    expect(promptBudgetFor("spoken", 1500, true)).toEqual({ budget: 1100, systemTokens: 0 });
  });
});
