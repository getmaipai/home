import { describe, expect, test } from "bun:test";
import * as fixtures from "./tests/watcherFixtures";
const { fixture, run } = fixtures.createWatcherFixtures();

describe("main watcher", () => {
  test("a run with no stopped leg says nothing about a missing .stopped file", () => {
    const f = fixture();
    const out = run(f, "watcher.sh", ["run-once"]);
    expect(out.status).toBe(0);
    expect(out.stdout).toContain("green at");
    expect(out.stderr).not.toContain("No such file or directory");
  }, 60_000);
});
