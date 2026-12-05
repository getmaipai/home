import { describe, expect, test } from "bun:test";
import { TIER_WORKLOADS, planSteps, evaluateTier, renderTierReport, type TierObservation } from "./tierWorkloadScore";

const obs = (over: Partial<TierObservation>): TierObservation => ({ step: "typed", firstUsefulMs: 900, firstSpokenMs: null, peakMemMb: 9000, cancelMs: 300, ...over });

describe("tier workload plan", () => {
  test("tier 1 runs one voice, one typed, one photo and one picture job; tier 3 runs two conversations", () => {
    expect(planSteps(1).map((s) => s.id)).toEqual(["voice", "typed", "photo", "picture"]);
    expect(planSteps(3).filter((s) => s.id === "voice" || s.id === "typed").length).toBe(4);
    expect(TIER_WORKLOADS[1]!.name).toContain("24 GB");
  });
  test("an unknown tier is a plain error", () => {
    expect(() => planSteps(9)).toThrow("Tier 9 is not defined");
  });
});

describe("tier workload verdict", () => {
  const all = (over: Partial<TierObservation> = {}): TierObservation[] => planSteps(1).map((s) => obs({ step: s.id, firstSpokenMs: s.id === "voice" ? 1200 : null, ...over }));
  test("every step inside its limits passes", () => {
    const r = evaluateTier(1, all());
    expect(r.verdict).toBe("pass");
    expect(r.failures).toEqual([]);
  });
  test("a slow first answer, a memory peak over the budget and a slow cancel are each named", () => {
    const r = evaluateTier(1, all({ firstUsefulMs: 99999, peakMemMb: 999999, cancelMs: 99999 }));
    expect(r.verdict).toBe("fail");
    expect(r.failures.join("\n")).toContain("first useful answer");
    expect(r.failures.join("\n")).toContain("peak memory");
    expect(r.failures.join("\n")).toContain("cancellation");
  });
  test("a step that was not measured makes the run incomplete, never a pass", () => {
    const r = evaluateTier(1, all().slice(0, 2));
    expect(r.verdict).toBe("incomplete");
    expect(r.missing).toEqual(["photo", "picture"]);
  });
  test("a standing-in run is marked in the report", () => {
    const md = renderTierReport(evaluateTier(1, all()), { standIn: "24 GB Mac as stand-in" });
    expect(md).toContain("stand-in");
    expect(md).toContain("| voice |");
  });
});
