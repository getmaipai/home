import { afterAll, describe, expect, test } from "bun:test";
import { chmodSync, copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import * as fixtures from "./tests/watcherFixtures";
const { roots, fixture, commit, run, records } = fixtures.createWatcherFixtures();
afterAll(() => { for (const r of roots) { rmSync(r, { recursive: true, force: true }); } });

// WATCHER-SLOT-01 (issue 977, 2026-12-07): the post-landing check's time bound must not count the wait for a heavy-run slot. A Splash engine
// holding most of the memory kept free memory under the gate's 25 percent for up to an hour, so every landing was recorded "red" at
// post-landing-check with no failing test, only because the 900 s bound ran out while the check still waited to start.
// A fake gate-lock stands in for the machine's: `heavy` waits FAKE_WAIT seconds (the memory wait), then runs the command with
// GATE_HEAVY_HELD=1 like the real one, or exits 75 (gave up, nothing started) when FAKE_GIVE_UP is set.
function directFixture(extra: Record<string, string>) {
  const f = fixture();
  expect(run(f, "watcher.sh", ["run-once"]).status).toBe(0);
  const modeFile = join(f.scratch, "mode");
  writeFileSync(modeFile, "direct\n");
  mkdirSync(join(f.main, "scripts", "lib"), { recursive: true });
  copyFileSync(join(import.meta.dir, "lib", "mode.sh"), join(f.main, "scripts", "lib", "mode.sh"));
  copyFileSync(join(import.meta.dir, "lib", "gitnet.sh"), join(f.main, "scripts", "lib", "gitnet.sh"));
  const calls = join(f.scratch, "gate.calls");
  const lock = join(f.scratch, "gate-lock.sh");
  writeFileSync(lock, `#!/usr/bin/env bash
echo "$1" >> '${calls}'
case "$1" in
  heavy) while [[ "$1" != "--" ]]; do shift; done; shift; sleep "\${FAKE_WAIT:-0}"; if [[ -n "\${FAKE_GIVE_UP:-}" ]]; then echo "gate-lock: gave up after 3600s: the computer is low on free memory. Nothing was started" >&2; exit 75; fi; GATE_HEAVY_HELD=1 "$@" ;;
  *) exit 0 ;;
esac
`);
  chmodSync(lock, 0o755);
  const env = { ...f.env, MAIPAI_WATCH_NO_LOCK: "", MAIPAI_MODE_FILE: modeFile, MAIPAI_GATE_LOCK: lock, MAIPAI_WATCH_POST_CMD: "echo checked; exit 0", MAIPAI_WATCH_POST_SECONDS: "2", ...extra };
  return { f, env, calls };
}

describe("the post-landing check bound starts when the check runs", () => {
  test("a slot wait longer than the bound is not a red", () => {
    const { f, env, calls } = directFixture({ FAKE_WAIT: "4" });
    const sha = commit(f, "land while memory is low", { OK: "1\n" });
    const out = run(f, "watcher.sh", ["run-once"], env);
    expect(readFileSync(calls, "utf8")).toContain("heavy");
    expect(out.stdout).not.toContain("post-landing-check");
    expect(records(f).at(-1)?.result).not.toBe("red");
    expect(existsSync(join(f.data, "reds", `${sha}.md`))).toBe(false);
    expect(existsSync(join(f.data, "green", sha))).toBe(true);
  }, 90_000);

  test("a check that really hangs after it started is still stopped by the bound", () => {
    const { f, env } = directFixture({ MAIPAI_WATCH_POST_CMD: "sleep 30", MAIPAI_WATCH_POST_SECONDS: "2" });
    const sha = commit(f, "land a hanging check", { OK: "1\n" });
    const out = run(f, "watcher.sh", ["run-once"], env);
    expect(out.stdout).toContain("post-landing-check");
    expect(records(f).at(-1)?.result).toBe("red");
    expect(existsSync(join(f.data, "green", sha))).toBe(false);
  }, 90_000);

  test("giving up the wait for a slot is a deferral: no red, no note, retried on the next tick", () => {
    const { f, env } = directFixture({ FAKE_GIVE_UP: "1" });
    const before = records(f).length;
    const sha = commit(f, "land while the machine is full", { OK: "1\n" });
    const out = run(f, "watcher.sh", ["run-once"], env);
    expect(out.stdout).toContain("deferred");
    expect(records(f).length).toBe(before + 1);
    expect(records(f).at(-1)).toMatchObject({ result: "unverified", failing: ["deferred:no-slot"] });
    expect(existsSync(join(f.data, "reds", `${sha}.md`))).toBe(false);
    expect(existsSync(join(f.data, "green", sha))).toBe(false);
    expect(readFileSync(join(f.data, "watcher.log"), "utf8")).toContain("deferred");
    // The next tick, with a free machine, tests the same head and records its result.
    const retry = run(f, "watcher.sh", ["run-once"], { ...env, FAKE_GIVE_UP: "" });
    expect(retry.stdout).toContain("green at");
    expect(existsSync(join(f.data, "green", sha))).toBe(true);
  }, 90_000);
});
