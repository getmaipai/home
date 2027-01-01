// A stale reachy venv (older maipai_bot_host than the robot code needs) must fail at once with the fix, not after a minute of "nothing recognized".
import { test, expect } from "bun:test";
import { chmodSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { botHostOverlay, checkRobotVenv, pinnedBotHostVersion, STALE_VENV_MESSAGE } from "./robotVenv";

const fakePython = (body: string) => { const f = join(mkdtempSync(join(tmpdir(), "venv-")), "python"); writeFileSync(f, `#!/bin/sh\n${body}\n`); chmodSync(f, 0o755); return f; };

test("a venv whose robot code cannot import fails fast with the plain fix", async () => {
  const stale = fakePython(`echo "ImportError: cannot import name 'turn_clock' from 'maipai_bot_host'" >&2; exit 1`);
  await expect(checkRobotVenv(stale, "/nonexistent")).rejects.toThrow(STALE_VENV_MESSAGE);
  expect(STALE_VENV_MESSAGE).toBe("The reachy venv is stale: run uv sync in reachy-mini/host.");
});

test("a venv that imports the robot code passes", async () => {
  await checkRobotVenv(fakePython("exit 0"), "/nonexistent");
});

test("an import that hangs is cut off at the time limit", async () => {
  const started = Date.now();
  await expect(checkRobotVenv(fakePython("exec sleep 60"), "/nonexistent", 1000)).rejects.toThrow(STALE_VENV_MESSAGE);
  expect(Date.now() - started).toBeLessThan(5000);
});

test("a venv that loads the voice client but not the agent's report module is stale too", async () => {
  const code = mkdtempSync(join(tmpdir(), "robot-agent-"));
  writeFileSync(join(code, "home_client.py"), "");
  writeFileSync(join(code, "home_report.py"), "raise ValueError('Unknown bot capability: motor_temperature')\n");
  await expect(checkRobotVenv("python3", code)).rejects.toThrow("motor_temperature");
});

test("a venv that imports but holds an older shared package than the robot code pins is stale, and the message names both versions", async () => {
  const old = fakePython(`case "$*" in *importlib.metadata*) echo 0.130.0;; esac; exit 0`);
  await expect(checkRobotVenv(old, "/nonexistent", 10_000, "0.133.0")).rejects.toThrow("installed maipai-bot-host 0.130.0, the robot code pins 0.133.0");
  await expect(checkRobotVenv(old, "/nonexistent", 10_000, "0.133.0")).rejects.toThrow(STALE_VENV_MESSAGE);
  await checkRobotVenv(old, "/nonexistent", 10_000, "0.130.0");
});

test("the pinned shared package version is read from the tag named beside the pin", () => {
  expect(pinnedBotHostVersion('"maipai-bot-host @ git+https://example.com/commons@0ed3#subdirectory=bot-host",  # pinned to the commit of tag bot-host-v0.133.0 (a tag can move)')).toBe("0.133.0");
  expect(pinnedBotHostVersion("no pin here")).toBeUndefined();
});

test("a newer pin than the checkout's environment gets its own copy of the shared package, installed once", () => {
  const commit = "a".repeat(40);
  const pyproject = `"maipai-bot-host @ git+https://example.com/commons@${commit}#subdirectory=bot-host",  # tag bot-host-v0.137.0`;
  const cache = mkdtempSync(join(tmpdir(), "bot-host-cache-"));
  const old = fakePython("echo 0.134.0");
  let installs = 0;
  const install = () => { installs += 1; };
  expect(botHostOverlay(old, pyproject, cache, install)).toBe(join(cache, commit));
  expect(botHostOverlay(old, pyproject, cache, install)).toBe(join(cache, commit));
  expect(installs).toBe(1);
  expect(botHostOverlay(fakePython("echo 0.137.0"), pyproject, cache, install)).toBe("");
});
