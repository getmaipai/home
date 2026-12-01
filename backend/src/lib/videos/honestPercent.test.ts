import { describe, expect, test } from "bun:test";
import { __setVideoEstimateClockForTests, honestVideoPercent } from "./jobs";

describe("honestVideoPercent", () => {
  test("a queued clip keeps the reported figure", () => {
    expect(honestVideoPercent("q1", "queued", 0)).toBe(0);
  });
  test("a running clip the Stack reports at 0 moves by elapsed time and stops at 90", () => {
    let now = 1_000_000;
    __setVideoEstimateClockForTests(() => now);
    expect(honestVideoPercent("r1", "running", 0)).toBe(1);
    now += 70_000;
    expect(honestVideoPercent("r1", "running", 0)).toBe(50);
    now += 10 * 60_000;
    expect(honestVideoPercent("r1", "running", 0)).toBe(90);
    __setVideoEstimateClockForTests(null);
  });
  test("a real figure from the Stack always wins", () => {
    expect(honestVideoPercent("r2", "running", 37.4)).toBe(37);
    expect(honestVideoPercent("r2", "running", 100)).toBe(99);
  });
});
