// OPS-07: gate-safe (no network, no hub): percentile math, report shape and the loop wiring with a fake timing source.
import { expect, test } from "bun:test";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildReport, emptySamples, formatTable, percentile, runBench, STAGES, summarize, writeReport } from "./voiceBench";

test("percentile is nearest-rank and ignores non-finite values", () => {
  const v = [10, 20, 30, 40, 50, 60, 70, 80, 90, 100];
  expect(percentile(v, 50)).toBe(50);
  expect(percentile(v, 90)).toBe(90);
  expect(percentile(v, 95)).toBe(100);
  expect(percentile([5, NaN, 1], 50)).toBe(1);
  expect(percentile([], 50)).toBeNull();
  expect(summarize([3, 1, 2])).toEqual({ n: 3, p50: 2, p90: 3, p95: 3, max: 3 });
  expect(summarize([])).toEqual({ n: 0, p50: null, p90: null, p95: null, max: null });
});

test("runBench builds the report from the path totals and a fake timing source", async () => {
  let call = 0; const totals = [100, 200, 300, null, 500, 600];
  const report = await runBench({
    runs: 2, utterances: 3, budgetMs: 60000, date: "2026-12-23",
    run: async () => totals[call++]!,
    timing: { async take() { return [{ stt_ms: 50, first_audio_ms: 400 }, { stt_ms: 70, first_audio_ms: 800 }]; } },
  });
  expect(report.attempts).toBe(6); expect(report.timeouts).toBe(1); expect(report.completed).toBe(5);
  expect(report.stages.total_ms).toEqual({ n: 5, p50: 300, p90: 600, p95: 600, max: 600 });
  expect(report.stages.stt_ms.max).toBe(70);
  expect(report.stages.first_token_ms.n).toBe(0);
  expect(Object.keys(report.stages)).toEqual([...STAGES]);
  expect(formatTable(report)).toContain("5 of 6 runs answered");
});

test("the time budget stops the loop and the report file lands under data-scratch", async () => {
  let t = 0;
  const report = await runBench({ runs: 5, utterances: 5, budgetMs: 25, now: () => (t += 10), run: async () => 1, timing: { async take() { return []; } }, date: "2026-12-23" });
  expect(report.attempts).toBeLessThan(25);
  const root = mkdtempSync(join(tmpdir(), "voice-bench-"));
  const file = writeReport(root, buildReport(emptySamples(), { date: "2026-12-23", runs: 1, utterances: 1, attempts: 0, timeouts: 0, dryRun: true }));
  expect(file.endsWith("data-scratch/reports/voice-bench/2026-12-23.json")).toBe(true);
  expect(JSON.parse(readFileSync(file, "utf8")).dry_run).toBe(true);
});
