import { describe, expect, test } from "bun:test";
import { validatePlan, scoreSample, summarize, renderMeasureReport, type MeasurePlan } from "./restyleMeasureScore";

const plan = (n: number): MeasurePlan => ({ samples: Array.from({ length: n }, (_, i) => ({ jobId: `mjob-${i}`, style: i % 2 ? "slow reggae" : "lofi chill" })) });

describe("restyle measurement plan", () => {
  test("five samples pass; fewer is an error unless allowShort", () => {
    expect(validatePlan(plan(5)).errors).toEqual([]);
    expect(validatePlan(plan(3)).errors.join()).toContain("5 restyles");
    expect(validatePlan(plan(3), { allowShort: true }).errors).toEqual([]);
  });
  test("a repeated song, an empty style and a non-plan are named", () => {
    const p = plan(5); p.samples[1]!.jobId = "mjob-0"; p.samples[2]!.style = " ";
    const errors = validatePlan(p).errors.join("\n");
    expect(errors).toContain("twice");
    expect(errors).toContain("style");
    expect(validatePlan({}).errors.length).toBe(1);
  });
});

describe("restyle sample scoring", () => {
  test("the numbers go through the genre scorer", () => {
    const row = scoreSample({ jobId: "a", style: "slow reggae", measured: { bpm: 76, key: "A minor", srcBpm: 150, srcKey: "A minor" } }, null);
    expect(row).toMatchObject({ onGenre: true, tempoKept: true, keyKept: true, score: 1 });
  });
  test("a finished card's own genre_check is used when there are no numbers", () => {
    const row = scoreSample({ jobId: "a", style: "x" }, { on_genre: false, tempo_kept: true, key_kept: null, score: 0.5 });
    expect(row).toMatchObject({ onGenre: false, tempoKept: true, keyKept: null, score: 0.5 });
  });
  test("nothing measurable gives a null score, never zero", () => {
    expect(scoreSample({ jobId: "a", style: "x" }, null).score).toBeNull();
  });
  test("the summary counts and the report names a sample that could not be judged", () => {
    const rows = [scoreSample({ jobId: "a", style: "slow reggae", measured: { bpm: 76, key: "A minor", srcBpm: 150, srcKey: "A minor" } }, null), scoreSample({ jobId: "b", style: "x" }, null)];
    const s = summarize(rows);
    expect(s).toMatchObject({ judged: 1, total: 2, onGenre: 1, meanScore: 1 });
    expect(renderMeasureReport(rows, { dryRun: true })).toContain("not judged");
  });
});
