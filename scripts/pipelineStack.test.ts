import { expect, test } from "bun:test";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const script = resolve(import.meta.dir, "pipeline.sh");

test("pipeline.sh stack off, on and status drive launchctl for the Stack label", () => {
  const dir = mkdtempSync(join(tmpdir(), "pipeline-stack-"));
  try {
    const log = join(dir, "calls"), state = join(dir, "loaded");
    const fake = join(dir, "launchctl");
    writeFileSync(fake, `#!/usr/bin/env bash\necho "$@" >> '${log}'\ncase "$1" in print) [ -f '${state}' ];; bootout) rm -f '${state}';; bootstrap) : > '${state}';; esac\n`);
    chmodSync(fake, 0o755);
    writeFileSync(state, "");
    const run = (arg: string) => Bun.spawnSync(["bash", script, "stack", arg], { env: { ...process.env, MAIPAI_LAUNCHCTL: fake, MAIPAI_STACK_LABEL: "test.stack", MAIPAI_STACK_PLIST: join(dir, "s.plist"), MAIPAI_LAND_DATA: join(dir, "land"), MAIPAI_WATCH_DATA: join(dir, "watch"), MAIPAI_LAND_GIT_ENV: "", MAIPAI_STACK_STATUS_CMD: `printf '%s' '{"busy":{"running":0,"waiting":0},"using":[]}'`, MAIPAI_STACK_STOP_LOG: join(dir, "stops.log") }, cwd: resolve(import.meta.dir, "..") });
    expect(run("status").stdout.toString()).toContain("stack: running");
    expect(run("off").stdout.toString()).toContain("stack stopped");
    expect(run("status").stdout.toString()).toContain("stack: stopped");
    expect(run("off").stdout.toString()).toContain("already stopped");
    expect(run("on").stdout.toString()).toContain("stack started");
    expect(run("on").stdout.toString()).toContain("already running");
    const calls = readFileSync(log, "utf8");
    expect(calls).toContain("bootout gui/");
    expect(calls).toContain("bootstrap gui/");
    expect(run("bogus").exitCode).toBe(2);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

// OPS-STACK-1: `stack off` stops the Stack only when its status shows nothing running and no role busy with a job, says who asked, and logs every attempt.
// The status read is injected (MAIPAI_STACK_STATUS_CMD) and the log path too, so these tests never touch the real Stack.
const fixture = (statusJson: string | null) => {
  const dir = mkdtempSync(join(tmpdir(), "pipeline-stack-guard-"));
  const calls = join(dir, "calls"), state = join(dir, "loaded"), logFile = join(dir, "ops", "stack-stops.log");
  const fake = join(dir, "launchctl");
  writeFileSync(fake, `#!/usr/bin/env bash\necho "$@" >> '${calls}'\ncase "$1" in print) [ -f '${state}' ];; bootout) rm -f '${state}';; bootstrap) : > '${state}';; esac\n`);
  chmodSync(fake, 0o755);
  writeFileSync(state, "");
  const statusCmd = statusJson === null ? "exit 7" : `printf '%s' '${statusJson}'`;
  const off = () => Bun.spawnSync(["bash", script, "stack", "off"], { env: { ...process.env, MAIPAI_LAUNCHCTL: fake, MAIPAI_STACK_LABEL: "test.stack", MAIPAI_STACK_PLIST: join(dir, "s.plist"), MAIPAI_STACK_STATUS_CMD: statusCmd, MAIPAI_STACK_STOP_LOG: logFile } });
  const booted = () => { try { return readFileSync(calls, "utf8").includes("bootout"); } catch { return false; } };
  const log = () => { try { return readFileSync(logFile, "utf8"); } catch { return ""; } };
  return { dir, off, booted, log };
};
const idle = '{"health":"ok","busy":{"running":0,"waiting":0},"using":[{"part_id":"chat","bytes":1,"job_id":null}],"jobs":[],"problems":[]}';

test("stack off with an idle Stack stops it, says who asked and logs the attempt as allowed", () => {
  const f = fixture(idle);
  try {
    const out = f.off(); const text = out.stdout.toString() + out.stderr.toString();
    expect(out.exitCode).toBe(0);
    expect(text).toContain("stack stopped");
    expect(text).toContain("asked by");
    expect(f.booted()).toBe(true);
    const line = f.log().trim().split("\n").at(-1)!;
    expect(line).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ\t/);
    expect(line).toContain("allowed");
  } finally { rmSync(f.dir, { recursive: true, force: true }); }
});

test("stack off refuses while a job is running, waiting or a role holds a job, and logs it as refused without stopping", () => {
  for (const status of [
    '{"busy":{"running":1,"waiting":0},"using":[]}',
    '{"busy":{"running":0,"waiting":2},"using":[]}',
    '{"busy":{"running":0,"waiting":0},"using":[{"part_id":"coding","bytes":1,"job_id":"job-1"}]}',
  ]) {
    const f = fixture(status);
    try {
      const out = f.off(); const text = out.stdout.toString() + out.stderr.toString();
      expect(out.exitCode).toBe(1);
      expect(text).toContain("refused");
      expect(f.booted()).toBe(false);
      expect(f.log()).toContain("refused");
    } finally { rmSync(f.dir, { recursive: true, force: true }); }
  }
});

test("stack off refuses when the status cannot be read or is not the expected shape (no clean signal)", () => {
  for (const status of [null, "not json", '{"health":"ok"}']) {
    const f = fixture(status);
    try {
      const out = f.off();
      expect(out.exitCode).toBe(1);
      expect((out.stdout.toString() + out.stderr.toString())).toContain("refused");
      expect(f.booted()).toBe(false);
      expect(f.log()).toContain("refused");
    } finally { rmSync(f.dir, { recursive: true, force: true }); }
  }
});

test("every attempt line carries timestamp, user, parent command and verdict", () => {
  const f = fixture(idle);
  try {
    f.off();
    const fields = f.log().trim().split("\n")[0]!.split("\t");
    expect(fields.length).toBeGreaterThanOrEqual(4);
    expect(fields[1]).toBe(Bun.spawnSync(["id", "-un"]).stdout.toString().trim());
    expect(fields[2]!.length).toBeGreaterThan(0);
    expect(fields[3]).toContain("allowed");
  } finally { rmSync(f.dir, { recursive: true, force: true }); }
});
