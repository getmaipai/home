import { describe, expect, test } from "bun:test";
import { codeAgentFixtures, mergeLiveAgents, pickLabel } from "./composerPick";

const ready = (models: string[], efforts: string[]) => ({ state: "ready" as const, line: null, models: models.map((id) => ({ id, name: id.toUpperCase() })), efforts: efforts.map((id) => ({ id, name: id })), current: { model: models[0]!, effort: efforts[0]! }, limits: null });
const by = (id: string, list: ReturnType<typeof mergeLiveAgents>) => list.find((a) => a.id === id);

describe("S1 pass 2: picker lists come from the programs", () => {
  test("Codex lists replace the fixture; the Claude API is not offered until its key answers", () => {
    const list = mergeLiveAgents(codeAgentFixtures(), { codex: ready(["m1", "m2"], ["low", "high"]) });
    expect(by("codex", list)!.models.map((m) => m.value)).toEqual(["m1", "m2"]);
    expect(by("codex", list)!.models[0]!.label).toBe("M1");
    expect(by("codex", list)!.efforts).toEqual(["low", "high"]);
    expect(by("codex", list)!.defaultModel).toBe("m1");
    expect(by("claude-api", list)!.confirmed).toBeUndefined();
    const keyed = mergeLiveAgents(codeAgentFixtures(), { "claude-api": ready(["claude-x"], ["low"]) });
    expect(by("claude-api", keyed)).toMatchObject({ confirmed: true, ready: true, defaultModel: "claude-x" });
  });
  test("a state other than ready shows the line and no lists", () => {
    const list = mergeLiveAgents(codeAgentFixtures(), { "claude-code": { ...ready([], []), state: "not_signed_in", line: "Sign in on this computer." } });
    const agent = by("claude-code", list)!;
    expect(agent.ready).toBe(false);
    expect(agent.note).toBe("Sign in on this computer.");
    expect(agent.models).toEqual([]);
  });
  test("a missing route (undefined) keeps the fixture", () => {
    const list = mergeLiveAgents(codeAgentFixtures(), {});
    expect(by("claude-code", list)!.models.length).toBeGreaterThan(1);
  });
  test("the local coder offers only the levels the hub returns", () => {
    const list = mergeLiveAgents(codeAgentFixtures(), { tiers: ["standard"] });
    expect(by("local", list)!.models.map((m) => m.value)).toEqual(["standard"]);
  });
  // PREP-50: Boost and Max run nothing today, so they are not offered before (or without) the hub's answer either.
  test("with no answer from the hub the local coder offers Standard alone", () => {
    const list = mergeLiveAgents(codeAgentFixtures(), {});
    expect(by("local", list)!.models.map((m) => m.value)).toEqual(["standard"]);
  });
  test("a level picked earlier that is no longer offered is not named on the closed control", () => {
    const list = mergeLiveAgents(codeAgentFixtures(), { tiers: ["standard"] });
    expect(pickLabel({ kind: "code", agent: "local", model: "max", effort: "medium" }, (id) => id, "full", { thinking: false }, list)).toBe("Local Standard");
  });
});
