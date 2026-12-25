// OPS-10: scripts/jobs/mem-watch.sh refuses to start on low memory, passes a command's exit code through, and stops only its own child group.
import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const SCRIPT = join(import.meta.dir, "mem-watch.sh");
const temps: string[] = [];
afterAll(() => { for (const t of temps) rmSync(t, { recursive: true, force: true }); });
function run(extra: Record<string, string>, ...cmd: string[]) {
  const guard = mkdtempSync(join(tmpdir(), "memwatch-")); temps.push(guard);
  const out = Bun.spawnSync(["/bin/bash", SCRIPT, "--", ...cmd], {
    env: { PATH: process.env.PATH!, HOME: process.env.HOME!, MAIPAI_HOST_GUARD_STATE_DIR: guard, MAIPAI_HOSTMEM_PRESSURE: "1", MAIPAI_MEMWATCH_FREE_GB: "64", MAIPAI_MEMWATCH_INTERVAL_S: "1", MAIPAI_MEMWATCH_LOAD: "0.1", MAIPAI_MEMWATCH_LEASE_STATUS: "", MAIPAI_MEMWATCH_LOG: join(guard, "log"), ...extra },
    stdout: "pipe", stderr: "pipe",
  });
  return { code: out.exitCode, out: out.stdout.toString(), err: out.stderr.toString() };
}

describe("start checks", () => {
  test("low free memory refuses with exit 75, one sentence, and never runs the command", () => {
    const r = run({ MAIPAI_MEMWATCH_FREE_GB: "2" }, "/bin/echo", "ran");
    expect(r.code).toBe(75);
    expect(r.out).toBe("");
    expect(r.err.trim().split("\n")).toHaveLength(1);
    expect(r.err).toContain("only 2 GB of memory is free");
    expect(r.err).toContain("at least 8 GB");
  });
  test("the threshold comes from MAIPAI_MEMWATCH_MIN_FREE_GB", () => {
    expect(run({ MAIPAI_MEMWATCH_FREE_GB: "10", MAIPAI_MEMWATCH_MIN_FREE_GB: "16" }, "/bin/echo", "ran").code).toBe(75);
    expect(run({ MAIPAI_MEMWATCH_FREE_GB: "10", MAIPAI_MEMWATCH_MIN_FREE_GB: "4" }, "/bin/echo", "ran").code).toBe(0);
  });
  test("memory pressure that is not normal refuses with exit 75 through the shared host gate", () => {
    const r = run({ MAIPAI_HOSTMEM_PRESSURE: "2" }, "/bin/echo", "ran");
    expect(r.code).toBe(75);
    expect(r.out).toBe("");
    expect(r.err).toContain("under memory pressure (level 2)");
  });
  test("no command after -- is a usage error", () => {
    const out = Bun.spawnSync(["/bin/bash", SCRIPT], { env: { PATH: process.env.PATH!, HOME: process.env.HOME! }, stdout: "pipe", stderr: "pipe" });
    expect(out.exitCode).toBe(2);
  });
});

describe("running a command", () => {
  test("a normal command passes its output and exit code through", () => {
    const ok = run({}, "/bin/echo", "hello");
    expect(ok.code).toBe(0);
    expect(ok.out).toBe("hello\n");
    expect(run({}, "/bin/bash", "-c", "exit 7").code).toBe(7);
  });
  test("critical pressure stops only the child group, exits 76 with one sentence", async () => {
    const dir = mkdtempSync(join(tmpdir(), "memwatch-")); temps.push(dir);
    const level = join(dir, "level"); writeFileSync(level, "1\n");
    const bystander = Bun.spawn(["/bin/sleep", "60"]);
    const guard = mkdtempSync(join(tmpdir(), "memwatch-")); temps.push(guard);
    const proc = Bun.spawn(["/bin/bash", SCRIPT, "--", "/bin/bash", "-c", "sleep 60 & wait"], {
      env: { PATH: process.env.PATH!, HOME: process.env.HOME!, MAIPAI_HOST_GUARD_STATE_DIR: guard, MAIPAI_HOSTMEM_PRESSURE: "1", MAIPAI_MEMWATCH_FREE_GB: "64", MAIPAI_MEMWATCH_INTERVAL_S: "1", MAIPAI_MEMWATCH_PRESSURE_FILE: level, MAIPAI_MEMWATCH_LOAD: "0.1", MAIPAI_MEMWATCH_LEASE_STATUS: "", MAIPAI_MEMWATCH_LOG: join(guard, "log") },
      stdout: "pipe", stderr: "pipe",
    });
    await Bun.sleep(500);
    writeFileSync(level, "4\n");
    const code = await proc.exited;
    const err = await new Response(proc.stderr).text();
    expect(code).toBe(76);
    expect(err.trim().split("\n")).toHaveLength(1);
    expect(err).toContain("memory pressure reached critical");
    expect(() => process.kill(bystander.pid, 0)).not.toThrow();
    bystander.kill();
  }, 20_000);
  test("a child over MAIPAI_MEMWATCH_MAX_GB is stopped with exit 76", () => {
    const r = run({ MAIPAI_MEMWATCH_MAX_GB: "0.03" }, "/usr/bin/perl", "-e", '$x = "a" x (120 * 1024 * 1024); sleep 60');
    expect(r.code).toBe(76);
    expect(r.err).toContain("over the 0.03 GB limit");
  }, 30_000);
});
