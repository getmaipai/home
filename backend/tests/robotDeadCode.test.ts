import { describe, expect, test } from "bun:test";
import * as cue from "@/lib/robotAddressedCue";
import * as history from "@/lib/robotStatusHistory";

describe("exports with no caller", () => {
  test("(plan C8) the cue guards and the pulse reader are gone", () => {
    expect(Object.keys(cue)).not.toContain("isRobotCueMessage");
    expect(Object.keys(cue)).not.toContain("isRobotMoodCueMessage");
    expect(Object.keys(history)).not.toContain("robotPulseNow");
  });
});
