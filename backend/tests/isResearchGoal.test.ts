import { expect, test } from "bun:test";
import { isResearchGoal } from "@/lib/isResearchGoal";

test("asks for a researched report are recognised, chores are not", () => {
  for (const goal of ["Research the best way to insulate an attic", "look into heat pumps for a small house", "Write me a report on school lunch options", "Find out everything about composting"]) expect(isResearchGoal(goal)).toBe(true);
  for (const goal of ["Call the dentist", "Buy a kettle", "Remind me about the report", "", "find my keys"]) expect(isResearchGoal(goal)).toBe(false);
});
