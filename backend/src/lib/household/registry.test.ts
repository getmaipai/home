// HL-00: the household registry seam, as the turn machine sees it, with a fake tool standing in for a service.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { resetDb } from "../../../tests/reset-db";
import { resolveTurnBudget, withTurnToolGates } from "../turnMachine/budget";
import { VIRTUAL_TOOL_REGISTRY } from "../projects/tool";
import { toolSpecFor } from "../turnMachine/nodes/model";
import { REGISTERED_TOOLS, householdEntry } from "../toolRegistry";
import { HOUSEHOLD_TOOLS, __registerHouseholdToolForTests, allowedHouseholdIds, householdActionKind, householdToolFor } from "./index";
import { householdOk, householdStubOutcome, householdSurfaceOk, type HouseholdTool } from "./registry";
import { conversationToolStub } from "./testSupport";
import type { TurnState } from "../turnMachine/contract";

const input = { actor: { id: "p1", role: "adult" }, band: "adult", surfaceClass: "written", spoken: false, bare: false } as const;
const fake: HouseholdTool = {
  id: "fake_service", benchRow: "fake-service-tool", actions: ["look", "change"], readActions: ["look"],
  allowed: (gate) => householdSurfaceOk(gate) && gate.band === "adult",
  spec: () => ({ id: "fake_service", description: "A fake service.", args: { type: "object", required: ["action"], properties: { action: { type: "string", enum: ["look", "change"] } } } }),
  run: async ({ callId }) => ({ outcome: householdOk("fake_service", callId, "ok", "look", { rows: [1] }) }),
};
let remove: () => void = () => {};
const noGates = [false, false, false, false, false, false, false, false, null, false, false, false, false, false, false, false, false, false, false, false, false, false, false, false, false, false] as const;

beforeEach(() => {
  resetDb();
  const entry = householdEntry(fake.id, fake.benchRow);
  const unlist = __registerHouseholdToolForTests(fake, VIRTUAL_TOOL_REGISTRY, entry);
  REGISTERED_TOOLS.push(entry);
  remove = () => { unlist(); REGISTERED_TOOLS.splice(REGISTERED_TOOLS.indexOf(entry), 1); };
});
afterEach(() => remove());

describe("household surface gate", () => {
  test("written non-bare non-guest turns pass; spoken, bare, robot, guest do not", () => {
    expect(householdSurfaceOk(input as never)).toBe(true);
    expect(householdSurfaceOk({ ...input, spoken: true } as never)).toBe(false);
    expect(householdSurfaceOk({ ...input, bare: true } as never)).toBe(false);
    expect(householdSurfaceOk({ ...input, surface: "robot" } as never)).toBe(false);
    expect(householdSurfaceOk({ ...input, actor: { id: "g", role: "guest" } } as never)).toBe(false);
  });
  test("a registered tool's own gate decides the offer; a throwing gate offers nothing", () => {
    expect(allowedHouseholdIds(input as never)).toContain("fake_service");
    expect(allowedHouseholdIds({ ...input, band: "child" } as never)).not.toContain("fake_service");
    const boom: HouseholdTool = { ...fake, id: "boom", allowed: () => { throw new Error("x"); } };
    HOUSEHOLD_TOOLS.push(boom);
    expect(allowedHouseholdIds(input as never)).not.toContain("boom");
    HOUSEHOLD_TOOLS.pop();
  });
});

describe("household registry wiring", () => {
  test("every real household tool is in the tool registry, in order, with its bench row", () => {
    const real = HOUSEHOLD_TOOLS.filter((tool) => tool.id !== "fake_service");
    const listed = REGISTERED_TOOLS.filter((entry) => entry.offer.gate?.startsWith("household:") && entry.id !== "fake_service");
    expect(listed.map((entry) => [entry.id, entry.offer.bench_row])).toEqual(real.map((tool) => [tool.id, tool.benchRow]));
    for (const tool of real) expect(VIRTUAL_TOOL_REGISTRY.find((entry) => entry.id === tool.id)?.offer.bench_row).toBe(tool.benchRow);
  });
  test("the offer registry carries the tool with its bench row", () => {
    expect(VIRTUAL_TOOL_REGISTRY.find((entry) => entry.id === "fake_service")?.offer.bench_row).toBe("fake-service-tool");
  });
  test("toolSpecFor gives the spec only on a turn that was offered the tool", () => {
    expect(toolSpecFor("fake_service", "adult", { householdAllowed: ["fake_service"], actor: { id: "p1", role: "adult" } } as unknown as TurnState)?.id).toBe("fake_service");
    expect(toolSpecFor("fake_service", "adult", { householdAllowed: [], actor: { id: "p1", role: "adult" } } as unknown as TurnState)).toBeNull();
    expect(toolSpecFor("fake_service", "adult", undefined)).toBeNull();
  });
  test("withTurnToolGates offers the allowed id and never an unlisted one", () => {
    const base = resolveTurnBudget("qwen3-8b-instruct-q4-k-m", "adult");
    expect(withTurnToolGates(base, ...noGates, ["fake_service"]).tools_offered).toContain("fake_service");
    expect(withTurnToolGates(base, ...noGates, []).tools_offered).not.toContain("fake_service");
    expect(withTurnToolGates(base, ...noGates, ["not_a_tool"]).tools_offered).not.toContain("not_a_tool");
  });
  test("past the cap the household tool gives way first and the offer set never exceeds the cap", () => {
    const base = resolveTurnBudget("qwen3-8b-instruct-q4-k-m", "adult");
    const capped = { ...base, max_tools: Math.max(1, withTurnToolGates(base, ...noGates, []).tools_offered.length) };
    const offered = withTurnToolGates(capped, ...noGates, ["fake_service"]).tools_offered;
    expect(offered.length).toBeLessThanOrEqual(capped.max_tools);
    expect(offered).not.toContain("fake_service");
  });
  test("action kind: listed read actions read, everything else (and an unknown tool) is side-effecting", () => {
    expect(householdActionKind("fake_service", "look")).toBe("read_only");
    expect(householdActionKind("fake_service", "change")).toBe("side_effecting");
    expect(householdActionKind("nonexistent", "look")).toBe("side_effecting");
    expect(householdToolFor("fake_service")).toBe(fake);
  });
});

describe("rule 4 stub", () => {
  test("a cleared stub keeps only a row count and the action name", () => {
    const stub = householdStubOutcome(conversationToolStub());
    expect(stub.result?.reply?.text).toBe(JSON.stringify({ results_cleared: true, source_count: 3 }));
    expect(stub.result?.data).toBeUndefined();
    expect(stub.args).toEqual({ action: "search" });
  });
});
