// OPS-07: gate-safe (no network, no hub): percentile math, report shape and the loop wiring with a fake timing source.
import { expect, test } from "bun:test";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildReport, emptySamples, formatTable, percentile, playback, runBench, STAGES, startLoad, summarize, summarizePlayback, writeReport } from "./voiceBench";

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

test("gaps are what a listener hears: a late block is a gap without a buffer and hidden by one (plan RV4)", () => {
  // 100 ms blocks arriving on time, then one 180 ms late.
  const frames = [{ at: 1000, ms: 100 }, { at: 1020, ms: 100 }, { at: 1040, ms: 100 }, { at: 1480, ms: 100 }];
  expect(playback(frames, 0)).toEqual({ first_play_ms: 1000, audio_ms: 400, gaps: 1, longest_gap_ms: 180 });
  const held = playback([{ at: 1000, ms: 100 }, { at: 1020, ms: 100 }, { at: 1040, ms: 100 }, { at: 1340, ms: 100 }], 250);
  expect(held).toEqual({ first_play_ms: 1040, audio_ms: 400, gaps: 0, longest_gap_ms: 0 });
  // A short reply still plays once the hold time has passed.
  expect(playback([{ at: 500, ms: 100 }], 250).first_play_ms).toBe(750);
  expect(summarizePlayback([playback(frames, 0)])).toMatchObject({ replies: 1, gaps: 1, gaps_per_minute: 150, longest_gap_ms: 180 });
});

test("the load arm keeps N requests running, counts served and refused, and stops (plan RV4)", async () => {
  let running = 0, most = 0, calls = 0;
  const load = startLoad(3, async () => { running++; most = Math.max(most, running); await Bun.sleep(5); running--; return ++calls % 2 === 0; }, 1);
  await Bun.sleep(60);
  const counts = await load.stop();
  expect(most).toBe(3);
  expect(counts.ok).toBeGreaterThan(0);
  expect(counts.failed).toBeGreaterThan(0);
  expect(running).toBe(0);
});
