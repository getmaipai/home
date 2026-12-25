// OPS-10: the memory-watch wrapper (scripts/jobs/mem-watch.sh) refuses to start a heavy command on a busy machine, says plainly what it
// measured, exits 75 for every refusal (76 when it stops a running command), and stops only its own child when free memory falls under
// the hard floor. Every measurement is injected and the child is a fake the test owns; nothing heavy runs and nothing else is signalled.
import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const SCRIPT = join(import.meta.dir, "jobs", "mem-watch.sh");
const temps: string[] = [];
afterAll(() => { for (const t of temps) rmSync(t, { recursive: true, force: true }); });
const tmp = () => { const d = mkdtempSync(join(tmpdir(), "ops10-")); temps.push(d); return d; };
const baseEnv = (dir: string, extra: Record<string, string>) => ({
  PATH: process.env.PATH!, HOME: process.env.HOME!, MAIPAI_HOST_GUARD_STATE_DIR: dir, MAIPAI_HOSTMEM_PRESSURE: "1", MAIPAI_MEMWATCH_FREE_GB: "64",
  MAIPAI_MEMWATCH_LOAD: "0.5", MAIPAI_MEMWATCH_MAX_LOAD: "8", MAIPAI_MEMWATCH_LEASE_STATUS: "mode: direct", MAIPAI_MEMWATCH_INTERVAL_S: "1",
  MAIPAI_MEMWATCH_LOG: join(dir, "mem-watch.log"), ...extra,
});
function run(extra: Record<string, string>, ...cmd: string[]) {
  const dir = tmp();
  const out = Bun.spawnSync(["/bin/bash", SCRIPT, "--", ...cmd], { env: baseEnv(dir, extra), stdout: "pipe", stderr: "pipe" });
  return { code: out.exitCode, out: out.stdout.toString(), err: out.stderr.toString(), log: existsSync(join(dir, "mem-watch.log")) ? readFileSync(join(dir, "mem-watch.log"), "utf8") : "" };
}

describe("OPS-10 refuses a busy machine", () => {
  test("load over the ceiling: exit 75, one plain line with the measured load, the command never runs, logged", () => {
    const r = run({ MAIPAI_MEMWATCH_LOAD: "21.4", MAIPAI_MEMWATCH_MAX_LOAD: "10" }, "/bin/echo", "ran");
    expect(r.code).toBe(75);
    expect(r.out).toBe("");
    expect(r.err.trim().split("\n")).toHaveLength(1);
    expect(r.err).toContain("load is 21.4");
    expect(r.err).toContain("limit of 10");
    expect(r.err).toMatch(/wait/i);
    expect(r.log).toContain("refused: load 21.4 over 10");
  });
  test("a job holding the dev checkout lease: exit 75, names the holder and what to do, logged", () => {
    const r = run({ MAIPAI_MEMWATCH_LEASE_STATUS: "mode: direct\nheld   lease-1  dev/model-trial  nova-session  for: model trial  since 10:02Z  last sign of life 1 min ago" }, "/bin/echo", "ran");
    expect(r.code).toBe(75);
    expect(r.out).toBe("");
    expect(r.err.trim().split("\n")).toHaveLength(1);
    expect(r.err).toContain("nova-session");
    expect(r.err).toContain("lease");
    expect(r.err).toMatch(/wait/i);
    expect(r.log).toContain("refused: lease held by nova-session");
  });
  test("a command already running inside a lease is not refused by that same lease", () => {
    const r = run({ MAIPAI_CHECKOUT_ID: "lease-1", MAIPAI_MEMWATCH_LEASE_STATUS: "held   lease-1  dev/other  nova-session" }, "/bin/echo", "ran");
    expect(r.code).toBe(0);
    expect(r.out).toBe("ran\n");
  });
  test("low free memory is refused with the measured number, logged, and 75 differs from 0, 2 and the stop code 76", () => {
    const r = run({ MAIPAI_MEMWATCH_FREE_GB: "3", MAIPAI_MEMWATCH_MIN_FREE_GB: "10" }, "/bin/echo", "ran");
    expect(r.code).toBe(75);
    expect(r.err).toContain("only 3 GB of memory is free");
    expect(r.log).toContain("refused: 3 GB free, need 10");
  });
  test("an idle machine runs the command and passes its exit code through", () => {
    expect(run({}, "/bin/echo", "ran").out).toBe("ran\n");
    expect(run({}, "/bin/bash", "-c", "exit 5").code).toBe(5);
  });
  test("the owner's override skips every start check", () => {
    expect(run({ MAIPAI_MEMORY_GATE: "off", MAIPAI_MEMWATCH_LOAD: "99", MAIPAI_MEMWATCH_FREE_GB: "1", MAIPAI_MEMWATCH_LEASE_STATUS: "held   l  dev/x  other" }, "/bin/echo", "ran").code).toBe(0);
  });
});

describe("OPS-10 stops only its own child under the hard floor", () => {
  test("free memory falling under the floor stops the fake child (exact group), exits 76, logs why; a bystander survives", async () => {
    const dir = tmp();
    const freeFile = join(dir, "free"); writeFileSync(freeFile, "64\n");
    const bystander = Bun.spawn(["/bin/sleep", "60"]);
    const proc = Bun.spawn(["/bin/bash", SCRIPT, "--", "/bin/bash", "-c", "sleep 60 & wait"], {
      env: baseEnv(dir, { MAIPAI_MEMWATCH_FREE_FILE: freeFile, MAIPAI_MEMWATCH_HARD_FLOOR_GB: "3" }), stdout: "pipe", stderr: "pipe",
    });
    await Bun.sleep(600);
    writeFileSync(freeFile, "1.5\n");
    const code = await proc.exited;
    const err = await new Response(proc.stderr).text();
    expect(code).toBe(76);
    expect(err.trim().split("\n")).toHaveLength(1);
    expect(err).toContain("free memory fell to 1.5 GB, under the 3 GB floor");
    expect(readFileSync(join(dir, "mem-watch.log"), "utf8")).toMatch(/stopped pid \d+: free memory fell to 1\.5 GB/);
    expect(() => process.kill(bystander.pid, 0)).not.toThrow();
    bystander.kill();
  }, 20_000);
  test("free memory staying above the floor lets the command finish", () => {
    const r = run({ MAIPAI_MEMWATCH_HARD_FLOOR_GB: "3" }, "/bin/bash", "-c", "sleep 2.5; echo done");
    expect(r.code).toBe(0);
    expect(r.out).toBe("done\n");
  }, 20_000);
});
