// PERCEPT-36: the scenario setting. Only what has its abilities and its rules is offered; today that is "be a buddy".
import { expect, test } from "bun:test";
import { BUILT_RULES, offeredScenarios, SCENARIOS, scenarioFor } from "@/lib/perception/scenarios";
import { ROBOT_SCENARIO_SETTINGS_KEYS } from "@/settings/robotScenarioKeys";
import { getRegistry } from "@/lib/settingsRegistry";

const ALL = new Set(SCENARIOS.flatMap((s) => s.abilities));

test("with today's rules only buddy is offered, whatever the robot can do", () => {
  expect(offeredScenarios(ALL, BUILT_RULES).map((s) => s.id)).toEqual(["buddy"]);
});

test("a scenario whose ability is missing is not offered", () => {
  expect(offeredScenarios(new Set(["motion"]), BUILT_RULES)).toEqual([]);
});

test("a scenario whose rule is missing is not offered, and is once the rule exists", () => {
  const away = SCENARIOS.find((s) => s.id === "away_watch")!;
  expect(away.rules).toContain("A5");
  expect(offeredScenarios(ALL, new Set(["I9"])).map((s) => s.id)).not.toContain("away_watch");
  expect(offeredScenarios(ALL, new Set(away.rules)).map((s) => s.id)).toContain("away_watch");
});

test("a stored value that is not offered reads as buddy, in company mode", () => {
  expect(scenarioFor("baby_monitor", ALL, BUILT_RULES)?.id).toBe("buddy");
  expect(scenarioFor(undefined, ALL, BUILT_RULES)?.mode).toBe("company");
});

test("the setting is registered and offers only buddy", () => {
  const key = ROBOT_SCENARIO_SETTINGS_KEYS[0]!;
  expect(key.key).toBe("robot.scenario");
  expect(key.range).toEqual({ options: ["buddy"] });
  expect(key.default).toBe("buddy");
  expect(getRegistry().some((k) => k.key === "robot.scenario")).toBe(true);
});
