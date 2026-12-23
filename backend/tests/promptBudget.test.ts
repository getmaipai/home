import { describe, expect, test } from "bun:test";
import { SCENARIOS, assembleScenario, measureScenario } from "../src/lib/turnMachine/promptBudget";
import { CONTEXT_ITEM_MODULES, INSTRUCTION_MODULES, PROMPT_BUDGET_TOKENS, PROTECTED_PREFIXES, estimateTokens, selectModules, type Candidate, type PromptIntent, type PromptModule } from "../src/lib/turnMachine/promptModules";
import { SELF_REPORT_RULES } from "../src/lib/selfFacts";

const scenario = (id: string) => SCENARIOS.find((s) => s.id === id)!;
const userText = (id: string) => String(assembleScenario(scenario(id)).messages.at(-1)?.content);
const systemText = (id: string) => String(assembleScenario(scenario(id)).messages[0]?.content);
const ids = (id: string) => assembleScenario(scenario(id)).blocks.map((b) => b.id);

describe("prompt budget per surface (PROMPT-BUDGET-01)", () => {
  test("a plain written greeting stays under 450 tokens and carries no self-report or camera blocks", () => {
    const row = measureScenario(scenario("adult-greeting"));
    expect(row.total).toBeLessThanOrEqual(450);
    expect(userText("adult-greeting")).not.toContain("Self facts");
    expect(userText("adult-greeting")).not.toContain(SELF_REPORT_RULES);
    expect(ids("adult-greeting")).not.toContain("camera-guidance");
  });

  test("every scenario fits its surface budget", () => {
    for (const s of SCENARIOS) {
      const row = measureScenario(s);
      expect(row.total).toBeLessThanOrEqual(PROMPT_BUDGET_TOKENS[s.surfaceClass === "written" ? "written" : "spoken"]);
    }
  });

  test("a spoken confirmation leaves out the camera look, robot health and self facts", () => {
    const text = userText("spoken-confirm");
    expect(text).not.toContain("a person sitting at a wooden table");
    expect(text).not.toContain("battery about");
    expect(text).not.toContain("Self facts");
    expect(text).not.toContain("About the camera look");
  });

  test("a tool turn and a memory question send no self facts", () => {
    for (const id of ["tool-call", "memory-question", "long-conversation"]) expect(userText(id)).not.toContain("Self facts");
  });

  test("'can you see me' on a robot keeps the look, the self facts and both instructions", () => {
    const text = userText("robot-see-me");
    expect(text).toContain("a person sitting at a wooden table");
    expect(text).toContain("Self facts");
    expect(text).toContain(SELF_REPORT_RULES);
    expect(text).toContain("About the camera look above");
  });

  test("a proactive robot greeting may open with what it sees but carries no health or self-facts block", () => {
    const text = userText("proactive");
    expect(text).toContain("a person sitting at a wooden table");
    expect(text).not.toContain("battery about");
    expect(text).not.toContain("Self facts");
  });

  test("the rule paragraph is never sent without the facts block it explains", () => {
    for (const s of SCENARIOS) {
      const text = String(assembleScenario(s).messages.at(-1)?.content);
      if (text.includes(SELF_REPORT_RULES)) expect(text).toContain("Self facts");
    }
  });
});

describe("safety modules are never dropped (PROMPT-BUDGET-01)", () => {
  test("the child topic block and the scene stay on every child and robot scenario", () => {
    expect(systemText("child-chat")).toContain("trusted grown-up");
    for (const id of ["child-chat", "robot-see-me", "spoken-confirm", "proactive"]) expect(userText(id)).toContain("No child is known to be in the room");
  });

  test("no registered module uses a protected id", () => {
    for (const m of [...CONTEXT_ITEM_MODULES, ...INSTRUCTION_MODULES]) for (const prefix of PROTECTED_PREFIXES) expect(m.id.startsWith(prefix)).toBe(false);
  });

  const intent: PromptIntent = { surface: "spoken", robot: true, band: "child", act: "question", text: "hi", visual: false, selfRef: false, health: false };
  const cand = (id: string, text: string, module: Partial<PromptModule>): Candidate => ({ id, text, module: { id, priority: 1, applies: () => true, ...module } });

  test("a protected module is kept when it does not apply and when the budget is zero", () => {
    const result = selectModules([cand("safety-note", "x".repeat(4000), { protectedModule: true, applies: () => false }), cand("extra", "y".repeat(400), {})], intent, 100, 0);
    expect(result.kept.has("safety-note")).toBe(true);
    expect(result.kept.has("extra")).toBe(false);
  });

  test("the budget drops the lowest priority module first", () => {
    const result = selectModules([cand("a", "x".repeat(400), { priority: 10 }), cand("b", "y".repeat(400), { priority: 90 })], intent, 0, 120);
    expect([...result.kept]).toEqual(["b"]);
    expect(estimateTokens("x".repeat(400))).toBe(100);
  });

  test("a dependent module goes with the module it explains", () => {
    const result = selectModules([cand("facts", "x".repeat(40), { applies: () => false }), cand("rules", "y".repeat(40), { dependsOn: "facts" })], intent, 0, 1000);
    expect(result.kept.has("rules")).toBe(false);
  });
});

describe("caption once (ASM-01)", () => {
  test("the camera caption appears once in a robot turn that carries both the look and the self facts", () => {
    const text = userText("robot-see-me");
    expect(text).toContain("Self facts");
    expect(text.split("a lamp on the left").length - 1).toBe(1);
  });
});

describe("spoken tail (ASM-01)", () => {
  test("a spoken robot confirmation has a tail of 300 tokens or less and no remembered facts", () => {
    const row = measureScenario(scenario("spoken-confirm"));
    expect(row.tail).toBeLessThanOrEqual(300);
    expect(userText("spoken-confirm")).not.toContain("oat milk");
  });
  test("a question keeps its remembered facts", () => {
    expect(userText("memory-question")).toContain("birthday");
  });
});
