import { beforeEach, describe, expect, test } from "bun:test";
import { __resetRobotVisionForTests, forgetScene, HISTORY_MS, historyLine, noteHistory } from "@/lib/robotVision";

const MIN = 60_000;

describe("what a robot saw earlier: memory only, and never mistaken for now", () => {
  beforeEach(() => __resetRobotVisionForTests());

  test("an earlier view is told with its age, a view from this minute is not history", () => {
    noteHistory("a", "Someone is reading on the couch.", 0);
    expect(historyLine("a", 30_000)).toBeNull();
    const line = historyLine("a", 10 * MIN)!;
    expect(line).toContain("10 minutes ago: Someone is reading on the couch.");
    expect(line).toContain("not what you see now");
  });

  test("a new conversation keeps the history, another robot never gets it, and it expires", () => {
    noteHistory("a", "A dog on the rug.", 0);
    forgetScene("a", MIN);
    expect(historyLine("a", 5 * MIN)).toContain("A dog on the rug.");
    expect(historyLine("b", 5 * MIN)).toBeNull();
    expect(historyLine("a", HISTORY_MS + 1)).toBeNull();
  });

  test("the same sentence or a burst of pictures adds one entry, and only the latest six are told", () => {
    noteHistory("a", "An empty room.", 0);
    noteHistory("a", "An empty room.", 5 * MIN);
    noteHistory("a", "Someone walks in.", 5_000);
    expect(historyLine("a", 20 * MIN)).not.toContain("Someone walks in.");
    for (let i = 1; i <= 10; i++) noteHistory("a", `View number ${i}.`, (10 + i) * MIN);
    const line = historyLine("a", 30 * MIN)!;
    expect(line).not.toContain("View number 4.");
    expect(line).toContain("View number 5.");
    expect(line).toContain("View number 10.");
  });
});
