// Talk timing, step 3: the one small message that tells a robot to perform a silent cue with its body.
import { describe, expect, test } from "bun:test";
import { ROBOT_CUES, isRobotCueMessage, robotCue } from "@/lib/robotAddressedCue";

describe("building a cue", () => {
  test("the three cues, in one list", () => {
    expect([...ROBOT_CUES]).toEqual(["notice", "offer", "relax"]);
  });

  test("notice and offer carry the bearing they were given", () => {
    expect(robotCue("notice", 0.5)).toEqual({ type: "cue", cue: "notice", bearing_rad: 0.5 });
    expect(robotCue("offer", -1.25)).toEqual({ type: "cue", cue: "offer", bearing_rad: -1.25 });
  });

  test("no bearing, or one that is not a finite number, leaves the field out", () => {
    for (const bearing of [undefined, Number.NaN, Number.POSITIVE_INFINITY]) {
      const message = robotCue("offer", bearing);
      expect(message).toEqual({ type: "cue", cue: "offer" });
      expect("bearing_rad" in message).toBe(false);
    }
  });

  test("a bearing is wrapped into minus pi to pi", () => {
    expect(robotCue("notice", Math.PI + 0.5).bearing_rad).toBeCloseTo(-Math.PI + 0.5, 9);
    expect(robotCue("notice", -Math.PI - 0.5).bearing_rad).toBeCloseTo(Math.PI - 0.5, 9);
    expect(robotCue("notice", 7 * Math.PI).bearing_rad).toBeCloseTo(Math.PI, 9);
  });

  test("relax never carries a bearing", () => {
    const message = robotCue("relax", 0.5);
    expect(message).toEqual({ type: "cue", cue: "relax" });
    expect("bearing_rad" in message).toBe(false);
  });

  test("the message is plain JSON with no other field", () => {
    expect(JSON.parse(JSON.stringify(robotCue("offer", 1)))).toEqual({ type: "cue", cue: "offer", bearing_rad: 1 });
  });
});

describe("recognizing a cue", () => {
  test("built messages are recognized", () => {
    expect(isRobotCueMessage(robotCue("notice", 0.5))).toBe(true);
    expect(isRobotCueMessage(robotCue("relax"))).toBe(true);
  });

  test("anything else is not", () => {
    expect(isRobotCueMessage(null)).toBe(false);
    expect(isRobotCueMessage("cue")).toBe(false);
    expect(isRobotCueMessage({ type: "command", name: "sleep" })).toBe(false);
    expect(isRobotCueMessage({ type: "cue", cue: "wave" })).toBe(false);
    expect(isRobotCueMessage({ type: "cue", cue: "offer", bearing_rad: "left" })).toBe(false);
    expect(isRobotCueMessage({ type: "cue", cue: "offer", bearing_rad: Number.NaN })).toBe(false);
  });
});
