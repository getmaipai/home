import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";

// TEST-CHANGED-01: which tests `scripts/test-changed.sh` picks for a changed file (`--list` prints them without running).
const repo = join(dirname(import.meta.path), "..");
function list(...files: string[]): string[] {
  const r = spawnSync("bash", ["scripts/test-changed.sh", "--list", ...files], { cwd: repo, encoding: "utf8" });
  return r.stdout.split("\n").filter((l) => l.endsWith(".test.ts") || l.endsWith(".test.tsx"));
}

describe("test-changed picks", () => {
  test("a changed file runs the test beside it with the same stem", () => {
    expect(list("backend/src/lib/pictures/plainLine.ts")).toContain("backend/src/lib/pictures/plainLine.test.ts");
  });

  test("a changed test file runs as it is", () => {
    expect(list("backend/src/lib/pictures/jobs.test.ts")).toEqual(["backend/src/lib/pictures/jobs.test.ts"]);
  });

  test("failureCopy.ts runs the picture and video folders and the user-copy word rule", () => {
    const picked = list("backend/src/lib/failureCopy.ts");
    expect(picked).toContain("backend/src/lib/pictures/plainLine.test.ts");
    expect(picked).toContain("backend/src/lib/videos/estimate.test.ts");
    expect(picked).toContain("backend/tests/noResourceWordsInUserCopy.test.ts");
  });

  test("an unrelated file does not pull the picture folder", () => {
    expect(list("backend/src/lib/pictures/plainLine.ts").some((f) => f.startsWith("backend/src/lib/videos/"))).toBe(false);
  });
});
