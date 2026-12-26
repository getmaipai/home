// remote-test.sh: run a suite or test files on a second machine. These tests use a stub ssh and rsync, so no network and no real remote.
import { afterAll, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const SCRIPT = join(import.meta.dir, "remote-test.sh");
const temps: string[] = [];
afterAll(() => { for (const t of temps) rmSync(t, { recursive: true, force: true }); });
const mk = (p: string) => { const d = mkdtempSync(join(tmpdir(), p)); temps.push(d); return d; };

/** A throwaway git checkout holding a copy of the script, plus stub ssh and rsync that record their arguments. */
function fixture(sshBody = 'echo "REMOTE-RC=0 PEAK-C=61"; exit 0', down = false) {
  const root = mk("remote-test-");
  const repo = join(root, "wt-a"); const bin = join(root, "bin"); const calls = join(root, "calls.log");
  mkdirSync(join(repo, "scripts", "jobs"), { recursive: true }); mkdirSync(join(repo, "backend", "tests"), { recursive: true }); mkdirSync(bin);
  writeFileSync(join(repo, "scripts", "jobs", "remote-test.sh"), readFileSync(SCRIPT));
  writeFileSync(join(repo, "backend", "tests", "a.test.ts"), "// a test\n");
  writeFileSync(join(repo, "backend", "package.json"), '{"dependencies":{"@maipai/core":"file:../../commons-tags/core-core-v0.0.1/core"}}\n');
  writeFileSync(join(repo, ".env.local"), "SECRET=1\n");
  writeFileSync(join(repo, ".gitignore"), "data-scratch\n");
  mkdirSync(join(root, "commons-tags", "core-core-v0.0.1", "core"), { recursive: true });
  const sh = (name: string, body: string) => { writeFileSync(join(bin, name), `#!/bin/bash\n${body}\n`); chmodSync(join(bin, name), 0o755); };
  sh("ssh", `echo "ssh $*" >> "${calls}"; cat > /dev/null; ${down ? "exit 255" : `case "$*" in *"bash -s"*) ${sshBody} ;; *) exit 0 ;; esac`}`);
  sh("rsync", `echo "rsync $*" >> "${calls}"; for a in "$@"; do case "$a" in --files-from=*) tr '\\0' '\\n' < "\${a#--files-from=}" >> "${calls}.files";; esac; done; exit 0`);
  const git = (...a: string[]) => Bun.spawnSync(["git", "-c", "user.email=t@example.com", "-c", "user.name=t", ...a], { cwd: repo });
  git("init", "-q"); git("add", "-A", "-f"); git("commit", "-qm", "x");
  return { root, repo, bin, calls };
}
function run(f: ReturnType<typeof fixture>, args: string[], extra: Record<string, string> = {}, cwd = f.repo) {
  const r = Bun.spawnSync(["bash", join(cwd, "scripts", "jobs", "remote-test.sh"), ...args], {
    cwd, env: { PATH: `${f.bin}:${process.env.PATH}`, HOME: f.root, MAIPAI_REMOTE_TEST_HOST: "example-remote", MAIPAI_REMOTE_TEST_NO_SLOT: "1", ...extra },
  });
  return { code: r.exitCode, out: r.stdout.toString() + r.stderr.toString() };
}

describe("remote-test.sh", () => {
  test("refuses to stand in for the gate and names where the gate runs", () => {
    const f = fixture();
    for (const flag of ["--checked", "--gate", "--stamp"]) {
      const r = run(f, [flag, "backend"]);
      expect(r.code).toBe(2);
      expect(r.out).toContain("not the gate");
      expect(r.out).toContain("scripts/check.sh");
    }
    expect(existsSync(f.calls)).toBe(false); // nothing was sent anywhere
    const inGate = run(f, ["backend"], { MAIPAI_GATE_RUN: "1" });
    expect(inGate.code).toBe(2);
    expect(inGate.out).toContain("not the gate");
  });

  test("no remote configured: says what is missing and what to do, runs nothing", () => {
    const f = fixture();
    const r = run(f, ["backend"], { MAIPAI_REMOTE_TEST_HOST: "" });
    expect(r.code).toBe(2);
    expect(r.out).toContain("MAIPAI_REMOTE_TEST_HOST");
    expect(r.out).toContain("remote-test.env");
    expect(existsSync(f.calls)).toBe(false);
  });

  test("a suite run: syncs tracked files only, prints one result line, saves the log, passes the verdict through", () => {
    const f = fixture();
    const r = run(f, ["backend"]);
    expect(r.code).toBe(0);
    const line = r.out.trim().split("\n").at(-1)!;
    expect(line).toMatch(/^remote-test: PASS backend .*not a gate result.*data-scratch\/runs\/remote-test-/);
    const logs = readdirSync(join(f.repo, "data-scratch", "runs")).filter((n) => n.startsWith("remote-test-"));
    expect(logs.length).toBe(1);
    const files = readFileSync(`${f.calls}.files`, "utf-8");
    expect(files).toContain("backend/tests/a.test.ts");
    expect(files).not.toContain(".env"); // a secret-shaped file never leaves, even when tracked
    const calls = readFileSync(f.calls, "utf-8");
    expect(calls).toContain("core-core-v0.0.1"); // the pinned shared package folder goes too
    expect(calls).toMatch(/ssh .*example-remote/);
  });

  test("a failing remote run is FAIL with exit 1; an unreachable remote is never a test verdict", () => {
    const fail = fixture('echo "REMOTE-RC=1 PEAK-C=70"; exit 1');
    const a = run(fail, ["backend"]);
    expect(a.code).toBe(1);
    expect(a.out).toMatch(/remote-test: FAIL backend/);
    writeFileSync(join(fail.repo, "scripts", "jobs", "remote-test-untrusted.txt"), "# list\nbackend/tests/a.test.ts\tneeds a tool the remote lacks\n");
    const flagged = run(fail, ["backend/tests/a.test.ts"]);
    expect(flagged.code).toBe(1);
    expect(flagged.out).toContain("note: backend/tests/a.test.ts cannot be trusted on the remote: needs a tool the remote lacks");
    expect(flagged.out.trim().split("\n").at(-1)).toMatch(/^remote-test: FAIL/);
    const down = fixture("", true);
    const b = run(down, ["backend"]);
    expect(b.code).toBe(75);
    expect(b.out).toMatch(/remote-test: NOT RUN/);
    expect(b.out).not.toMatch(/PASS|FAIL backend/);
    const hot = fixture('echo "REMOTE-RC=143 PEAK-C=86 HOT=1"; exit 143');
    const c = run(hot, ["backend"]);
    expect(c.code).toBe(75);
    expect(c.out).toMatch(/remote-test: NOT RUN .*too hot/);
  });

  test("job cap: more than 8 shards is refused; two worktrees get separate remote folders", () => {
    const f = fixture();
    const r = run(f, ["backend", "--shards", "12"]);
    expect(r.code).toBe(2);
    expect(r.out).toContain("at most 8");
    run(f, ["backend"]);
    const other = join(f.root, "wt-b");
    Bun.spawnSync(["cp", "-R", f.repo, other]);
    run(f, ["backend"], {}, other);
    const trees = [...readFileSync(f.calls, "utf-8").matchAll(/TREE=(\S+)/g)].map((m) => m[1]);
    expect(new Set(trees).size).toBe(2);
  });

  test("named test files must sit in one workspace and exist", () => {
    const f = fixture();
    expect(run(f, ["backend/tests/a.test.ts"]).code).toBe(0);
    const r = run(f, ["backend/tests/missing.test.ts"]);
    expect(r.code).toBe(2);
    expect(r.out).toContain("missing.test.ts");
  });
});
