import { describe, expect, test } from "bun:test";
import { fitVideoEffort } from "./estimate";

describe("video effort forecast", () => {
  test("fits setup time and per-step time from completed jobs", () => {
    expect(fitVideoEffort([{ steps: 4, seconds: 70 }, { steps: 8, seconds: 110 }, { steps: 12, seconds: 150 }])).toEqual({ fixedSeconds: 30, perStepSeconds: 10 });
  });
  test("requires enough different lengths for an identifiable fit", () => {
    expect(fitVideoEffort([{ steps: 4, seconds: 70 }, { steps: 4, seconds: 72 }, { steps: 4, seconds: 74 }])).toBeNull();
  });
});
