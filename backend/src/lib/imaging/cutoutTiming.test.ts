import { beforeEach, describe, expect, test } from "bun:test";
import { CUTOUT_DEFAULT_SECONDS, __resetCutoutTimingForTests, beginCutoutProgress, cutoutBucket, cutoutEstimateSeconds, cutoutProgress, recordCutoutMs } from "./cutoutTiming";
beforeEach(() => __resetCutoutTimingForTests());
describe("cutout estimate", () => {
  test("buckets a picture by its long side", () => {
    expect(cutoutBucket(512)).toBe("small"); expect(cutoutBucket(768)).toBe("small");
    expect(cutoutBucket(1024)).toBe("medium"); expect(cutoutBucket(1536)).toBe("medium");
    expect(cutoutBucket(2048)).toBe("large"); expect(cutoutBucket(6000)).toBe("large");
  });
  test("defaults to 8 seconds before any cutout was measured", () => {
    expect(CUTOUT_DEFAULT_SECONDS).toBe(8);
    for (const bucket of ["small", "medium", "large"] as const) expect(cutoutEstimateSeconds(bucket)).toBe(8);
  });
  test("is the rolling median of the recent cutouts of that size, rounded up to whole seconds", () => {
    for (const ms of [3000, 21000, 5000]) recordCutoutMs("medium", ms);
    expect(cutoutEstimateSeconds("medium")).toBe(5);
    expect(cutoutEstimateSeconds("small")).toBe(8);
    recordCutoutMs("medium", 6400);
    expect(cutoutEstimateSeconds("medium")).toBe(6); // median of 3, 5, 6.4, 21 is 5.7
  });
  test("one slow cutout does not become the promise for the next; two nudge it; three decide", () => {
    recordCutoutMs("large", 55000);
    expect(cutoutEstimateSeconds("large")).toBe(8);
    recordCutoutMs("large", 3000);
    expect(cutoutEstimateSeconds("large")).toBe(8); // median of 3, 8, 55
    recordCutoutMs("large", 4000);
    expect(cutoutEstimateSeconds("large")).toBe(4); // median of 3, 4, 55
  });
  test("keeps only the last nine", () => {
    for (let i = 0; i < 9; i++) recordCutoutMs("large", 40000);
    for (let i = 0; i < 9; i++) recordCutoutMs("large", 2000);
    expect(cutoutEstimateSeconds("large")).toBe(2);
  });
  test("ignores a cutout that failed to measure", () => {
    recordCutoutMs("small", 0); recordCutoutMs("small", Number.NaN); recordCutoutMs("small", -5);
    expect(cutoutEstimateSeconds("small")).toBe(8);
  });
});
describe("cutout progress", () => {
  test("is idle when nothing runs", () => { expect(cutoutProgress("c-1")).toEqual({ active: false }); });
  test("starts as cutting with the estimate of its size, and turns to waiting when the Stack queues it", () => {
    for (const ms of [12000, 12000, 12000]) recordCutoutMs("medium", ms);
    const run = beginCutoutProgress("c-1", 1024);
    expect(cutoutProgress("c-1")).toEqual({ active: true, phase: "cutting", estimate_seconds: 12 });
    run.phase("waiting");
    expect(cutoutProgress("c-1")).toEqual({ active: true, phase: "waiting", estimate_seconds: 12 });
    run.phase("cutting");
    expect(cutoutProgress("c-1").active && (cutoutProgress("c-1") as { phase: string }).phase).toBe("cutting");
    run.end();
    expect(cutoutProgress("c-1")).toEqual({ active: false });
  });
  test("a finished run feeds the estimate of its size; an ended run that failed does not", () => {
    const failed = beginCutoutProgress("c-1", 2048); failed.end(false);
    expect(cutoutEstimateSeconds("large")).toBe(8);
    for (const ms of [4000, 4000]) beginCutoutProgress("c-2", 2048).end(true, ms);
    const ok = beginCutoutProgress("c-2", 2048, () => 1000); ok.end(true, 4000);
    expect(cutoutEstimateSeconds("large")).toBe(4);
  });
  test("the time a run spent waiting (queued or frozen by the Stack) is left out of the length the estimate learns", () => {
    let t = 0; const now = () => t;
    for (const [wait, cut] of [[30000, 4000], [20000, 4000], [10000, 4000]] as const) {
      t = 0; const run = beginCutoutProgress("c-3", 1024, now);
      t = 1000; run.phase("waiting"); t = 1000 + wait; run.phase("cutting"); t = 1000 + wait + cut; run.end(true);
    }
    expect(cutoutEstimateSeconds("medium")).toBe(5);
  });
  test("a run that ends while still waiting counts that wait as waiting", () => {
    let t = 0; const now = () => t;
    for (let i = 0; i < 3; i++) { t = 0; const run = beginCutoutProgress("c-4", 2048, now); t = 2000; run.phase("waiting"); t = 62000; run.end(true); }
    expect(cutoutEstimateSeconds("large")).toBe(2);
  });
  test("a second run for the same companion does not clear the first one's line early", () => {
    const first = beginCutoutProgress("c-1", 1024), second = beginCutoutProgress("c-1", 1024);
    first.end();
    expect(cutoutProgress("c-1").active).toBe(true);
    second.end();
    expect(cutoutProgress("c-1").active).toBe(false);
  });
});
