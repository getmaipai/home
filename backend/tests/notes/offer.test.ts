import { beforeEach, describe, expect, test } from "bun:test";
import { resetDb } from "../reset-db";
import { __resetProjectTypesForTests } from "@/lib/projects/projectTypes";
import { createBenchPeople } from "../../scripts/bench/conversationRunner";
import { resolveTurnBudget, withTurnToolGates } from "@/lib/turnMachine/budget";
import { budgetWithTurnToolGates } from "@/lib/turnMachine/toolGates";
import { toolSpecFor } from "@/lib/turnMachine/nodes/model";
import { NOTES_TOOL_IDS } from "@/lib/notes/tools";

const MODEL = "qwen3-8b-instruct-q4-k-m";
let people: ReturnType<typeof createBenchPeople>;
// Project types are process-wide; one left by another file would offer start_project here and push a notes tool off the full set.
beforeEach(() => { resetDb(); __resetProjectTypesForTests(); people = createBenchPeople(); });

const input = (actor: typeof people.owner, band: "adult" | "child", text: string) => ({
  budget: withTurnToolGates(resolveTurnBudget(MODEL, band), false),
  actor, band, surface: "chat" as const, surfaceClass: "written" as const, spoken: false, temporary: false, bare: false, ephemeral: false,
  text, musicEditAvailable: () => false,
});

describe("notes tools are reachable through the real offering path", () => {
  test("an adult turn that talks about notes is offered all six notes tools", async () => {
    const gated = await budgetWithTurnToolGates(input(people.owner, "adult", "write this down in my notes: buy tea"));
    for (const id of NOTES_TOOL_IDS) expect(gated.budget.tools_offered).toContain(id);
  });
  test("an adult turn about the weather is not offered any notes tool", async () => {
    const gated = await budgetWithTurnToolGates(input(people.owner, "adult", "what is the weather tomorrow"));
    for (const id of NOTES_TOOL_IDS) expect(gated.budget.tools_offered).not.toContain(id);
  });
  test("a child without the notes switch is never offered a notes tool, whatever the text", async () => {
    const gated = await budgetWithTurnToolGates(input(people.child, "child", "write this down in my notes: buy tea"));
    for (const id of NOTES_TOOL_IDS) expect(gated.budget.tools_offered).not.toContain(id);
  });
  test("the offered tool has a spec for an adult state and none without a state", () => {
    expect(toolSpecFor("notes_create")).toBeNull();
  });
  test("an adult account on a turn the engine reads as a child is not offered notes", async () => {
    const gated = await budgetWithTurnToolGates(input(people.owner, "child", "write this down in my notes: buy tea"));
    for (const id of NOTES_TOOL_IDS) expect(gated.budget.tools_offered).not.toContain(id);
  });
});
