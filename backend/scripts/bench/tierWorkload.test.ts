import { describe, expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const run = (args: string[]) => Bun.spawnSync(["bun", "run", join(import.meta.dir, "tierWorkload.ts"), ...args], { stdout: "pipe", stderr: "pipe" });
const text = (b: Uint8Array) => new TextDecoder().decode(b);

describe("tierWorkload.ts without the Stack", () => {
  test("--dry-run prints the plan and the limits and touches no network", () => {
    const r = run(["--tier", "1", "--dry-run"]);
    expect(r.exitCode).toBe(0);
    expect(text(r.stdout)).toContain("DRY RUN");
    expect(text(r.stdout)).toContain("voice");
    expect(text(r.stdout)).toContain("picture");
  });
  test("--observations scores a recorded run and exits 1 on a failure", () => {
    const dir = mkdtempSync(join(tmpdir(), "tierwl-"));
    const file = join(dir, "obs.json");
    writeFileSync(file, JSON.stringify([{ step: "typed", firstUsefulMs: 99999, firstSpokenMs: null, peakMemMb: 100, cancelMs: 10 }]));
    const r = run(["--tier", "1", "--observations", file]);
    expect(r.exitCode).toBe(1);
    expect(text(r.stdout)).toContain("FAIL");
  });
  test("a missing --tier is a plain message and exit 2", () => {
    const r = run([]);
    expect(r.exitCode).toBe(2);
    expect(text(r.stderr)).toContain("--tier");
  });
});
