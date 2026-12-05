import { describe, expect, test } from "bun:test";
import { mkdtempSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const run = (args: string[]) => Bun.spawnSync(["bun", "run", join(import.meta.dir, "restyle-genre-measure.ts"), ...args], { stdout: "pipe", stderr: "pipe", env: { ...process.env, MAIPAI_BENCH_TOKEN: "" } });
const text = (b: Uint8Array) => new TextDecoder().decode(b);
const plan = (n: number) => ({ samples: Array.from({ length: n }, (_, i) => ({ jobId: `mjob-${i}`, style: "slow reggae" })) });

describe("restyle-genre-measure.ts without the Stack", () => {
  test("--dry-run lists the five requests, writes the report to --out and sends nothing", () => {
    const dir = mkdtempSync(join(tmpdir(), "restyle-"));
    const file = join(dir, "plan.json"), out = join(dir, "report.md");
    writeFileSync(file, JSON.stringify(plan(5)));
    const r = run(["--plan", file, "--dry-run", "--out", out]);
    expect(r.exitCode).toBe(0);
    expect(text(r.stdout)).toContain("POST /api/music/jobs/mjob-4/restyle");
    expect(readFileSync(out, "utf8")).toContain("DRY RUN");
  });
  test("a plan with three songs is refused with the reason", () => {
    const dir = mkdtempSync(join(tmpdir(), "restyle-"));
    const file = join(dir, "plan.json");
    writeFileSync(file, JSON.stringify(plan(3)));
    const r = run(["--plan", file, "--dry-run"]);
    expect(r.exitCode).toBe(2);
    expect(text(r.stderr)).toContain("5 restyles");
  });
  test("a live run without a token says what to set", () => {
    const dir = mkdtempSync(join(tmpdir(), "restyle-"));
    const file = join(dir, "plan.json");
    writeFileSync(file, JSON.stringify(plan(5)));
    const r = run(["--plan", file]);
    expect(r.exitCode).toBe(2);
    expect(text(r.stderr)).toContain("MAIPAI_BENCH_TOKEN");
  });
});
