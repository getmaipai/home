import { expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { KNOWN_RED_SRC_TESTS } from "./shardTests";

// SHARD-COVERAGE-01: the known-red list may only shrink. Runs each listed backend/src test alone (bounded, one at a time, about 30 s in all) and
// fails on one that passes now, naming it so it is removed from scripts/gate/known-red-src.json. Too slow for the guard test, so it is its own
// file: the watcher's scripts leg runs it; the lander (backend and frontend legs only) does not.
const backend = join(dirname(import.meta.path), "..", "..", "backend");

test("no known-red test passes now", () => {
  const nowPassing = KNOWN_RED_SRC_TESTS.filter((file) => {
    const r = spawnSync("bun", ["test", "--timeout", "20000", `./${file}`], { cwd: backend, env: { ...process.env, MAIPAI_TEST_NO_PORTS: "1" }, timeout: 120_000, encoding: "utf8" });
    return r.status === 0;
  });
  expect(nowPassing.length === 0 ? "" : `these known-red tests pass now, remove them from scripts/gate/known-red-src.json:\n${nowPassing.join("\n")}`).toBe("");
}, 600_000);
