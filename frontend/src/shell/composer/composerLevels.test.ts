// PREP-52: Boost and Max are thinking levels. Plain chat sends the picked one as `level`, and the menu shows Thinking On, not switchable.
import { describe, expect, test } from "bun:test";
import { chatLevelOfPick, codeAgentFixtures, mergeLiveAgents, pickLabel, readPick } from "./composerPick";
import { buildPickerGroups, buildPickerPanel } from "./composerPickerGroups";

const local = (model: string) => ({ kind: "code" as const, agent: "local" as const, model, effort: "medium" as const });
const agents = mergeLiveAgents(codeAgentFixtures(), { tiers: ["standard", "boost", "max"] });
const handlers = { permission: "ask" as const, onPermission: () => undefined, onModel: () => undefined, onEffort: () => undefined, thinking: false, onThinking: () => undefined };

describe("the level plain chat sends", () => {
  test("the picked local level, and none for Standard or another worker", () => {
    expect(chatLevelOfPick({ choice: local("boost"), permission: "ask" })).toBe("boost");
    expect(chatLevelOfPick({ choice: local("max"), permission: "ask" })).toBe("max");
    expect(chatLevelOfPick({ choice: local("standard"), permission: "ask" })).toBeUndefined();
    expect(chatLevelOfPick({ choice: { kind: "code", agent: "codex", model: "max", effort: "low" }, permission: "ask" })).toBeUndefined();
    expect(chatLevelOfPick({ choice: { kind: "chat", id: "instant" }, permission: "ask", level: "max" })).toBe("max");
  });
  test("a coding-off person's level is kept, and dropped once coding is on", () => {
    const storage = { getItem: () => JSON.stringify({ choice: { kind: "auto" }, level: "boost" }) };
    expect(readPick(storage, "p1", false).level).toBe("boost");
    expect(readPick(storage, "p1", true).level).toBeUndefined();
  });
});

describe("the menu at Boost or Max", () => {
  test("Thinking shows On and cannot be switched", () => {
    const thinking = (model: string) => buildPickerPanel({ agents, choice: local(model), handlers }).providers[0]!.segments!.find((segments) => segments.id === "thinking")!;
    for (const model of ["boost", "max"]) {
      expect(thinking(model)).toMatchObject({ value: "on", disabled: true });
      expect(pickLabel(local(model), (id) => id, "full", { thinking: false }, agents)).toContain("Thinking");
    }
    expect(thinking("standard")).toMatchObject({ value: "off", disabled: false });
  });
  test("with coding off the hub's levels are listed only when there is more than Standard", () => {
    const off = (levels: string[]) => buildPickerGroups({ choice: { kind: "auto" }, chat: [], levels });
    expect(off(["standard"]).some((group) => group.id === "level")).toBe(false);
    expect(off(["standard", "boost"]).find((group) => group.id === "level")!.items.map((item) => item.id)).toEqual(["level:standard", "level:boost"]);
  });
});
