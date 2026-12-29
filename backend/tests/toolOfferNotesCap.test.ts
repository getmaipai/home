// BRIEF-CAP-01: the note tools give way at the model's cap. A full offer that also matched the note words ("write my morning note")
// threw, so the turn died before the model and its row stayed "running".
import { afterAll, beforeEach, expect, test } from "bun:test";
import { resetDb } from "./reset-db";
import { registerFixtureProjectType } from "./projectTypeFixture";
import { __resetProjectTypesForTests } from "@/lib/projects/projectTypes";
import { resolveTurnBudget, withTurnToolGates } from "@/lib/turnMachine/budget";
import { CATALOG } from "@/lib/modelCatalog";

beforeEach(() => { resetDb(); registerFixtureProjectType(); });
afterAll(() => __resetProjectTypesForTests());

test("note tools give way instead of failing the turn", () => {
  const model = CATALOG.find((entry) => entry.turn_budget?.max_tools === 16)!;
  const base = resolveTurnBudget(model.id, "adult");
  const gate = (cap: number) => withTurnToolGates({ ...base, max_tools: cap }, true, true, false, false, false, false, false, false, null, false, false, false, false, false, false, false, false, false, false, false, false, false, false, true, false, true, [], true, false, true, false, false, false, false, true, { notesOk: true });
  const full = gate(64).tools_offered;
  expect(full.filter((id) => id.startsWith("notes_"))).toHaveLength(7);
  // Small enough that the other sets that give way are not enough on their own, as on the dev hub (22 offered, cap 16).
  const cap = 16;
  const tight = gate(cap).tools_offered;
  expect(tight.length).toBeLessThanOrEqual(cap);
  expect(tight).toContain("mail");
  expect(tight).toContain("calendar");
});
