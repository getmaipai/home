// rush-ship.sh takes --owner-asked for itself; the lander rejects it, so it must not reach land.sh (broke every rush ship).
import { describe, expect, test } from "bun:test";
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const SHA = "a".repeat(40);

describe("rush-ship.sh", () => {
  test("hands the lander --express and any extra flags, never --owner-asked", () => {
    const dir = mkdtempSync(join(tmpdir(), "rush-ship-"));
    try {
      mkdirSync(join(dir, "scripts"));
      copyFileSync(join(import.meta.dir, "rush-ship.sh"), join(dir, "scripts", "rush-ship.sh"));
      const stub = (name: string, body: string) => { writeFileSync(join(dir, "scripts", name), `#!/usr/bin/env bash\n${body}\n`); chmodSync(join(dir, "scripts", name), 0o755); };
      stub("land.sh", `echo "$*" > land.args; echo "landed-sha: ${SHA}"`);
      stub("ship.sh", `echo "$*" > ship.args`);
      const git = (...args: string[]) => Bun.spawnSync(["git", "-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { cwd: dir });
      git("init", "-q", "-b", "wt/x"); git("add", "scripts"); git("commit", "-qm", "x");
      const run = Bun.spawnSync(["bash", "scripts/rush-ship.sh", "--owner-asked", "--note", "why"], { cwd: dir, env: { ...process.env } });
      expect(run.stderr.toString() + run.exitCode).toBe("0");
      expect(readFileSync(join(dir, "land.args"), "utf8").trim()).toBe("--express --note why");
      expect(readFileSync(join(dir, "ship.args"), "utf8").trim()).toBe(`${SHA} --before-green`);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});
