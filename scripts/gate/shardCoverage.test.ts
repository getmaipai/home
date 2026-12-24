import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { discoverTests, KNOWN_RED_SRC_TESTS } from "./shardTests";

// SHARD-COVERAGE-01: a co-located test under backend/src was red for seven weeks because no leg of the lander or the watcher ran it
// (both shard `backend` with `--root tests`). This pure file listing fails when any test file of a workspace is outside every root
// that the lander's safety-surface step and the watcher's full run pass to the sharder. It runs no test.
const repo = join(dirname(import.meta.path), "..", "..");
const read = (path: string) => readFileSync(join(repo, path), "utf8");

/** The `--root` of each workspace in the lander's default safety-surface command. */
export function landerRoots(source: string): Record<string, string[]> {
  const line = source.split("\n").find((l) => l.includes("MAIPAI_LAND_T2_CMD:-")) ?? "";
  const out: Record<string, string[]> = {};
  for (const m of line.matchAll(/--dir (\w+) --root ([\w.,/-]+)/g)) out[m[1] as string] = (m[2] as string).split(",");
  return out;
}

/** The `root=` each watcher leg gets. */
export function watcherRoots(source: string): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const m of source.matchAll(/^\s*(backend|frontend|scripts)\) shards=[^;]*; root=([\w.,/-]+) ;;/gm)) out[m[1] as string] = (m[2] as string).split(",");
  return out;
}

/** Test files of `dir` (relative to the repo) that sit under none of `roots`. Only `dir/src` and `dir/tests` are inspected. */
export function uncovered(dir: string, roots: string[]): string[] {
  const covered = (f: string) => roots.some((r) => r === "." || f === r || f.startsWith(`${r}/`));
  const all = [...discoverTests(join(repo, dir), "src"), ...discoverTests(join(repo, dir), "tests")];
  return [...new Set(all)].filter((f) => !covered(f)).map((f) => `${dir}/${f}`).sort();
}

const FIX = "Fix: add the folder to the leg's root list (`--root tests,src`) in scripts/lander.sh and scripts/watcher.sh, or move the test under a covered root.";

// The watcher shards the whole workspace after every landing; the lander's safety-surface step is the cheap pass and, until the backend/src tests
// are known green, runs backend/tests only. So the watcher must cover every test, and the lander may leave out exactly backend/src and nothing else.
describe("every test file runs in a leg", () => {
  const lander = landerRoots(read("scripts/lander.sh"));
  const watcher = watcherRoots(read("scripts/watcher.sh"));

  test("the parsers still find the roots", () => {
    for (const roots of [lander, watcher]) {
      expect(roots.backend?.length).toBeGreaterThan(0);
      expect(roots.frontend?.length).toBeGreaterThan(0);
    }
  });

  test("the watcher's full run covers every backend and frontend test", () => {
    const red = KNOWN_RED_SRC_TESTS.map((f) => `backend/${f}`);
    const offenders = [...uncovered("backend", watcher.backend ?? []), ...uncovered("frontend", watcher.frontend ?? [])].filter((f) => !red.includes(f));
    expect(offenders.length === 0 ? "" : `${offenders.length} test files are in no leg of the watcher (scripts/watcher.sh):\n${offenders.join("\n")}\n${FIX}`).toBe("");
  });

  test("every known-red entry is a real backend/src test file, and none is a duplicate", () => {
    const missing = KNOWN_RED_SRC_TESTS.filter((f) => !f.startsWith("src/") || !existsSync(join(repo, "backend", f)));
    expect(missing.length === 0 ? "" : `known-red entries that are not files (a fixed or deleted test: remove it from scripts/gate/known-red-src.json):\n${missing.join("\n")}`).toBe("");
    expect(new Set(KNOWN_RED_SRC_TESTS).size).toBe(KNOWN_RED_SRC_TESTS.length);
  });

  test("the known-red list can only shrink: a fixed test is removed with bash scripts/gate/recheck-known-red.sh", () => {
    expect(KNOWN_RED_SRC_TESTS.length).toBeLessThanOrEqual(11);
  });

  test("the lander leaves out nothing but backend/src", () => {
    const offenders = [...uncovered("backend", lander.backend ?? []), ...uncovered("frontend", lander.frontend ?? [])].filter((f) => !f.startsWith("backend/src/"));
    expect(offenders.length === 0 ? "" : `${offenders.length} test files are in no leg of the lander (scripts/lander.sh):\n${offenders.join("\n")}\n${FIX}`).toBe("");
  });

  test("uncovered() names a test outside the roots and none inside", () => {
    expect(uncovered("backend", ["tests"]).some((f) => f.startsWith("backend/src/"))).toBe(true);
    expect(uncovered("backend", ["tests", "src"])).toEqual([]);
    expect(uncovered("frontend", ["."])).toEqual([]);
  });
});
