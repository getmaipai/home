import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import * as fixtures from "./tests/watcherFixtures";
const { roots, fixture, commit, run, records } = fixtures.createWatcherFixtures();
afterAll(() => { for (const r of roots) rmSync(r, { recursive: true, force: true }); });

// WATCHER-CRASH-01 (2026-12-08): a test runner that dies from a signal (Bun's segmentation fault under memory pressure, exit 139) while no test
// failed is not a red: nothing is wrong with the code, and a red with "culprit unknown" sends sessions looking for a failure that is not there
// (main sat red at 0c79548 for a Bun crash in ChatPage.test.tsx). The run is recorded "unverified", the head is tested again on the next tick.
describe("a crashed test runner is not a red", () => {
  test("exit 139 with no failing test is unverified, retried next tick, and files no issue", () => {
    const f = fixture();
    expect(run(f, "watcher.sh", ["run-once"]).status).toBe(0);
    const crash = { ...f.env, MAIPAI_WATCH_SUITE_CMD: "echo 'panic(main thread): Segmentation fault at address 0x0'; echo 'oh no: Bun has crashed.'; echo 'shard: frontend: FAILED after 120.4s, 0 failing test(s):'; echo 'shard: exit 139'; exit 139" };
    const sha = commit(f, "land while the machine is full", { OK: "1\n" });
    const out = run(f, "watcher.sh", ["run-once"], crash);
    expect(out.stdout).toContain("unverified");
    expect(records(f).at(-1)?.result).toBe("unverified");
    expect(existsSync(join(f.data, "reds", `${sha}.md`))).toBe(false);
    expect(existsSync(join(f.data, "green", sha))).toBe(false);
    expect(readFileSync(join(f.data, "watcher.log"), "utf8")).toContain("crashed");
    // The same head is tested again, and a healthy run records green.
    const retry = run(f, "watcher.sh", ["run-once"], f.env);
    expect(retry.stdout).toContain("green at");
    expect(existsSync(join(f.data, "green", sha))).toBe(true);
  }, 90_000);

  test("a real failing test next to a crash line stays red", () => {
    const f = fixture();
    expect(run(f, "watcher.sh", ["run-once"]).status).toBe(0);
    const sha = commit(f, "break tests", { RED: "red\n" });
    const out = run(f, "watcher.sh", ["run-once"], { ...f.env, MAIPAI_WATCH_SUITE_CMD: "echo 'Bun has crashed'; bash scripts/suite.sh" });
    expect(out.stdout).toContain("red at");
    expect(records(f).at(-1)?.result).toBe("red");
    expect(existsSync(join(f.data, "reds", `${sha}.md`))).toBe(true);
  }, 90_000);
});
