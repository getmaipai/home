import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { join } from "node:path";

describe("restore drill", () => {
  test("restores through the empty-hub setup path", () => {
    const root = join(import.meta.dir, "../..");
    const result = spawnSync("bash", ["scripts/restore-drill.sh"], {
      cwd: root,
      env: { ...process.env, RESTORE_DRILL_NO_LOG: "1" },
      encoding: "utf8",
      timeout: 300_000,
    });
    const output = `${result.stdout ?? ""}${result.stderr ?? ""}`;
    if (result.error?.message.includes("EACCES") || /operation not permitted.*bind|permission denied.*bind/i.test(output)) {
      throw new Error(`restore drill could not bind an ephemeral loopback port in this sandbox: ${output}`);
    }
    expect(result.error, output).toBeUndefined();
    expect(result.status, output).toBe(0);
    expect(output).toContain("[restore-drill] PASS");
  }, 310_000);
});
