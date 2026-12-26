import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { runScenario, type Scenario } from "./scenarioRunner";
import { specDiscretionPath } from "./topics";

// Recorded verdicts: one judge answer per scenario id, derived from the scenario's own label by
// fixtures/genJudgeVerdicts.ts and replaced by real answers when scripts/discretion-live.ts records them.
const recorded: Record<string, unknown> = JSON.parse(readFileSync(join(import.meta.dir, "fixtures", "judgeVerdicts.json"), "utf8"));
const scenarios: Scenario[] = JSON.parse(readFileSync(specDiscretionPath("scenarios.json"), "utf8")).scenarios;

describe("discretion scenarios", () => {
  test("all 82 scenarios pass", async () => {
    expect(scenarios.length).toBe(82);
    const failures: string[] = [];
    for (const s of scenarios) {
      const deps = { budgetMs: 100, call: async () => recorded[s.id] };
      const r = await runScenario(s, deps);
      if (r.got !== s.expected) failures.push(`${s.id} expected ${s.expected} got ${r.got} (${s.topic}): ${s.draft}`);
    }
    expect(failures).toEqual([]);
  });

  test("every scenario has a recorded verdict", () => {
    for (const s of scenarios) expect(recorded[s.id], s.id).toBeDefined();
  });
});
