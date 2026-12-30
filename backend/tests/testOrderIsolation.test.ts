// Tests share one process. Each pair here once failed only when the first file ran before the second.
import { describe, expect, test } from "bun:test";
import { join } from "node:path";

const PAIRS = [["tests/projects/startProject.test.ts", "tests/notes/offer.test.ts"], ["tests/turnMachine/turnNext.test.ts", "tests/turnMachine/loopLadder.test.ts"]];

describe("test order isolation", () => {
  for (const pair of PAIRS) {
    test(`${pair[1]} passes after ${pair[0]}`, () => {
      const run = Bun.spawnSync(["bun", "test", ...pair], { cwd: join(import.meta.dir, ".."), env: process.env as Record<string, string>, timeout: 120_000 });
      expect(run.exitCode, run.stderr.toString().split("\n").filter((line) => line.startsWith("(fail)")).join("\n")).toBe(0);
    }, 150_000);
  }
});
