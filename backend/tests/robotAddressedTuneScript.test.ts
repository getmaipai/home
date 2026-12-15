// Talk timing step 4, scripted run: feed labeled outcomes and show the follow-up window moving, stopping at its limit, and resetting.
import { describe, expect, test } from "bun:test";
import { followUpOffsetMs, tunedFollowUpMs, type TunerLabel } from "@/lib/robotAddressedTuner";

describe("self-tuning script", () => {
  test("misses lengthen the window slowly and stop at the ceiling; wrong follow-ups shorten it and stop at the floor", () => {
    const labels: TunerLabel[] = [];
    const trace: string[] = [];
    for (let i = 1; i <= 40; i += 1) {
      labels.push({ label: "miss", reason: "judge_unsure" });
      if (i === 1 || i === 3 || i === 10 || i === 27 || i === 40) trace.push(`after ${i} misses window=${tunedFollowUpMs(8000, followUpOffsetMs(labels))}ms`);
    }
    for (let i = 1; i <= 80; i += 1) {
      labels.push({ label: "false_reply", reason: "follow_up" });
      if (i === 1 || i === 3 || i === 50 || i === 80) trace.push(`after ${i} wrong follow-ups window=${tunedFollowUpMs(8000, followUpOffsetMs(labels))}ms`);
    }
    console.info(`[tune-script]\n${trace.join("\n")}`);
    expect(tunedFollowUpMs(8000, followUpOffsetMs(labels.slice(0, 3)))).toBe(8450);
    expect(tunedFollowUpMs(8000, followUpOffsetMs(labels.slice(0, 40)))).toBe(12000);
    expect(tunedFollowUpMs(8000, followUpOffsetMs(labels))).toBe(5000);
    expect(tunedFollowUpMs(2500, followUpOffsetMs(labels))).toBe(2000);
  });
  test("a reset (no labels left) is the default window", () => {
    expect(tunedFollowUpMs(8000, followUpOffsetMs([]))).toBe(8000);
  });
});
