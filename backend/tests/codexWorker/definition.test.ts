// The Codex worker definition against what the real adapter said (recorded fixtures): models and effort come from the adapter, limits from quota/status, the meter from usage_update.
import { describe, expect, test } from "bun:test";
import { codexChoiceSteps, codexContextOf, codexLimitsOf, codexModeFor, codexOptionsOf, windowMinutes } from "@/lib/codingAcpCodex";
import { answerTo, recorded, updatesOf } from "./fixture";

describe("Codex definition, from the recorded adapter", () => {
  const probe = recorded("probe");
  test("models and effort levels are the adapter's own list, with the current choice", () => {
    const options = codexOptionsOf(answerTo(probe, "session/new"));
    expect(options.models.length).toBeGreaterThan(3);
    expect(options.models.every((m) => m.id && m.name)).toBe(true);
    expect(options.efforts.map((e) => e.id)).toContain("low");
    expect(options.current.model).toBe(options.models.find((m) => m.id === options.current.model)?.id ?? "missing");
    expect(options.modes.map((m) => m.id)).toEqual(expect.arrayContaining(["read-only", "workspace-write"]));
  });
  test("an adapter that reports no options gives empty lists, never a built-in list", () => {
    expect(codexOptionsOf({ sessionId: "s" })).toEqual({ models: [], efforts: [], modes: [], speeds: [], current: { model: null, effort: null, mode: null, speed: null } });
  });
  test("only offered values are set; an unknown model is refused with what to do", () => {
    const options = codexOptionsOf(answerTo(probe, "session/new"));
    const other = options.models.find((m) => m.id !== options.current.model)!;
    expect(codexChoiceSteps(options, { model: other.id, effort: options.current.effort }).steps).toEqual([{ configId: "model", value: other.id }]);
    const bad = codexChoiceSteps(options, { model: "not-a-model" });
    expect(bad.steps).toEqual([]);
    expect(bad.problem).toContain("Pick one from the list");
  });
  test("Home's mode never becomes full access or auto review", () => {
    expect(codexModeFor("ask")).toEqual({ mode: "read-only", plan: false });
    expect(codexModeFor("plan")).toEqual({ mode: "read-only", plan: true });
    expect(codexModeFor("auto_edit").mode).toBe("workspace-write");
    expect(codexModeFor("unattended").mode).toBe("workspace-write");
  });
  test("the 5 hour and weekly limits come from the codex pool with reset times; the credits pool is ignored", () => {
    const quota = answerTo(probe, "quota/status");
    expect(quota.pools.some((p: any) => p.poolId === "credits")).toBe(true);
    const limits = codexLimitsOf(quota)!;
    expect(limits.windows.map((w) => w.window_minutes)).toEqual([300, 10080]);
    expect(limits.windows.map((w) => w.window)).toEqual(["five_hour", "seven_day"]);
    expect(limits.windows.every((w) => w.used_percent >= 0 && w.used_percent <= 100 && !!w.resets_at)).toBe(true);
    expect(limits.exhausted).toBe(false);
    expect(codexLimitsOf({ pools: [] })).toBeNull();
    expect(windowMinutes("PT5H")).toBe(300); expect(windowMinutes("P7D")).toBe(10080); expect(windowMinutes("soon")).toBeNull();
  });
  test("a full window reads as exhausted", () => {
    const quota = structuredClone(answerTo(probe, "quota/status"));
    quota.pools.find((p: any) => p.poolId === "codex").meters[0].usedPercent = 100;
    expect(codexLimitsOf(quota)!.exhausted).toBe(true);
  });
  test("the context meter comes from the turn's usage updates", () => {
    const meters = updatesOf(recorded("start")).map(codexContextOf).filter(Boolean);
    expect(meters.length).toBeGreaterThan(0);
    const last = meters.at(-1)!;
    expect(last.window_tokens).toBeGreaterThan(last.used_tokens);
    expect(last.used_percent).toBeGreaterThan(0);
    expect(codexContextOf({ sessionUpdate: "agent_message_chunk" })).toBeNull();
  });
});
