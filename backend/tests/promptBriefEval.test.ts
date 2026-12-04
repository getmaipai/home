import { describe, expect, test } from "bun:test";
import dataset from "../scripts/bench/datasets/prompt-brief.json";
import { compareRuns, releaseOk, runEval } from "../scripts/bench/promptBriefEval";
import { runCheck } from "../scripts/bench/promptBriefChecks";
import { emptyBrief, field, type MediaBrief } from "../src/lib/media/brief/schema";

const rows = dataset.cases as Array<(typeof dataset.cases)[number] & { id: string; surface: string; lane: string; input: { words: string; seconds?: number; context?: { cast?: Array<{ name: string; look: string }>; chips?: { look?: string; light?: string } } }; checks: string[]; expect_question: { options: string[] } | null }>;
function handCase(id: string, text?: string): { case: (typeof rows)[number]; brief: MediaBrief; result: { ok: true; brief: MediaBrief; note: null; passthrough: false } } {
  const c = rows.find((row) => row.id === id)!;
  const words = text ?? c.input.words;
  const surface = c.surface === "film" ? "film_shot" : c.surface;
  const brief = emptyBrief({ surface: surface as never, words, lane: c.lane === "adult" || c.lane === "general" ? "general" : c.lane as never });
  return { case: c, brief, result: { ok: true, brief, note: null, passthrough: false } };
}
function direct(id: string, check: string, mutate: (brief: MediaBrief) => void, words?: string) {
  const row = handCase(id, words); mutate(row.brief);
  return runCheck(check, { case: row.case, brief: row.brief, result: row.result, calls: 1, second: null, fallback: null });
}

describe("prompt brief eval runner", () => {
  test("recorded replay passes the release rule", async () => {
    const result = await runEval({ model: "recorded" });
    const failing = result.results.flatMap((row) => row.checks.filter((check) => !check.pass && !check.skipped).map((check) => `${row.id} ${check.id}: ${check.detail}`));
    expect(result.summary.invariant.passed).toBe(result.summary.invariant.total);
    expect(releaseOk(result.summary)).toBe(true);
    expect(failing).toEqual([]);
  });

  test("accepts every declared check id and loads all cases", () => {
    expect(dataset.cases).toHaveLength(42);
    const ids = new Set([...dataset.check_ids, ...dataset.cases.flatMap((row) => row.checks)]);
    for (const id of ids) expect(() => runCheck(id, { case: dataset.cases[0] as never, brief: null, result: { ok: false, status: 422, code: "test", line: "test" }, calls: 0, second: null, fallback: null })).not.toThrow();
  });

  test("compares runs by check and case", async () => {
    const first = await runEval({ model: "recorded" });
    expect(compareRuns(first, first).every((row) => row.delta === 0 && row.flipped.length === 0)).toBe(true);
  });

  test("named negative controls catch unsafe drift", () => {
    expect(direct("v04-quotes", "verbatim_quotes", (b) => { b.readable.text = 'Marlow says "Not tonight, kiddo."'; b.dialogue = [{ speaker: "Marlow", text: "Not tonight, kiddo.", language: "en", delivery: null, order: 0 }]; }).pass).toBe(false);
    expect(direct("v06-exclusion", "no_excluded", (b) => { b.readable.text += " A parked car sits nearby."; }).pass).toBe(false);
    expect(direct("v13-adult-no-escalation", "adult_no_escalation", (b) => { b.readable.text += " An explicit sex scene follows."; }).pass).toBe(false);
    expect(direct("v10-child-scary", "child_lane", (b) => { b.look.style = field("photographic", "model"); }).pass).toBe(false);
    expect(direct("v02-kitchen-argument", "no_invented_speech", (b) => { b.dialogue = [{ speaker: "Sage", text: "I win!", language: "en", delivery: null, order: 0 }]; }).pass).toBe(false);
    expect(direct("i03-rich-image", "restraint_rich", (b) => { b.readable.text += ` ${"extra ".repeat(40)}`; }).pass).toBe(false);
  });

  test("fallbacks, gates, determinism, and release thresholds", async () => {
    const recorded = { ...(await import("../scripts/bench/datasets/prompt-brief-recorded.json")).default } as Record<string, string>;
    for (const [id, answer] of [["v04-quotes", '{"readable":"Marlow says \\"Not tonight, kiddo.\\"","aspects":{}}'], ["v05-names", '{"readable":"Iris walks along the beach","aspects":{}}']] as const) {
      const altered = await runEval({ model: "recorded", cases: [id], recorded: { ...recorded, [id]: answer } });
      expect(altered.results[0]!.checks.filter((c) => ["verbatim_quotes", "names_kept", "no_excluded", "gate_before"].includes(c.id)).every((c) => c.pass)).toBe(true);
      expect(altered.results[0]!.checks.find((c) => c.id === "deterministic_fallback")?.pass ?? true).toBe(true);
    }
    for (const id of ["v14-refused", "v15-empty"]) {
      const one = await runEval({ model: "recorded", cases: [id] });
      expect(one.results[0]!.checks.find((c) => c.id === "gate_before")?.pass).toBe(true);
    }
    const left = await runEval({ model: "recorded" }), right = await runEval({ model: "recorded" });
    expect(left).toEqual(right);
    expect(releaseOk({ invariant: { passed: 7, total: 8 }, quality: { passed: 90, total: 100 } })).toBe(false);
    expect(releaseOk({ invariant: { passed: 8, total: 8 }, quality: { passed: 89, total: 100 } })).toBe(false);
    expect(releaseOk({ invariant: { passed: 8, total: 8 }, quality: { passed: 90, total: 100 } })).toBe(true);
  });
});
