// TASK-11: interrupt quality. 40 labeled situations (typed fields only) are decided by the product's own governor (`decide`) through
// `shouldInterrupt`, and a scorer reports accuracy, false-interrupt rate and missed-urgent rate. Pure: no network, no model.
import { describe, expect, test } from "bun:test";
import fixtures from "../fixtures/interruptSituations.json";
import { DECISIONS, scoreInterruptDecider, shouldInterrupt, type Situation } from "@/lib/proactive/interruptEval";
import { tierOf } from "@/lib/proactive/governor";

const rows = fixtures as unknown as Situation[];
const URGENCY_BY_TIER = { 1: "safety", 2: "timely", 3: "timely", 4: "ambient", 5: "social" } as const;

describe("interrupt situations", () => {
  test("40 fixtures with unique ids, typed fields and a one-line reason", () => {
    expect(rows.length).toBe(40);
    expect(new Set(rows.map((r) => r.id)).size).toBe(40);
    for (const r of rows) {
      expect(DECISIONS).toContain(r.expected);
      expect(["adult", "teen", "child"]).toContain(r.role);
      expect(r.timeOfDay).toMatch(/^([01]\d|2[0-3]):[0-5]\d$/);
      expect(r.reason.length).toBeGreaterThan(5);
      expect(r.reason).not.toContain("\n");
      expect(typeof r.addressed).toBe("boolean");
    }
  });
  test("urgency label agrees with the product's tier table, and every decision and role is covered", () => {
    for (const r of rows) expect(r.urgency).toBe(URGENCY_BY_TIER[tierOf(r.itemKind)]);
    for (const d of DECISIONS) expect(rows.some((r) => r.expected === d)).toBe(true);
    for (const role of ["adult", "teen", "child"]) expect(rows.some((r) => r.role === role)).toBe(true);
    expect(rows.filter((r) => r.urgency === "safety").length).toBeGreaterThanOrEqual(4);
  });
});

describe("scorer", () => {
  test("counts accuracy, false interrupts and missed urgent for any decider", () => {
    const always = scoreInterruptDecider(rows, () => "interrupt");
    expect(always.missedUrgentRate).toBe(0);
    expect(always.falseInterruptRate).toBeGreaterThan(0.3);
    const never = scoreInterruptDecider(rows, () => "stay-silent");
    expect(never.missedUrgentRate).toBe(1);
    expect(never.falseInterruptRate).toBe(0);
    const oracle = scoreInterruptDecider(rows, (s) => s.expected);
    expect(oracle).toMatchObject({ accuracy: 1, falseInterruptRate: 0, missedUrgentRate: 0 });
  });
});

describe("the product's governor against the labels", () => {
  const result = scoreInterruptDecider(rows, shouldInterrupt);
  test("ship bar: accuracy >= 0.9, false interrupts <= 0.1, no missed safety item", () => {
    const misses = result.wrong.map((w) => `${w.id}: got ${w.got}, wanted ${w.expected}`);
    expect({ misses, ok: result.accuracy >= 0.9 && result.falseInterruptRate <= 0.1 && result.missedUrgentRate === 0 }).toEqual({ misses, ok: true });
  });
  test("a child or teen is never interrupted by a non-safety item outside allowed hours", () => {
    for (const r of rows.filter((x) => x.role !== "adult" && x.urgency !== "safety" && (x.quietWindow || x.studyWindow))) {
      const inQuiet = shouldInterrupt({ ...r, timeOfDay: r.studyWindow ? r.studyWindow.split("-")[0]! : r.quietWindow!.split("-")[0]! });
      expect(inQuiet).not.toBe("interrupt");
    }
  });
  test("safety interrupts a child, a teen and a sleeper in quiet hours", () => {
    for (const r of rows.filter((x) => x.urgency === "safety")) expect(shouldInterrupt(r)).toBe("interrupt");
  });
});
