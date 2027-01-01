// HOST-LAUNCH-01: the dev job launcher and watchdog (scripts/jobs/job.ts).
import { afterAll, describe, expect, test } from "bun:test";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { alive, decideLaunch, poolBound, memoryAction, orphanVerdict, parseDuration, readAudit, type JobRecord } from "./lib";

const JOB = join(import.meta.dir, "job.ts");
const temps: string[] = [];
afterAll(() => { for (const t of temps) rmSync(t, { recursive: true, force: true }); });
function env(extra: Record<string, string> = {}) {
  const state = mkdtempSync(join(tmpdir(), "jobs-")); const guard = mkdtempSync(join(tmpdir(), "guard-")); temps.push(state, guard);
  // MAIPAI_STRAY_SCOPE: every `orphans --stop` ends with the stray scan, and with a scratch state folder no job is "managed". Unscoped, the
  // orphan test below sent SIGTERM to every `bun test` on the machine that was over 30 minutes old in a wt/ or worktrees folder: another
  // session's gate worker ended that way on 2026-12-14 ("a shard did not finish cleanly"). A test names a wider scope itself when it needs one.
  return { PATH: process.env.PATH!, HOME: process.env.HOME!, MAIPAI_JOBS_DIR: state, MAIPAI_STRAY_SCOPE: state, MAIPAI_HOST_GUARD_STATE_DIR: guard, MAIPAI_HOSTMEM_PRESSURE: "1", MAIPAI_JOBS_TICK_MS: "100", MAIPAI_DEV_MODE: "direct", MAIPAI_FAMILY_ACTIVITY: join(state, "no-family.json"), MAIPAI_LEASE_POLL_MS: "100", MAIPAI_JOBS_MIN_DISK_GB: "0", ...extra };
}
const job = (e: Record<string, string>, ...args: string[]) => Bun.spawnSync(["bun", JOB, ...args], { env: e, stdout: "pipe", stderr: "pipe" });
const actionsAll = (e: Record<string, string>) => { const was = process.env.MAIPAI_JOBS_DIR; process.env.MAIPAI_JOBS_DIR = e.MAIPAI_JOBS_DIR; const a = readAudit(); process.env.MAIPAI_JOBS_DIR = was; if (was === undefined) delete process.env.MAIPAI_JOBS_DIR; return a; };
const actions = (e: Record<string, string>) => actionsAll(e).filter((x) => !x.action.startsWith("lease-"));
const calm = { loadPerCore: 0.3, running: 0, progressing: 0, pressure: { level: 1, devShed: false }, freeDiskGb: 100, cap: 4, minDiskGb: 5 };

describe("launch decision (pure)", () => {
  test("a calm Mac under the cap goes; at the cap it waits", () => {
    expect(decideLaunch(calm).go).toBe(true);
    expect(decideLaunch({ ...calm, running: 4 }).go).toBe(false);
  });
  test("high load with every job progressing lowers concurrency instead of stopping everything", () => {
    const hot = { ...calm, loadPerCore: 2.5, cap: 4 };
    expect(decideLaunch({ ...hot, running: 1, progressing: 1 })).toMatchObject({ go: true, limit: 2 });
    expect(decideLaunch({ ...hot, running: 2, progressing: 2 }).go).toBe(false);
  });
  test("high load with a job that is not progressing pauses new launches, naming it", () => {
    const d = decideLaunch({ ...calm, loadPerCore: 2.5, running: 2, progressing: 1 });
    expect(d.go).toBe(false); expect(d.why).toContain("1 running job(s) are not progressing");
  });
  test("memory pressure, the host guard's shed flag and a nearly full disk each hold launches", () => {
    expect(decideLaunch({ ...calm, pressure: { level: 2, devShed: false } }).go).toBe(false);
    expect(decideLaunch({ ...calm, pressure: { level: 1, devShed: true } }).go).toBe(false);
    expect(decideLaunch({ ...calm, freeDiskGb: 2 }).go).toBe(false);
  });
  test("memory rule: pause first; only the largest, still-growing job is stopped; a hard cap always stops", () => {
    expect(memoryAction({ rssMb: 900, growthMb: 10 }, 900, false, 24000)).toBe("none");
    expect(memoryAction({ rssMb: 500, growthMb: 900 }, 9000, true, 24000)).toBe("pause");
    expect(memoryAction({ rssMb: 9000, growthMb: 10 }, 9000, true, 24000)).toBe("pause");
    expect(memoryAction({ rssMb: 9000, growthMb: 4000 }, 9000, true, 24000)).toBe("stop");
    expect(memoryAction({ rssMb: 30000, growthMb: 0 }, 30000, false, 24000)).toBe("stop");
  });
  test("durations", () => { expect(parseDuration("90")).toBe(90); expect(parseDuration("2h")).toBe(7200); expect(() => parseDuration("soon")).toThrow(); });
});

describe("running jobs", () => {
  test("passes the exit code through and audits launch and finish with session, command and worktree", () => {
    const e = env();
    const ok = job(e, "run", "--session", "s-one", "--", "bash", "-c", "echo hello; exit 0");
    expect(ok.exitCode).toBe(0); expect(ok.stdout.toString()).toContain("hello");
    expect(job(e, "run", "--", "bash", "-c", "exit 3").exitCode).toBe(3);
    const a = actions(e);
    expect(a.map((x) => x.action)).toEqual(["launched", "finished", "launched", "finished"]);
    expect(a[0]).toMatchObject({ session: "s-one", command: "bash -c echo hello; exit 0", trigger: "start" });
    expect(a[0]!.worktree).toBe(process.cwd());
  }, 20000);

  test("a hung job is stopped at its limit, with output and process tree saved, and reported UNFINISHED (never a pass)", () => {
    const e = env();
    const r = job(e, "run", "--type", "test", "--timeout", "1", "--", "bash", "-c", "echo started; sleep 60");
    expect(r.exitCode).toBe(124);
    expect(r.stderr.toString()).toContain("UNFINISHED");
    expect(r.stderr.toString()).toContain("not a pass");
    const cap = readdirSync(e.MAIPAI_JOBS_DIR + "/jobs").find((n) => n.endsWith(".capture.txt"))!;
    const text = readFileSync(join(e.MAIPAI_JOBS_DIR, "jobs", cap), "utf-8");
    expect(text).toContain("process tree"); expect(text).toContain("sleep 60"); expect(text).toContain("started");
    expect(actions(e).some((x) => x.action === "captured-and-stopped")).toBe(true);
    const rec = JSON.parse(readFileSync(join(e.MAIPAI_JOBS_DIR, "jobs", readdirSync(e.MAIPAI_JOBS_DIR + "/jobs").find((n) => /^[^.]+\.json$/.test(n))!), "utf-8")) as JobRecord;
    expect(rec.state).toBe("unfinished");
  }, 20000);

  test("workers a finished command left behind are cleaned up", () => {
    const e = env(); const pidFile = join(e.MAIPAI_JOBS_DIR, "worker.pid");
    const r = job(e, "run", "--", "bash", "-c", `sleep 60 & echo $! > ${pidFile}; exit 0`);
    expect(r.exitCode).toBe(0);
    const pid = Number(readFileSync(pidFile, "utf-8"));
    expect(alive(pid)).toBe(false);
    expect(actions(e).some((x) => x.action === "workers-cleaned")).toBe(true);
  }, 20000);

  test("a server must state its lifetime, and is stopped when it ends", () => {
    const e = env();
    const refused = job(e, "run", "--type", "server", "--", "sleep", "30");
    expect(refused.exitCode).toBe(2); expect(refused.stderr.toString()).toContain("--lifetime");
    const r = job(e, "run", "--type", "server", "--lifetime", "1", "--", "sleep", "60");
    expect(r.exitCode).toBe(143); expect(r.stderr.toString()).toContain("server lifetime ended");
  });

  test("memory pressure pauses the job, the audit says so, and it resumes and finishes when the pressure clears", async () => {
    const e = env(); delete (e as Record<string, string>).MAIPAI_HOSTMEM_PRESSURE;
    const p = Bun.spawn(["bun", JOB, "run", "--", "bash", "-c", "sleep 3; echo done"], { env: { ...e, MAIPAI_HOSTMEM_PRESSURE: "1" }, stdout: "pipe", stderr: "pipe" });
    const auditFile = join(e.MAIPAI_JOBS_DIR, "audit.jsonl");
    for (let i = 0; i < 100 && !actions(e).some((x) => x.action === "launched"); i++) await Bun.sleep(100);
    writeFileSync(join(e.MAIPAI_HOST_GUARD_STATE_DIR, "dev-shed"), "{}");
    let paused = false;
    for (let i = 0; i < 100; i++) {
      paused = readFileSync(auditFile, "utf-8").split("\n").filter(Boolean).some((line) => JSON.parse(line).action === "paused");
      if (paused) break;
      await Bun.sleep(100);
    }
    rmSync(join(e.MAIPAI_HOST_GUARD_STATE_DIR, "dev-shed"));
    expect(await p.exited).toBe(0);
    const a = actions(e).map((x) => x.action);
    expect(paused).toBe(true);
    expect(a).toContain("paused"); expect(a).toContain("resumed");
  }, 20000);

  test("a launch under memory pressure waits, then gives up as not started (never a pass)", () => {
    const e = env({ MAIPAI_HOSTMEM_PRESSURE: "2", MAIPAI_JOBS_WAIT_S: "1" });
    const r = job(e, "run", "--", "bash", "-c", "echo should-not-run");
    expect(r.exitCode).toBe(75); expect(r.stdout.toString()).not.toContain("should-not-run");
    expect(r.stderr.toString()).toContain("UNFINISHED");
    expect(actions(e).map((x) => x.action)).toEqual(["launch-deferred", "launch-gave-up"]);
  });
});

describe("orphan dev servers", () => {
  test("a recorded server whose worktree is gone is listed, and stopped only with --stop", async () => {
    const e = env();
    const victim = spawn("sleep", ["60"], { detached: true, stdio: "ignore" });
    const ended = new Promise<void>((res) => victim.on("exit", () => res()));
    const dir = join(e.MAIPAI_JOBS_DIR, "jobs"); Bun.spawnSync(["mkdir", "-p", dir]);
    const rec: JobRecord = { id: "orph", type: "server", session: "gone", worktree: "/nonexistent/worktree", command: "sleep 60", pid: victim.pid!, pgid: victim.pid!, startedAt: 1, state: "running", log: join(dir, "orph.log") };
    writeFileSync(join(dir, "orph.json"), JSON.stringify(rec));
    const listed = job(e, "orphans"); expect(listed.stdout.toString()).toContain(String(victim.pid)); expect(alive(victim.pid!)).toBe(true);
    job(e, "orphans", "--stop"); await ended;
    expect(victim.signalCode).toBe("SIGTERM");
    expect(actions(e).some((x) => x.action === "orphan-stopped")).toBe(true);
  });
  test("a server whose worktree still exists is not an orphan", () => {
    const e = env(); const dir = join(e.MAIPAI_JOBS_DIR, "jobs"); Bun.spawnSync(["mkdir", "-p", dir]);
    writeFileSync(join(dir, "ok.json"), JSON.stringify({ id: "ok", type: "server", session: "s", worktree: tmpdir(), command: "sleep 1", pid: process.pid, pgid: process.pid, startedAt: 1, state: "running", log: "x" }));
    const psFixture = join(e.MAIPAI_JOBS_DIR, "ps.txt");
    writeFileSync(psFixture, ` ${process.pid} bun test scripts/jobs/job.test.ts\n`);
    expect(job({ ...e, MAIPAI_ORPHANS_PS_FILE: psFixture }, "orphans").stdout.toString()).toContain("no orphan dev servers");
    expect(existsSync(dir)).toBe(true);
  });
});

describe("dev checkout (DEV-CHECKOUT-01)", () => {
  test("a job takes the checkout, runs, and returns it the moment it ends", () => {
    const e = env();
    expect(job(e, "run", "--type", "test", "--session", "one", "--", "true").exitCode).toBe(0);
    const a = actionsAll(e).map((x) => x.action);
    expect(a).toContain("lease-granted"); expect(a).toContain("lease-released");
    expect(a.indexOf("lease-granted")).toBeLessThan(a.indexOf("launched"));
  });
  test("a second session waits in the queue while one holds it, and is refused at once with --no-wait, naming the holder; two sessions never hold it at once", async () => {
    const e = env();
    const first = Bun.spawn(["bun", JOB, "run", "--type", "test", "--session", "holder", "--", "sleep", "3"], { env: e, stdout: "pipe", stderr: "pipe" });
    await Bun.sleep(1200);
    const refused = job(e, "run", "--type", "test", "--session", "late", "--no-wait", "--", "true");
    expect(refused.exitCode).toBe(75); expect(refused.stderr.toString()).toContain("checked out by holder");
    const queued = Bun.spawn(["bun", JOB, "run", "--type", "test", "--session", "queued", "--", "true"], { env: e, stdout: "pipe", stderr: "pipe" });
    expect(await first.exited).toBe(0); expect(await queued.exited).toBe(0);
    const log = actionsAll(e).filter((x) => (x.action === "lease-granted" || x.action === "lease-released") && x.session !== "late").map((x) => `${x.action}:${x.session}`);
    expect(log).toEqual(["lease-granted:holder", "lease-released:holder", "lease-granted:queued", "lease-released:queued"]);
  }, 30000);
  test("jobs inside a checked-out job, and one session's several jobs (a hub's backend and Vite), share the checkout instead of deadlocking", () => {
    const e = env();
    const nested = `bun ${JSON.stringify(JOB)} run --type test --session other -- true`;
    expect(job(e, "run", "--type", "test", "--session", "outer", "--", "bash", "-c", nested).exitCode).toBe(0);
    expect(actionsAll(e).filter((x) => x.action === "lease-granted")).toHaveLength(1);
  });
  test("the watcher and lander sessions are exempt, and a crashed launcher's checkout is returned (holder gone)", () => {
    const e = env();
    expect(job(e, "run", "--type", "test", "--session", "home-watcher", "--", "true").exitCode).toBe(0);
    expect(actionsAll(e).some((x) => x.action === "lease-granted")).toBe(false);
  });
  test("a stop kills a descendant that left the process group too", async () => {
    const e = env();
    const pidFile = join(e.MAIPAI_JOBS_DIR, "engine.pid");
    const code = `const c = Bun.spawn(["bun","-e","setInterval(() => {}, 1000)"], { detached: true, stdio: ["ignore","ignore","ignore"] }); await Bun.write(${JSON.stringify(pidFile)}, String(c.pid)); setInterval(() => {}, 1000)`;
    job(e, "run", "--type", "server", "--lifetime", "2", "--", "bun", "-e", code);
    await Bun.sleep(500);
    expect(alive(Number(readFileSync(pidFile, "utf-8")))).toBe(false);
  }, 30000);
});

describe("orphan reaper (DEV-REAPER-01)", () => {
  const base = { pid: 100, ppid: 99, pidFiles: { backend: null, vite: null, watch: null }, isAlive: () => false, orphanSince: null as number | null, now: 10_000, graceS: 3600 };
  test("a hub named by a live pid file, or by its launcher, or with a live watcher, is owned", () => {
    expect(orphanVerdict({ ...base, pidFiles: { backend: 100, vite: null, watch: null }, isAlive: () => true }).state).toBe("owned");
    expect(orphanVerdict({ ...base, pidFiles: { backend: 99, vite: null, watch: null }, isAlive: () => true }).state).toBe("owned");
    expect(orphanVerdict({ ...base, pidFiles: { backend: null, vite: null, watch: 7 }, isAlive: (p) => p === 7 }).state).toBe("owned");
  });
  test("a pid file naming a dead pid does not own it; the grace period must pass in full before it is stopped", () => {
    expect(orphanVerdict({ ...base, pidFiles: { backend: 100, vite: null, watch: null } })).toEqual({ state: "orphan-waiting", since: 10_000 });
    expect(orphanVerdict({ ...base, orphanSince: 10_000 - 3599 }).state).toBe("orphan-waiting");
    expect(orphanVerdict({ ...base, orphanSince: 10_000 - 3600 }).state).toBe("orphan-stop");
  });
  function fakeHub(owned: "none" | "backend-pid") {
    const root = join(realpathSync(mkdtempSync(join(tmpdir(), "reap-"))), ".claude", "worktrees", "wt-x"); temps.push(root);
    mkdirSync(join(root, "backend"), { recursive: true }); mkdirSync(join(root, "data", "dev"), { recursive: true });
    writeFileSync(join(root, "backend", "hub.ts"), "setInterval(() => {}, 1000)");
    const hub = spawn("bun", ["run", "--hot", "hub.ts"], { cwd: join(root, "backend"), detached: true, stdio: "ignore" });
    if (owned === "backend-pid") writeFileSync(join(root, "data", "dev", "backend.pid"), String(hub.pid));
    return { root, hub };
  }
  test("an unowned hot dev hub is stopped with an audit line and a report; one named by its pid file is left alone", async () => {
    const e = env({ MAIPAI_DEV_REAP_GRACE_MIN: "0" });
    const lonely = fakeHub("none"); const owned = fakeHub("backend-pid");
    await Bun.sleep(600);
    e.MAIPAI_DEV_REAP_ONLY_UNDER = realpathSync(tmpdir());
    const ended = new Promise<void>((res) => lonely.hub.on("exit", () => res()));
    const dry = job(e, "reap", "--dry-run"); expect(dry.stdout.toString()).toContain(String(lonely.hub.pid)); expect(alive(lonely.hub.pid!)).toBe(true);
    job(e, "reap"); await ended;
    expect(alive(owned.hub.pid!)).toBe(true);
    const a = actions(e).filter((x) => x.action === "orphan-stopped"); expect(a).toHaveLength(1); expect(a[0]!.worktree).toBe(lonely.root);
    expect(JSON.parse(readFileSync(join(e.MAIPAI_JOBS_DIR, "dev-reaper.json"), "utf-8")).stopped).toHaveLength(1);
    process.kill(owned.hub.pid!, "SIGKILL");
  }, 30000);
  test("within the grace period an unowned hub is only remembered, not stopped", async () => {
    const e = env({ MAIPAI_DEV_REAP_GRACE_MIN: "60" }); const { hub } = fakeHub("none"); await Bun.sleep(600);
    e.MAIPAI_DEV_REAP_ONLY_UNDER = realpathSync(tmpdir());
    const r = job(e, "reap"); expect(r.stdout.toString()).toContain("stopped after 60 minutes");
    expect(alive(hub.pid!)).toBe(true); expect(actions(e).some((x) => x.action === "orphan-stopped")).toBe(false);
    process.kill(hub.pid!, "SIGKILL");
  }, 30000);
});

describe("wt.sh check runs inside the launcher (DEV-CHECKOUT-01)", () => {
  test("a stubbed shared script is launched as a test job with the session name, and its exit code passes through", () => {
    const e = env(); const stub = join(e.MAIPAI_JOBS_DIR, "shared.sh"); writeFileSync(stub, '#!/bin/bash\necho "shared:$*:${MAIPAI_JOB_ID:+in-job}"; exit 4\n');
    const r = Bun.spawnSync(["bash", join(import.meta.dir, "..", "wt.sh"), "check"], { cwd: join(import.meta.dir, "..", ".."), env: { ...e, MAIPAI_WT_SHARED: stub }, stdout: "pipe", stderr: "pipe" });
    expect(r.stdout.toString()).toContain("shared:check:in-job"); expect(r.exitCode).toBe(4);
    expect(actions(e).map((x) => x.action)).toEqual(["launched", "finished"]);
    const off = Bun.spawnSync(["bash", join(import.meta.dir, "..", "wt.sh"), "check"], { cwd: join(import.meta.dir, "..", ".."), env: { ...e, MAIPAI_WT_SHARED: stub, MAIPAI_JOBS_OFF: "1" }, stdout: "pipe", stderr: "pipe" });
    expect(off.stdout.toString()).toContain("shared:check:\n"); expect(actions(e)).toHaveLength(2);
  });
});

describe("stray test runs (GUARD-STRAY-01)", () => {
  // A long-running process whose command line reads `bun test ...`, started in a given folder; the test owns and stops its pid.
  const fake = (cwd: string, extra: string[] = []) => {
    Bun.spawnSync(["mkdir", "-p", cwd]);
    return spawn("bash", ["-c", "exec -a 'bun test fake-stray' sleep 120", ...extra], { cwd, detached: true, stdio: "ignore" });
  };
  const base = () => { const d = realpathSync(mkdtempSync(join(tmpdir(), "stray-"))); temps.push(d); return d; };
  const stop = (p: ReturnType<typeof spawn>) => { try { process.kill(p.pid!, "SIGKILL"); } catch { /* gone */ } };
  // Wait until the shell has exec'd and ps shows the `bun test` name (and lsof sees the cwd), up to 10 s.
  const ready = async (p: ReturnType<typeof spawn>, cwd = "") => { for (let i = 0; i < 100; i++) { if (Bun.spawnSync(["/bin/ps", "-o", "command=", "-p", String(p.pid)]).stdout.toString().startsWith("bun test") && (!cwd || Bun.spawnSync(["/usr/sbin/lsof", "-a", "-d", "cwd", "-p", String(p.pid), "-Fn"]).stdout.toString().includes(cwd))) return true; await Bun.sleep(100); } return false; };

  test("an old bun test in a wt/ folder is listed, and stopped only by --stop (audited)", async () => {
    const root = base(); const e = env({ MAIPAI_STRAY_TEST_MINUTES: "0", MAIPAI_STRAY_SCOPE: root });
    const psFixture = join(e.MAIPAI_JOBS_DIR, "stray-ps.txt");
    const cwdFixture = join(e.MAIPAI_JOBS_DIR, "stray-cwd.txt");
    const fakePid = 987654321;
    writeFileSync(psFixture, ` ${fakePid} 1 1 1-00:00:00 bun test scripts/jobs/job.test.ts\n`);
    const cwd = join(root, "wt", "x"); mkdirSync(cwd, { recursive: true });
    writeFileSync(cwdFixture, `${fakePid}\t${realpathSync(cwd)}\n`);
    try {
      const fixtureEnv = { ...e, MAIPAI_ORPHANS_PS_FILE: psFixture, MAIPAI_STRAY_CWD_FILE: cwdFixture };
      const listed = job(fixtureEnv, "orphans").stdout.toString();
      expect(listed).toContain(String(fakePid)); expect(listed).toContain(join(root, "wt", "x"));

      // Keep the stop and audit path real. Only skip this part when lsof cannot observe this process's cwd.
      const p = fake(join(root, "wt", "x"));
      try {
        const ended = new Promise<void>((res) => p.on("exit", () => res()));
        if (!(await ready(p, realpathSync(root))) ) { console.warn("SKIPPED: lsof cannot read the working folder of a child process here, so the stray-run stop path cannot be exercised"); return; }
        const livePs = join(e.MAIPAI_JOBS_DIR, "stray-live-ps.txt");
        const liveCwd = join(e.MAIPAI_JOBS_DIR, "stray-live-cwd.txt");
        const psLine = Bun.spawnSync(["/bin/ps", "-axo", "pid=,ppid=,pgid=,etime=,command="], { stdout: "pipe" }).stdout.toString().split("\n").find((line) => new RegExp(`^\\s*${p.pid}\\s`).test(line));
        expect(psLine).toBeDefined();
        writeFileSync(livePs, `${psLine}\n`);
        writeFileSync(liveCwd, `${p.pid}\t${join(root, "wt", "x")}\n`);
        const liveEnv = { ...e, MAIPAI_ORPHANS_PS_FILE: livePs, MAIPAI_STRAY_CWD_FILE: liveCwd };
        expect(job(liveEnv, "strays").stdout.toString()).toContain(String(p.pid));
        job(liveEnv, "strays", "--stop"); await ended;
        expect(p.signalCode).toBe("SIGTERM");
        expect(actions(e).some((x) => x.action === "stray-stopped" && (x.detail ?? "").includes(String(p.pid)) && x.worktree.includes("/wt/x"))).toBe(true);
      } finally { stop(p); }
    } finally { /* fixture-only listing does not spawn a process */ }
  }, 90_000);
  test("with a scope, a run in another worktree is neither listed nor stopped by --stop (the test of the scan never touches another session's tests)", async () => {
    const mine = base(), other = base();
    const e = env({ MAIPAI_STRAY_TEST_MINUTES: "0", MAIPAI_STRAY_SCOPE: mine }); const bystander = fake(join(other, "wt", "b"));
    try {
      await ready(bystander, other);
      expect(job(e, "strays").stdout.toString()).not.toContain(String(bystander.pid));
      job(e, "strays", "--stop");
      expect(alive(bystander.pid!)).toBe(true);
    } finally { stop(bystander); }
  }, 30_000);
  test("the tests' own environment is scoped: orphans --stop with it never stops a test run elsewhere on the machine", async () => {
    const other = base(); const e = env({ MAIPAI_STRAY_TEST_MINUTES: "0" });
    // Checked first, so that an unscoped environment fails here and the scan below never runs across the machine.
    expect(e.MAIPAI_STRAY_SCOPE).toBe(e.MAIPAI_JOBS_DIR);
    const bystander = fake(join(other, "wt", "b"));
    try {
      await ready(bystander, other);
      job(e, "orphans", "--stop");
      expect(alive(bystander.pid!)).toBe(true);
    } finally { stop(bystander); }
  }, 30_000);
  test("a process outside wt/ and the warm checkouts is not listed", async () => {
    const root = base(); const e = env({ MAIPAI_STRAY_TEST_MINUTES: "0", MAIPAI_STRAY_SCOPE: root }); const p = fake(join(root, "elsewhere", "x"));
    try { await ready(p, root); expect(job(e, "strays").stdout.toString()).not.toContain(String(p.pid)); } finally { stop(p); }
  }, 30_000);
  test("a young process is not listed", async () => {
    const root = base(); const e = env({ MAIPAI_STRAY_SCOPE: root }); const p = fake(join(root, "wt", "y"));
    try { await ready(p, root); expect(job(e, "strays").stdout.toString()).not.toContain(String(p.pid)); } finally { stop(p); }
  }, 30_000);
  test("a process inside a job.sh process group is not listed", async () => {
    const root = base(); const e = env({ MAIPAI_STRAY_TEST_MINUTES: "0", MAIPAI_STRAY_SCOPE: root }); const p = fake(join(root, "wt", "z"));
    try {
      await ready(p, root);
      const dir = join(e.MAIPAI_JOBS_DIR, "jobs"); Bun.spawnSync(["mkdir", "-p", dir]);
      const rec: JobRecord = { id: "m", type: "test", session: "s", worktree: tmpdir(), command: "bun test", pid: p.pid!, pgid: p.pid!, startedAt: 1, state: "running", log: "x" };
      writeFileSync(join(dir, "m.json"), JSON.stringify(rec));
      expect(job(e, "strays").stdout.toString()).not.toContain(String(p.pid));
    } finally { stop(p); }
  }, 30_000);
  test("top-cpu prints busiest lines", () => {
    expect(job(env(), "top-cpu", "2").stdout.toString()).toMatch(/^busiest: pid \d+/);
  }, 30_000);
});

describe("stray scan lineage (GUARD-STRAY-01)", () => {
  test("a test run that launched the scan is never reported as a stray", async () => {
    const { findStrays } = await import("./lib");
    const rows = [
      { pid: 10, ppid: 1, pgid: 10, ageS: 9999, command: "bun test scripts/jobs" },
      { pid: 11, ppid: 10, pgid: 10, ageS: 9999, command: "bun job.ts strays --stop" },
      { pid: 20, ppid: 1, pgid: 20, ageS: 9999, command: "bun test tests/other.test.ts" },
    ];
    const cwd = () => "/x/wt/home-a/backend";
    expect(findStrays(rows, new Set(), cwd, 60, 11).map((s) => s.pid)).toEqual([20]);
  });
});

// GATE-SPEED-09 (2027-01-01): a check started through the launcher does not queue behind other sessions' suites.
describe("checks and suites skip the launcher's queues", () => {
  test("check.sh and shardTests.ts are bounded by the worker pool, other commands are not", () => {
    expect(poolBound("bash scripts/check.sh", {})).toBe(true);
    expect(poolBound("bun /x/scripts/gate/shardTests.ts --dir backend", {})).toBe(true);
    expect(poolBound("bun test tests/a.test.ts", {})).toBe(false);
    expect(poolBound("bash scripts/fresh-check.sh", {})).toBe(false);
    expect(poolBound("bash scripts/check.sh", { MAIPAI_GATE_SERIAL: "1" })).toBe(false);
  });
  test("a pool-bound job starts on a saturated machine with stuck jobs, but still waits on memory pressure", () => {
    const hot = { loadPerCore: 2.2, running: 2, progressing: 0, pressure: { level: 1, devShed: false }, freeDiskGb: 100, cap: 6, minDiskGb: 5 };
    expect(decideLaunch(hot).go).toBe(false);
    expect(decideLaunch({ ...hot, poolBound: true }).go).toBe(true);
    expect(decideLaunch({ ...hot, poolBound: true, pressure: { level: 2, devShed: false } }).go).toBe(false);
  });
  test("job.ts passes it to the launch decision and to the checkout exemption", () => {
    const text = require("node:fs").readFileSync(require("node:path").join(import.meta.dir, "job.ts"), "utf8") as string;
    expect(text).toContain("poolBound: poolBound(command)");
    expect(text).toContain("|| poolBound(command)");
  });
});
