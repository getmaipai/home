// A stale reachy venv (older maipai_bot_host than the robot code needs) must fail at once with the fix, not after a minute of "nothing recognized".
import { test, expect } from "bun:test";
import { chmodSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkRobotVenv, STALE_VENV_MESSAGE } from "./robotVenv";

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
