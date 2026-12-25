// PLACEMENT-01: where a robot stands is the robot's own guess. Home words it as a guess, offers it once, and says nothing when unknown.
import { beforeEach, describe, expect, test } from "bun:test";
import { clearPlacement, clearPlacementsForTests, notePlacement, placementFact, placementSceneLine } from "@/lib/robotPlacement";

const ROBOT = "placement-robot";
beforeEach(() => clearPlacementsForTests());

describe("where the robot stands", () => {
  test("unknown says nothing at all", () => {
    expect(placementSceneLine(ROBOT)).toBeNull();
    expect(placementFact(ROBOT)).toBeNull();
    notePlacement(ROBOT, "unknown", 0.9);
    notePlacement(ROBOT, "low", 0);
    notePlacement(ROBOT, "floor", 0.9);
    expect(placementSceneLine(ROBOT)).toBeNull();
  });

  test("a known placement is a guess, offered once, then background", () => {
    notePlacement(ROBOT, "low", 0.8);
    const first = placementSceneLine(ROBOT)!;
    expect(first).toContain("a guess");
    expect(first).toContain("something low");
    expect(first).toContain("fairly sure");
    expect(first).toContain("you may remark on it once");
    const second = placementSceneLine(ROBOT)!;
    expect(second).not.toContain("you may remark on it once");
    expect(second).toContain("only if asked");
    notePlacement(ROBOT, "low", 0.6);                     // the same placement, read again: not offered a second time
    expect(placementSceneLine(ROBOT)).toContain("a weak guess");
    expect(placementSceneLine(ROBOT)).not.toContain("you may remark on it once");
  });

  test("a new placement is offered again, and a lift forgets", () => {
    notePlacement(ROBOT, "low", 0.8);
    placementSceneLine(ROBOT);
    notePlacement(ROBOT, "raised", 0.6);
    expect(placementSceneLine(ROBOT)).toContain("something raised");
    clearPlacement(ROBOT);
    expect(placementSceneLine(ROBOT)).toBeNull();
  });
});
