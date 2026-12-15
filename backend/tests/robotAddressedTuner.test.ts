import { describe, expect, test } from "bun:test";
import { followUpOffsetMs, tunedFollowUpMs, TUNER_MAX_OFFSET_MS, TUNER_MIN_OFFSET_MS, TUNER_STEP_MS, type TunerLabel } from "@/lib/robotAddressedTuner";

const miss: TunerLabel = { label: "miss", reason: "judge_unsure" };
const falseFollowUp: TunerLabel = { label: "false_reply", reason: "follow_up" };
const falseName: TunerLabel = { label: "false_reply", reason: "name_address" };

describe("the follow-up tuner", () => {
  test("no labels, no change", () => {
    expect(followUpOffsetMs([])).toBe(0);
    expect(tunedFollowUpMs(8000, 0)).toBe(8000);
  });
  test("a handful of labels moves it by a fraction of a second", () => {
    expect(followUpOffsetMs([miss, miss, miss])).toBe(3 * TUNER_STEP_MS);
    expect(Math.abs(followUpOffsetMs([falseFollowUp, falseFollowUp, falseFollowUp]))).toBeLessThan(1000);
  });
  test("only a follow-up false reply shortens the window", () => {
    expect(followUpOffsetMs([falseName])).toBe(0);
    expect(followUpOffsetMs([falseFollowUp])).toBe(-TUNER_STEP_MS);
  });
  test("it stops at the hard limits", () => {
    expect(followUpOffsetMs(Array(60).fill(miss))).toBe(TUNER_MAX_OFFSET_MS);
    expect(followUpOffsetMs(Array(60).fill(falseFollowUp))).toBe(TUNER_MIN_OFFSET_MS);
    expect(tunedFollowUpMs(3000, -3000)).toBe(2000);
    expect(tunedFollowUpMs(19000, 4000)).toBe(20000);
  });
  test("a follow-up the person turned off stays off", () => {
    expect(tunedFollowUpMs(0, 4000)).toBe(0);
  });
});
