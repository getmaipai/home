// PC-GRANTS-01 slice 0 (threat G8): another account on the hub's computer must not be able to read hub.db or its copies. The second account is
// stood in for by the mode bits: nothing for group or other. Everything happens in temp folders, in a fresh process.
import { describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const root = join(import.meta.dir, "..");
const others = (path: string) => statSync(path).mode & 0o077;

describe("data modes", () => {
  test("a data folder and database left open are closed to other accounts at start", () => {
    const home = mkdtempSync(join(tmpdir(), "modes-"));
    const data = join(home, "data"), backups = join(home, "backups");
    mkdirSync(data); mkdirSync(backups); writeFileSync(join(data, "hub.db"), "");
    chmodSync(data, 0o755); chmodSync(backups, 0o755); chmodSync(join(data, "hub.db"), 0o644);
    const env: Record<string, string> = { ...(process.env as Record<string, string>), MAIPAI_DATA_DIR: data };
    delete env.MAIPAI_BACKUP_DIR;
    const run = Bun.spawnSync([process.execPath, "-e", `await import("@/db"); console.log("ok")`], { cwd: root, stdout: "pipe", stderr: "pipe", env });
    expect(run.stdout.toString()).toContain("ok");
    for (const name of ["hub.db", "hub.db-wal", "hub.db-shm"]) if (existsSync(join(data, name))) expect(others(join(data, name)), name).toBe(0);
    expect(others(data)).toBe(0);
    expect(others(backups)).toBe(0);
  });
});
