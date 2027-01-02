import { describe, expect, test, beforeAll, afterAll } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { balance, chooseShardCount, jobWrapArgs, DEFERRED_EXIT, devShedActive, discoverTests, failedFiles, failedTests, FlakeLedger, landingActive, familyYield, niceWrap, capWrap, junitFileSeconds, parseStackBudget, parseSummary, pressureWaitMs, readShardLog, reserveWorkerSlot, run, sourceThrottleCap, workerSlotCount, TEST_TIMEOUT_MS, planSize, MAX_FILES_PER_PROCESS, slowFilesLine, workerBudget, POOL_LOAD_FLOOR } from "./shardTests";

describe("balance", () => {
  test("every file lands in exactly one shard", () => {
    const files = Array.from({ length: 23 }, (_, i) => `t${i}.test.ts`);
    const shards = balance(files, {}, 4);
    expect(shards.flat().sort()).toEqual([...files].sort());
  });

  test("a heavy file gets a shard to itself while light files share the rest", () => {
    const timings = { "big.test.ts": 100, "a.test.ts": 1, "b.test.ts": 1, "c.test.ts": 1 };
    const shards = balance(Object.keys(timings), timings, 2);
    expect(shards.find((s) => s.includes("big.test.ts"))).toEqual(["big.test.ts"]);
  });

  test("a file with no recorded time counts as the median, not zero", () => {
    const shards = balance(["new.test.ts", "a.test.ts", "b.test.ts"], { "a.test.ts": 5, "b.test.ts": 5 }, 3);
    expect(shards.length).toBe(3);
  });
});

describe("order inside a shard", () => {
  test("a file with no recorded time runs first so a new red test fails fast", () => {
    const [shard] = balance(["old.test.ts", "new.test.ts"], { "old.test.ts": 9 }, 1);
    expect(shard?.[0]).toBe("new.test.ts");
  });
});

describe("readShardLog", () => {
  test("a test's own stdout never hides bun's summary: stdout first, then the stderr report", () => {
    const dir = mkdtempSync(join(tmpdir(), "maipai-shard-log-"));
    try {
      const log = join(dir, "s0.log");
      writeFileSync(`${log}.out`, "Ran 1 test across 1 file. [9.00ms]\n");
      writeFileSync(log, " 82 pass\n 0 fail\nRan 82 tests across 9 files. [2.41s]\n");
      expect(parseSummary(readShardLog(log))).toEqual({ pass: 82, fail: 0, tests: 82, files: 9 });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("chooseShardCount", () => {
  test("minShards raises the load floor but never beyond the file count", () => {
    const base = { cores: 18, freeGb: 100, files: 100, load: 45 };
    expect(chooseShardCount({ ...base })).toBe(2);
    expect(chooseShardCount({ ...base, minShards: 8 })).toBe(8);
    expect(chooseShardCount({ ...base, minShards: 8, files: 3 })).toBe(3);
  });
  test("a loaded host gets fewer workers: cores left after the load, never below two, no cap when the load is unknown", () => {
    const base = { cores: 18, freeGb: 100, files: 100 };
    expect(chooseShardCount({ ...base })).toBe(16);
    expect(chooseShardCount({ ...base, load: 4 })).toBe(14);
    expect(chooseShardCount({ ...base, load: 90 })).toBe(2);
    expect(chooseShardCount({ ...base, load: Number.NaN })).toBe(16);
    expect(chooseShardCount({ ...base, env: "10", load: 70 })).toBe(2);
  });
  test("MAIPAI_GATE_SHARDS wins, but never exceeds the file count", () => {
    expect(chooseShardCount({ env: "6", cores: 14, freeGb: 20, files: 100 })).toBe(6);
    expect(chooseShardCount({ env: "6", cores: 14, freeGb: 20, files: 2 })).toBe(2);
  });

  test("engine and OS reserves cap forced workers to reclaimable memory", () => {
    expect(chooseShardCount({ env: "12", cores: 14, freeGb: 4.5, totalGb: 24, engineGb: 9, osReserveGb: 3, files: 100, gbPerShard: 1.5 })).toBe(3);
  });

  test("memory caps the count using the conservative worker peak", () => {
    expect(chooseShardCount({ cores: 14, freeGb: 1.7, files: 100, gbPerShard: 1.25 })).toBe(1);
  });

  test("cores cap it at cores minus 2, and it is never below 1", () => {
    expect(chooseShardCount({ cores: 8, freeGb: 64, files: 100 })).toBe(6);
    expect(chooseShardCount({ cores: 1, freeGb: 0.1, files: 100 })).toBe(1);
  });

  test("uses the 16 worker ceiling on a well-provisioned machine", () => {
    expect(chooseShardCount({ cores: 18, freeGb: 90, totalGb: 128, files: 300 })).toBe(16);
  });

  test("memory still caps workers on a small machine", () => {
    expect(chooseShardCount({ cores: 10, freeGb: 4, totalGb: 16, engineGb: 6, osReserveGb: 3, files: 300, gbPerShard: 1.5 })).toBe(2);
  });
});

describe("Stack memory reserve", () => {
  test("adds measured resident peaks and falls back when any loaded role is unmeasured", () => {
    expect(parseStackBudget({ loaded: [{ peakBytes: 1024 ** 3, measured: true }, { peakBytes: 512 * 1024 ** 2, measured: true }] })).toBe(1.5);
    expect(parseStackBudget({ loaded: [{ peakBytes: 1024 ** 3, measured: false }] })).toBe(8);
    expect(parseStackBudget({ loaded: null })).toBe(8);
  });
});

describe("shared worker slots", () => {
  test("the runner-wide semaphore is atomic and refuses the first slot above budget", () => {
    const directory = mkdtempSync(join(tmpdir(), "maipai-worker-slots-"));
    try {
      const slots = Array.from({ length: 3 }, () => reserveWorkerSlot(directory, 3));
      expect(slots.every((slot) => typeof slot === "string")).toBe(true);
      expect(workerSlotCount(directory)).toBe(3);
      expect(reserveWorkerSlot(directory, 3)).toBeNull();
      rmSync(slots[0] as string, { force: true });
      expect(workerSlotCount(directory)).toBe(2);
      expect(reserveWorkerSlot(directory, 3)).not.toBeNull();
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });
});

describe("parsing", () => {
  test("parseSummary reads bun's closing lines", () => {
    const out = " 12 pass\n 1 fail\n 30 expect() calls\nRan 13 tests across 3 files. [1.2s]\n";
    expect(parseSummary(out)).toEqual({ pass: 12, fail: 1, tests: 13, files: 3 });
  });

  test("parseSummary uses the final footer after a nested bun summary", () => {
    const out = "Ran 2 tests across 1 files. [0.1s]\n 76 pass\n 0 fail\nRan 76 tests across 8 files. [4.2s]\n";
    expect(parseSummary(out).files).toBe(8);
  });

  test("failedTests names each red test", () => {
    expect(failedTests("(pass) a\n(fail) b > c [3ms]\n")).toEqual(["(fail) b > c [3ms]"]);
  });

  test("failedFiles attributes failures to distinct bun file headers in order", () => {
    const output = "tests/first.test.ts:\n(fail) first failure [1ms]\n(fail) second failure [2ms]\ntests/clean.test.ts:\n(pass) clean [1ms]\ntests/last.test.ts:\n(fail) third failure [3ms]\n";
    expect(failedFiles(output)).toEqual(["tests/first.test.ts", "tests/last.test.ts"]);
  });

  test("failedFiles does not blame the last file for bun's end-of-run recap of earlier failures", () => {
    const output = "tests/seed.test.ts:\n(fail) (unnamed) [3042.78ms]\n\ntests/triviaSource.test.ts:\n(pass) trivia > ok [1ms]\n\n 8 pass\n 1 fail\nRan 9 tests across 2 files.\n\n1 tests failed:\n(fail) (unnamed) [2437.83ms]\n";
    expect(failedFiles(output)).toEqual(["tests/seed.test.ts"]);
  });

  test("junitFileSeconds sums testcase times per file", () => {
    const xml = `<testcase name="a" classname="x" time="0.5" file="tests/a.test.ts" line="1" />
<testcase name="b" classname="x" time="1.25" file="tests/a.test.ts" line="2" />
<testcase name="c" classname="x" time="2" file="tests/b.test.ts" line="2" />`;
    expect(junitFileSeconds(xml)).toEqual({ "tests/a.test.ts": 1.75, "tests/b.test.ts": 2 });
  });
});

describe("run: the gate's pass/fail meaning", () => {
  const fixtureBudget = {
    engineGb: 0,
    gbPerShard: 1,
    resourceProbe: () => ({ reclaimableGb: 64, totalGb: 64, pressureLevel: 0 }),
    sleep: async () => {},
  };

  function fixture(body: Record<string, string>): string {
    const dir = mkdtempSync(join(tmpdir(), "maipai-shard-fixture-"));
    mkdirSync(join(dir, "tests"));
    for (const [name, src] of Object.entries(body)) writeFileSync(join(dir, "tests", name), src);
    return dir;
  }

  function ledger(dir: string, testName: string, file = "tests/a.test.ts"): FlakeLedger {
    const today = new Date().toISOString().slice(0, 10);
    const deadline = new Date(Date.parse(`${today}T00:00:00Z`) + 7 * 86400000).toISOString().slice(0, 10);
    return { version: 2, flakes: [{ workspace: dir.split("/").at(-1)!, file, test: testName, owner: "codex-a", date_added: today, deadline, cause: "unknown", log: "/tmp/flake.log", issue: 1 }], serial: {}, skipped: [] };
  }

  // These cases drive their own probes and clock: the real "a person is using the hub" and "a landing is running" signals of this
  // machine stay out (a case that needs one sets its own).
  const inherited = { family: process.env.MAIPAI_GATE_FAMILY_YIELD, landing: process.env.MAIPAI_GATE_YIELD_FILE };
  beforeAll(() => { process.env.MAIPAI_GATE_FAMILY_YIELD = "off"; delete process.env.MAIPAI_GATE_YIELD_FILE; });
  afterAll(() => {
    if (inherited.family === undefined) delete process.env.MAIPAI_GATE_FAMILY_YIELD; else process.env.MAIPAI_GATE_FAMILY_YIELD = inherited.family;
    if (inherited.landing !== undefined) process.env.MAIPAI_GATE_YIELD_FILE = inherited.landing;
  });

  async function quietRun(options: Parameters<typeof run>[0]): Promise<number> {
    const stdout = process.stdout.write;
    const stderr = process.stderr.write;
    const log = console.log;
    const error = console.error;
    process.stdout.write = (() => true) as typeof process.stdout.write;
    process.stderr.write = (() => true) as typeof process.stderr.write;
    console.log = () => {};
    console.error = () => {};
    try { return await run({ ...fixtureBudget, ...options }); }
    finally { process.stdout.write = stdout; process.stderr.write = stderr; console.log = log; console.error = error; }
  }

  test("discoverTests finds test files under the root only", () => {
    const dir = fixture({ "a.test.ts": "", "helper.ts": "" });
    try {
      expect(discoverTests(dir, "tests")).toEqual(["tests/a.test.ts"]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("discoverTests takes a comma list of roots and skips a missing one", () => {
    const dir = fixture({ "b.test.ts": "" });
    mkdirSync(join(dir, "src"));
    writeFileSync(join(dir, "src", "c.test.ts"), "");
    try {
      expect(discoverTests(dir, "tests,src,nope")).toEqual(["src/c.test.ts", "tests/b.test.ts"]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("all green returns 0", async () => {
    const dir = fixture({
      "a.test.ts": `import {test,expect} from "bun:test"; test("a",()=>expect(1).toBe(1));`,
      "b.test.ts": `import {test,expect} from "bun:test"; test("b",()=>expect(2).toBe(2));`,
    });
    try {
      expect(await run({ ...fixtureBudget, dir, root: "tests", shards: 2, timingsPath: join(dir, "t.json") })).toBe(0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("KIWIX-LEAK-01: a sidecar a test left running in its shard's temp folder does not outlive the run", async () => {
    const pidFile = join(tmpdir(), `maipai-sidecar-pid-${process.pid}-${Date.now()}`);
    const dir = fixture({
      "sidecar.test.ts": `import {test} from "bun:test"; import {writeFileSync} from "node:fs";
        test("starts a stand-in kiwix-serve and never stops it", () => {
          const child = Bun.spawn(["sh", "-c", "sleep 20; :", "kiwix-serve", "--library", process.env.TMPDIR + "/reference/library.xml"], { detached: true, stdio: ["ignore", "ignore", "ignore"] });
          child.unref();
          writeFileSync(${JSON.stringify(pidFile)}, String(child.pid));
        });`,
    });
    let pid = 0;
    try {
      expect(await quietRun({ dir, root: "tests", shards: 1, timingsPath: join(dir, "t.json") })).toBe(0);
      pid = Number(readFileSync(pidFile, "utf8"));
      expect(pid).toBeGreaterThan(0);
      let alive = true;
      for (let i = 0; i < 20 && alive; i += 1) {
        try { process.kill(pid, 0); await Bun.sleep(100); } catch { alive = false; }
      }
      expect(alive).toBe(false);
    } finally {
      if (pid > 0) { try { process.kill(pid, "SIGKILL"); } catch { /* already gone */ } }
      rmSync(pidFile, { force: true });
      rmSync(dir, { recursive: true, force: true });
    }
  }, 60_000);

  test("pressure level 2 with no room for two worker peaks pauses every new shard until pressure falls", async () => {
    const marker = join(tmpdir(), `maipai-pressure-${Date.now()}`);
    const dir = fixture(Object.fromEntries(Array.from({ length: 3 }, (_, index) => [`w${index}.test.ts`,
      `import {test} from "bun:test"; import {writeFileSync} from "node:fs"; test("worker ${index}",()=>writeFileSync(${JSON.stringify(`${marker}-${index}`)},"started"));`,
    ])));
    const levels = [0, 2, 2, 0, 0, 0];
    let pauses = 0;
    const previous = process.env.MAIPAI_GATE_SHARDS;
    delete process.env.MAIPAI_GATE_SHARDS;
    try {
      expect(await quietRun({
        dir,
        root: "tests",
        shards: 3,
        timingsPath: join(dir, "t.json"),
        engineGb: 0,
        gbPerShard: 1,
        resourceProbe: () => { const level = levels.shift() ?? 0; return { reclaimableGb: level >= 2 ? 1 : 16, totalGb: 16, pressureLevel: level }; },
        sleep: async () => {
          pauses += 1;
          expect([0, 1, 2].every((index) => !existsSync(`${marker}-${index}`))).toBe(true);
        },
      })).toBe(0);
      expect(pauses).toBe(2);
      expect([0, 1, 2].every((index) => existsSync(`${marker}-${index}`))).toBe(true);
    } finally {
      if (previous === undefined) delete process.env.MAIPAI_GATE_SHARDS;
      else process.env.MAIPAI_GATE_SHARDS = previous;
      rmSync(dir, { recursive: true, force: true });
      for (let index = 0; index < 3; index += 1) rmSync(`${marker}-${index}`, { force: true });
    }
  });

  test("HOST-GUARD-09: under pressure with room, the run sheds to one worker at a time and still passes", async () => {
    const dir = fixture(Object.fromEntries(Array.from({ length: 4 }, (_, index) => [`s${index}.test.ts`,
      `import {test} from "bun:test"; test("s${index}",async()=>Bun.sleep(100));`,
    ])));
    let running = 0; let most = 0;
    const slots = mkdtempSync(join(tmpdir(), "maipai-shed-"));
    try {
      expect(await quietRun({
        dir, root: "tests", shards: 4, timingsPath: join(dir, "t.json"), engineGb: 0, gbPerShard: 1, workerSlotsDir: slots,
        resourceProbe: () => { running = readdirSync(slots).filter((n) => n.startsWith("slot-")).length; most = Math.max(most, running); return { reclaimableGb: 16, totalGb: 16, pressureLevel: 2 }; },
        sleep: async () => {},
      })).toBe(0);
      expect(most).toBeLessThanOrEqual(1);
    } finally {
      rmSync(dir, { recursive: true, force: true }); rmSync(slots, { recursive: true, force: true });
    }
  });

  test("HOST-GUARD-09: pressure that lasts past the wait exits 75 (deferred), never hangs and never passes", async () => {
    const dir = fixture({ "a.test.ts": `import {test} from "bun:test"; test("a",()=>{});`, "b.test.ts": `import {test} from "bun:test"; test("b",()=>{});` });
    let clock = 0; let sleeps = 0;
    const lines: string[] = [];
    const log = console.log;
    console.log = (...args: unknown[]) => { lines.push(args.join(" ")); };
    try {
      const code = await run({
        dir, root: "tests", shards: 2, timingsPath: join(dir, "t.json"), engineGb: 0, gbPerShard: 1,
        resourceProbe: () => ({ reclaimableGb: 1, totalGb: 16, pressureLevel: 2 }),
        now: () => clock,
        sleep: async (ms) => { sleeps += 1; clock += ms; },
      });
      expect(code).toBe(DEFERRED_EXIT);
      expect(sleeps).toBeGreaterThanOrEqual(299);
      expect(sleeps).toBeLessThanOrEqual(302);
      expect(lines.some((l) => l.startsWith("shard: deferred (memory): ") && l.includes("not a pass"))).toBe(true);
    } finally {
      console.log = log;
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("HOST-GUARD-09: dev-shed arriving mid-run stops NEW shards only; a running shard finishes, then the run defers", async () => {
    const marker = join(tmpdir(), `maipai-newonly-${Date.now()}`);
    const dir = fixture(Object.fromEntries(Array.from({ length: 2 }, (_, index) => [`n${index}.test.ts`,
      `import {test} from "bun:test"; import {writeFileSync} from "node:fs"; test("n${index}",async()=>{await Bun.sleep(300); writeFileSync(${JSON.stringify(`${marker}-${index}`)},"done");});`,
    ])));
    let probes = 0; let clock = 0;
    try {
      const code = await quietRun({
        dir, root: "tests", shards: 2, timingsPath: join(dir, "t.json"), engineGb: 0, gbPerShard: 1,
        // The first two readings (start, first launch) are calm; then the guard sets dev-shed while shard 1 runs.
        resourceProbe: () => { probes += 1; return { reclaimableGb: probes > 2 ? 1 : 16, totalGb: 16, pressureLevel: 1, devShed: probes > 2 }; },
        now: () => clock, sleep: async (ms) => { clock += ms; },
      });
      expect(code).toBe(DEFERRED_EXIT);
      expect(existsSync(`${marker}-0`) !== existsSync(`${marker}-1`)).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
      for (let index = 0; index < 2; index += 1) rmSync(`${marker}-${index}`, { force: true });
    }
  });

  test("LOCK-LANDING-01: landingActive needs the variable and a fresh file; a stale or missing file does not yield", () => {
    const dir = mkdtempSync(join(tmpdir(), "maipai-yield-"));
    try {
      const file = join(dir, "current-entry");
      expect(landingActive({} as never)).toBe(false);
      expect(landingActive({ MAIPAI_GATE_YIELD_FILE: file } as never)).toBe(false);
      writeFileSync(file, "wt/x\t1\t1\tstatic check\n");
      expect(landingActive({ MAIPAI_GATE_YIELD_FILE: file } as never)).toBe(true);
      expect(landingActive({ MAIPAI_GATE_YIELD_FILE: file } as never, Date.now() + 21 * 60_000)).toBe(false);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  test("LOCK-LANDING-01: while a landing runs no new worker starts, for at most the yield budget, then the suite runs on", async () => {
    const dir = fixture({ "a.test.ts": `import {test} from "bun:test"; import {writeFileSync} from "node:fs"; test("a",()=>{writeFileSync(process.env.YIELD_MARKER!,"ran");});` });
    const state = mkdtempSync(join(tmpdir(), "maipai-yield-run-"));
    const marker = join(state, "marker");
    const saved = { f: process.env.MAIPAI_GATE_YIELD_FILE, m: process.env.MAIPAI_GATE_YIELD_MAX, k: process.env.YIELD_MARKER };
    writeFileSync(join(state, "current-entry"), "wt/x\t1\t1\tstatic check\n");
    process.env.MAIPAI_GATE_YIELD_FILE = join(state, "current-entry"); process.env.MAIPAI_GATE_YIELD_MAX = "3"; process.env.YIELD_MARKER = marker;
    let clock = Date.now(); const ranDuringPause: boolean[] = [];
    try {
      const code = await quietRun({
        dir, root: "tests", shards: 1, timingsPath: join(dir, "t.json"), engineGb: 0, gbPerShard: 1,
        resourceProbe: () => ({ reclaimableGb: 16, totalGb: 16, pressureLevel: 1 }),
        now: () => clock, sleep: async (ms) => { ranDuringPause.push(existsSync(marker)); clock += ms; },
      });
      expect(code).toBe(0);
      expect(ranDuringPause.length).toBeGreaterThanOrEqual(3);
      expect(ranDuringPause.every((ran) => !ran)).toBe(true);
      expect(existsSync(marker)).toBe(true);
    } finally {
      for (const [key, value] of [["MAIPAI_GATE_YIELD_FILE", saved.f], ["MAIPAI_GATE_YIELD_MAX", saved.m], ["YIELD_MARKER", saved.k]] as const) { if (value === undefined) delete process.env[key]; else process.env[key] = value; }
      rmSync(dir, { recursive: true, force: true }); rmSync(state, { recursive: true, force: true });
    }
  });

  test("HOST-GUARD-09: the host guard's dev-shed flag defers like pressure; a stale flag does not", async () => {
    const dir = fixture({ "a.test.ts": `import {test} from "bun:test"; test("a",()=>{});` });
    let clock = 0;
    try {
      expect(await quietRun({
        dir, root: "tests", shards: 1, timingsPath: join(dir, "t.json"), engineGb: 0, gbPerShard: 1,
        resourceProbe: () => ({ reclaimableGb: 1, totalGb: 16, pressureLevel: 1, devShed: true }),
        now: () => clock, sleep: async (ms) => { clock += ms; },
      })).toBe(DEFERRED_EXIT);
    } finally { rmSync(dir, { recursive: true, force: true }); }
    const state = mkdtempSync(join(tmpdir(), "maipai-devshed-"));
    try {
      expect(devShedActive(state)).toBe(false);
      writeFileSync(join(state, "dev-shed"), "{}");
      expect(devShedActive(state)).toBe(true);
      expect(devShedActive(state, Date.now() + 11 * 60_000)).toBe(false);
    } finally { rmSync(state, { recursive: true, force: true }); }
  });

  test("HOST-GUARD-09: the wait is clamped and the source throttle flag halves the worker cap while fresh", () => {
    expect(pressureWaitMs(undefined)).toBe(300_000);
    expect(pressureWaitMs("abc")).toBe(300_000);
    expect(pressureWaitMs("99999")).toBe(3_600_000);
    const state = mkdtempSync(join(tmpdir(), "maipai-throttle-"));
    try {
      expect(sourceThrottleCap(8, state, {})).toBe(8);
      writeFileSync(join(state, "source-throttle"), "{}");
      expect(sourceThrottleCap(8, state, {})).toBe(4);
      expect(sourceThrottleCap(1, state, {})).toBe(1);
      expect(sourceThrottleCap(8, state, { MAIPAI_GATE_SOURCE_THROTTLE: "off" })).toBe(8);
      expect(sourceThrottleCap(8, state, {}, Date.now() + 11 * 60_000)).toBe(8);
    } finally { rmSync(state, { recursive: true, force: true }); }
  });

  test("concurrent workspace runners share one memory budget", async () => {
    const slotsDir = mkdtempSync(join(tmpdir(), "maipai-shared-workers-"));
    const first = fixture(Object.fromEntries(Array.from({ length: 4 }, (_, index) => [`a${index}.test.ts`,
      `import {test} from "bun:test"; test("a${index}",async()=>Bun.sleep(150));`,
    ])));
    const second = fixture(Object.fromEntries(Array.from({ length: 4 }, (_, index) => [`b${index}.test.ts`,
      `import {test} from "bun:test"; test("b${index}",async()=>Bun.sleep(150));`,
    ])));
    let maxSlotsSeen = 0;
    const resourceProbe = () => {
      const slots = readdirSync(slotsDir).filter((name) => name.startsWith("slot-")).length;
      maxSlotsSeen = Math.max(maxSlotsSeen, slots);
      return { reclaimableGb: 5, totalGb: 8, pressureLevel: 0 };
    };
    const options = (dir: string) => ({
      dir,
      root: "tests",
      shards: 4,
      timingsPath: join(dir, "timings.json"),
      engineGb: 0,
      gbPerShard: 2.5,
      resourceProbe,
      workerSlotsDir: slotsDir,
    });
    try {
      expect(await Promise.all([run(options(first)), run(options(second))])).toEqual([0, 0]);
      expect(maxSlotsSeen).toBe(2);
      expect(readdirSync(slotsDir).filter((name) => name.startsWith("slot-")).length).toBe(0);
    } finally {
      rmSync(first, { recursive: true, force: true });
      rmSync(second, { recursive: true, force: true });
      rmSync(slotsDir, { recursive: true, force: true });
    }
  });

  test("one failing test in any shard returns non-zero", async () => {
    const dir = fixture({
      "a.test.ts": `import {test,expect} from "bun:test"; test("a",()=>expect(1).toBe(1));`,
      "b.test.ts": `import {test,expect} from "bun:test"; test("deliberately red",()=>expect(1).toBe(2));`,
    });
    try {
      expect(await quietRun({ dir, root: "tests", shards: 2, timingsPath: join(dir, "t.json") })).not.toBe(0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("an unlisted failure lets the other shards finish", async () => {
    const dir = fixture({ "a.test.ts": "", "b.test.ts": "" });
    const marker = join(dir, "sibling-finished");
    writeFileSync(join(dir, "tests/a.test.ts"), `import {test,expect} from "bun:test"; test("unlisted red",()=>expect(1).toBe(2));`);
    writeFileSync(join(dir, "tests/b.test.ts"), `import {test} from "bun:test"; import {writeFileSync} from "node:fs"; test("long sibling",async()=>{await Bun.sleep(1000);writeFileSync(${JSON.stringify(marker)},"done")});`);
    try {
      expect(await quietRun({ dir, root: "tests", shards: 2, timingsPath: join(dir, "t.json"), changedFiles: [] })).not.toBe(0);
      expect(existsSync(marker)).toBe(true);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  test("an unlisted shard failure that passes alone is recorded and green", async () => {
    const dir = fixture({ "a.test.ts": "", "b.test.ts": "" });
    const marker = join(dir, "first-run");
    const aPath = join(dir, "tests/a.test.ts");
    writeFileSync(aPath, `import {test,expect} from "bun:test"; import {existsSync,writeFileSync} from "node:fs"; test("unlisted once",()=>{if(!existsSync(${JSON.stringify(marker)})){writeFileSync(${JSON.stringify(marker)},"seen"); expect(1).toBe(2)} expect(1).toBe(1)});`);
    writeFileSync(join(dir, "tests/b.test.ts"), `import {test,expect} from "bun:test"; test("sibling",()=>expect(1).toBe(1));`);
    const log = join(dir, "events.tsv");
    const messages: string[] = [];
    const originalLog = console.log;
    console.log = (...args: unknown[]) => messages.push(args.join(" "));
    try {
      expect(await run({ ...fixtureBudget, dir, root: "tests", shards: 2, timingsPath: join(dir, "t.json"), ledger: { version: 2, flakes: [], serial: {}, skipped: [] }, changedFiles: [], failureLog: log })).toBe(0);
      expect(messages.join("\n")).toContain("FLAKY-UNLISTED ");
      expect(readFileSync(log, "utf8")).toContain("flaky\t");
    } finally { console.log = originalLog; rmSync(dir, { recursive: true, force: true }); }
  });

  test("a worker killed before its summary stays red and the gate says which worker, how it ended and where", async () => {
    const dir = fixture({ "a.test.ts": "", "b.test.ts": "" });
    const marker = join(dir, "first-run");
    // First run: one test fails, then the process is killed. Alone (the rerun) the file passes, so only the missing summary keeps the run red.
    writeFileSync(join(dir, "tests/a.test.ts"), `import {test,expect} from "bun:test"; import {existsSync,writeFileSync} from "node:fs"; const first=!existsSync(${JSON.stringify(marker)}); test("fails once",()=>{if(first){writeFileSync(${JSON.stringify(marker)},"seen"); expect(1).toBe(2)}}); test("then the worker is killed",()=>{if(first){console.log("about to die"); process.kill(process.pid,"SIGKILL")}});`);
    writeFileSync(join(dir, "tests/b.test.ts"), `import {test,expect} from "bun:test"; test("sibling",()=>expect(1).toBe(1));`);
    const messages: string[] = [];
    const originalLog = console.log;
    console.log = (...args: unknown[]) => messages.push(args.join(" "));
    try {
      expect(await run({ ...fixtureBudget, dir, root: "tests", shards: 2, timingsPath: join(dir, "t.json"), ledger: { version: 2, flakes: [], serial: {}, skipped: [] }, changedFiles: [] })).toBe(1);
      const said = messages.join("\n");
      expect(said).toContain("a shard did not finish cleanly");
      expect(said).toMatch(/worker [12]\/2 was stopped by SIGKILL and reported 0 of its 1 files/);
      expect(said).toContain("the last test file it named: tests/a.test.ts");
    } finally { console.log = originalLog; rmSync(dir, { recursive: true, force: true }); }
  });

  test("an unlisted file that fails alone remains red", async () => {
    const dir = fixture({ "a.test.ts": `import {test,expect} from "bun:test"; test("always red",()=>expect(1).toBe(2));` });
    try { expect(await quietRun({ dir, root: "tests", shards: 1, timingsPath: join(dir, "t.json"), ledger: { version: 2, flakes: [], serial: {}, skipped: [] }, changedFiles: [] })).not.toBe(0); }
    finally { rmSync(dir, { recursive: true, force: true }); }
  });

  test("a listed failure lets all shards finish, reruns that test once, and records FLAKY", async () => {
    const dir = fixture({ "a.test.ts": "", "b.test.ts": "" });
    const marker = join(dir, "first-run");
    const other = join(dir, "other-ran");
    const aPath = join(dir, "tests/a.test.ts");
    const bPath = join(dir, "tests/b.test.ts");
    writeFileSync(aPath, `import {test,expect} from "bun:test"; import {existsSync,writeFileSync} from "node:fs"; test("flaky once",()=>{if(!existsSync(${JSON.stringify(marker)})){writeFileSync(${JSON.stringify(marker)},"seen"); expect(1).toBe(2)} expect(1).toBe(1)});`);
    writeFileSync(bPath, `import {test} from "bun:test"; import {writeFileSync} from "node:fs"; test("other shard runs",()=>writeFileSync(${JSON.stringify(other)},"ran"));`);
    const log = join(dir, "events.tsv");
    const messages: string[] = [];
    const originalLog = console.log;
    console.log = (...args: unknown[]) => messages.push(args.join(" "));
    try {
      expect(await run({ ...fixtureBudget, dir, root: "tests", shards: 2, timingsPath: join(dir, "t.json"), ledger: ledger(dir, "flaky once"), failureLog: log, changedFiles: [] })).toBe(0);
      expect(existsSync(other)).toBe(true);
      expect(readFileSync(log, "utf8")).toContain("flaky\t");
      expect(messages.join("\n")).toContain("FLAKY");
    } finally { console.log = originalLog; rmSync(dir, { recursive: true, force: true }); }
  });

  test("an expired listed failure is treated as unlisted and red", async () => {
    const dir = fixture({ "a.test.ts": `import {test,expect} from "bun:test"; test("expired red",()=>expect(1).toBe(2));` });
    const l = ledger(dir, "expired red");
    l.flakes[0]!.date_added = "2026-01-01";
    l.flakes[0]!.deadline = "2026-01-08";
    try { expect(await quietRun({ dir, root: "tests", shards: 1, timingsPath: join(dir, "t.json"), ledger: l, changedFiles: [] })).not.toBe(0); }
    finally { rmSync(dir, { recursive: true, force: true }); }
  });

  test("a listed failure nested in a describe is rerun by bun's space-joined name (#216)", async () => {
    const dir = fixture({ "a.test.ts": "" });
    const marker = join(dir, "first-run");
    writeFileSync(join(dir, "tests/a.test.ts"), `import {describe,test,expect} from "bun:test"; import {existsSync,writeFileSync} from "node:fs"; describe("group: a suite", () => { test("flaky nested",()=>{if(!existsSync(${JSON.stringify(marker)})){writeFileSync(${JSON.stringify(marker)},"seen"); expect(1).toBe(2)} expect(1).toBe(1)}); });`);
    // Always hand run() its own failure log here: without one it appends
    // to the GATE_FAILURE_LOG of the gate running this very test, and the
    // gate stopped its other leg on that line (rc=143, 2026-10-16).
    const log = join(dir, "failures.tsv");
    const messages: string[] = [];
    const originalLog = console.log;
    console.log = (...args: unknown[]) => messages.push(args.join(" "));
    try {
      expect(await run({ ...fixtureBudget, dir, root: "tests", shards: 1, timingsPath: join(dir, "t.json"), ledger: ledger(dir, "group: a suite > flaky nested"), changedFiles: [], failureLog: log })).toBe(0);
      expect(readFileSync(log, "utf8")).toContain("flaky\t");
      expect(messages.join("\n")).toContain("FLAKY");
    } finally { console.log = originalLog; rmSync(dir, { recursive: true, force: true }); }
  });

  test("a listed failure that fails again on its one rerun stays red", async () => {
    const dir = fixture({ "a.test.ts": `import {test,expect} from "bun:test"; test("still red",()=>expect(1).toBe(2));` });
    try { expect(await quietRun({ dir, root: "tests", shards: 1, timingsPath: join(dir, "t.json"), ledger: ledger(dir, "still red"), changedFiles: [] })).not.toBe(0); }
    finally { rmSync(dir, { recursive: true, force: true }); }
  });

  test("a changed test file is not eligible for the ledger rerun", async () => {
    const dir = fixture({ "a.test.ts": `import {test,expect} from "bun:test"; test("changed red",()=>expect(1).toBe(2));` });
    const log = join(dir, "events.tsv");
    try {
      expect(await quietRun({ dir, root: "tests", shards: 1, timingsPath: join(dir, "t.json"), ledger: ledger(dir, "changed red"), changedFiles: ["tests/a.test.ts"], failureLog: log })).not.toBe(0);
      expect(existsSync(log)).toBe(false);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  test("a matching test title in another file is ambiguous and stays red", async () => {
    const dir = fixture({ "a.test.ts": "", "b.test.ts": "" });
    const log = join(dir, "events.tsv");
    writeFileSync(join(dir, "tests/a.test.ts"), `import {test,expect} from "bun:test"; test("same title",()=>expect(1).toBe(2));`);
    writeFileSync(join(dir, "tests/b.test.ts"), `import {test,expect} from "bun:test"; test("same title",()=>expect(1).toBe(3));`);
    try {
      expect(await quietRun({ dir, root: "tests", shards: 1, timingsPath: join(dir, "t.json"), ledger: ledger(dir, "same title"), changedFiles: [], failureLog: log })).not.toBe(0);
      expect(existsSync(log)).toBe(false);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});

describe("gate probes under a launchd-style PATH", () => {
  test("memoryPressureLevel and resourceSnapshot never throw when sysctl is not on PATH", () => {
    const empty = mkdtempSync(join(tmpdir(), "gate-path-"));
    try {
      const code = `import { memoryPressureLevel, resourceSnapshot } from ${JSON.stringify(join(import.meta.dir, "shardTests.ts"))};
        const level = memoryPressureLevel(); const snap = resourceSnapshot();
        console.log(JSON.stringify({ level: typeof level, pressure: typeof snap.pressureLevel, total: Number.isFinite(snap.totalGb) }));`;
      const res = Bun.spawnSync([process.execPath, "-e", code], { env: { PATH: empty, HOME: process.env.HOME ?? "" } });
      expect(res.stderr.toString()).toBe("");
      expect(res.exitCode).toBe(0);
      expect(JSON.parse(res.stdout.toString().trim())).toEqual({ level: "number", pressure: "number", total: true });
    } finally {
      rmSync(empty, { recursive: true, force: true });
    }
  });
});

describe("watcher.sh shard floor", () => {
  test("sets MAIPAI_GATE_MIN_SHARDS and no longer hardcodes nice -n 10", () => {
    const text = require("node:fs").readFileSync(require("node:path").join(import.meta.dir, "..", "watcher.sh"), "utf8") as string;
    expect(text).toContain("MAIPAI_GATE_MIN_SHARDS");
    expect(text).toContain("MAIPAI_WATCH_NICE");
    expect(text).not.toContain("nice -n 10");
  });
});

describe("job launcher wrap (DEV-BUDGET-01)", () => {
  test("a standalone run goes through job.sh as a test job with a time limit and the same arguments", () => {
    const w = jobWrapArgs(["--dir", "backend", "--root", "tests"], {}, "/s/shardTests.ts", "/s/jobs/job.sh")!;
    expect(w.slice(0, 7)).toEqual(["bash", "/s/jobs/job.sh", "run", "--type", "test", "--timeout", "90m"]);
    expect(w.slice(-5)).toEqual(["/s/shardTests.ts", "--dir", "backend", "--root", "tests"].slice(-5));
    expect(jobWrapArgs([], { MAIPAI_GATE_JOB_TIMEOUT: "20m" }, "a", "b")![6]).toBe("20m");
  });
  test("a run already inside a launcher job, or with the launcher off, is not wrapped again", () => {
    expect(jobWrapArgs(["--dir", "x"], { MAIPAI_JOB_ID: "abc" }, "a", "b")).toBeNull();
    expect(jobWrapArgs(["--dir", "x"], { MAIPAI_JOBS_OFF: "1" }, "a", "b")).toBeNull();
  });
  test("run for real: the wrapped suite leaves a launched and a finished audit line and exits with the suite's code", () => {
    const state = mkdtempSync(join(tmpdir(), "wrap-state-")); const ws = mkdtempSync(join(tmpdir(), "wrap-ws-"));
    try {
      mkdirSync(join(ws, "tests"), { recursive: true });
      writeFileSync(join(ws, "tests", "a.test.ts"), 'import { test, expect } from "bun:test"; test("a", () => expect(1).toBe(1));');
      const r = Bun.spawnSync(["bun", join(import.meta.dir, "shardTests.ts"), "--dir", ws, "--root", "tests", "--shards", "1"], { env: { PATH: process.env.PATH!, HOME: process.env.HOME!, MAIPAI_GATE_FAMILY_YIELD: "off", MAIPAI_JOBS_DIR: state, MAIPAI_HOSTMEM_PRESSURE: "1", MAIPAI_HOST_GUARD_STATE_DIR: state, MAIPAI_JOBS_MIN_DISK_GB: "0", MAIPAI_TEST_NO_PORTS: "1" }, stdout: "pipe", stderr: "pipe" });
      const audit = readFileSync(join(state, "audit.jsonl"), "utf-8");
      expect(audit).toContain('"action":"launched"'); expect(audit).toContain('"action":"finished"'); expect(audit).toContain("shardTests.ts");
      expect(r.exitCode).toBe(0);
    } finally { rmSync(state, { recursive: true, force: true }); rmSync(ws, { recursive: true, force: true }); }
  }, 60000);
});

describe("VOICE-FIRST-01: test workers give way to a person", () => {
  test("familyYield asks the hub rarely and only while a person is there; off means never", () => {
    let asked = 0;
    let present = true;
    const busy = familyYield(() => { asked += 1; return present; }, {} as never);
    expect(busy(0)).toBe(true);
    expect(busy(1000)).toBe(true);
    expect(asked).toBe(1);
    present = false;
    expect(busy(6000)).toBe(false);
    expect(asked).toBe(2);
    expect(familyYield(() => true, { MAIPAI_GATE_FAMILY_YIELD: "off" } as never)(0)).toBe(false);
    expect(familyYield(() => { throw new Error("hub down"); }, {} as never)(0)).toBe(false);
  });

  test("niceWrap starts a worker at a lower priority, and never above 19; 0 leaves it alone", () => {
    expect(niceWrap(["bun", "test"], {} as never).slice(1, 3)).toEqual(["-n", "10"]);
    expect(niceWrap(["bun", "test"], {} as never).slice(3)).toEqual(["bun", "test"]);
    expect(niceWrap(["bun"], { MAIPAI_GATE_NICE: "99" } as never)[2]).toBe("19");
    expect(niceWrap(["bun", "test"], { MAIPAI_GATE_NICE: "0" } as never)).toEqual(["bun", "test"]);
  });

  test("capWrap runs a worker under the memory cap script; MAIPAI_TEST_CAP=off leaves it alone, and the script stops a hog", async () => {
    const wrapped = capWrap(["bun", "test"], {} as never);
    expect(wrapped[0]).toMatch(/scripts\/lib\/capped\.sh$/);
    expect(wrapped.slice(1)).toEqual(["--", "bun", "test"]);
    expect(capWrap(["bun", "test"], { MAIPAI_TEST_CAP: "off" } as never)).toEqual(["bun", "test"]);
    const hog = Bun.spawn([wrapped[0] as string, "--max-mb", "300", "--", "bun", "-e", "const a=[];for(;;){a.push(new Uint8Array(50e6).fill(1));await Bun.sleep(100)}"], { stdout: "pipe", stderr: "pipe" });
    expect(await hog.exited).toBe(137);
  });
});

describe("hand-run test scripts", () => {
  // TEST-LOAD-01: a bare `bun test` uses bun's 5 s default; on a loaded machine eight UI tests timed out at 5 s and passed alone. The package scripts use the gate's number.
  for (const workspace of ["frontend", "backend"]) {
    test(`${workspace}'s test script runs with the gate's per-test timeout`, () => {
      const pkg = JSON.parse(readFileSync(join(import.meta.dir, "..", "..", workspace, "package.json"), "utf8")) as { scripts: Record<string, string> };
      expect(pkg.scripts.test).toContain(`--timeout ${TEST_TIMEOUT_MS}`);
    });
  }
});

test("no test process takes more than the file cap, however few workers there are", () => {
  expect(planSize(2237, 2)).toBe(Math.ceil(2237 / MAX_FILES_PER_PROCESS));
  expect(planSize(100, 4)).toBe(4);
  const files = Array.from({ length: 2237 }, (_, i) => `tests/f${i}.test.ts`);
  const plan = balance(files, {}, planSize(files.length, 2));
  expect(Math.max(...plan.map((shard) => shard.length))).toBeLessThanOrEqual(MAX_FILES_PER_PROCESS);
});

test("a worker names its slow files and their minutes, so a long quiet stretch is not read as hung", () => {
  const timings = { "tests/a.test.ts": 3, "tests/accept/posture_care.test.ts": 600, "tests/accept/b.test.ts": 150 };
  expect(slowFilesLine(["./tests/a.test.ts", "tests/accept/b.test.ts", "tests/accept/posture_care.test.ts"], timings))
    .toBe("slow, quiet files (expected minutes): tests/accept/posture_care.test.ts 10, tests/accept/b.test.ts 3");
  expect(slowFilesLine(["tests/a.test.ts", "tests/new.test.ts"], timings)).toBeNull();
});

// GATE-SPEED-02 (2027-01-01): the full check ran the backend suite on 2 workers and the scripts suite on 1, so a session's own
// `check.sh` took 45 to 80 minutes for tests the watcher finishes in about 12. Both now share the watcher's ceilings and floor.
describe("check.sh worker counts match the watcher", () => {
  const read = (name: string) => require("node:fs").readFileSync(require("node:path").join(import.meta.dir, "..", name), "utf8") as string;
  test("the full check uses the watcher's ceilings and never the old 1 and 2", () => {
    const check = read("check.sh");
    const watcher = read("watcher.sh");
    for (const [leg, n] of [["BACKEND", 10], ["FRONTEND", 12], ["SCRIPTS", 8]] as const) {
      expect(watcher).toContain(`MAIPAI_WATCH_${leg}_SHARDS:-${n}`);
      expect(check).toContain(`MAIPAI_GATE_${leg}_SHARDS:-${n}`);
      expect(check).not.toContain(`MAIPAI_GATE_${leg}_SHARDS:-2`);
    }
    expect(check).not.toContain("tests_start scripts scripts . 1");
  });
  test("the full check raises the load floor to 8, so a busy host cannot starve it down to two workers", () => {
    expect(read("check.sh")).toContain('MAIPAI_GATE_MIN_SHARDS="${MAIPAI_GATE_MIN_SHARDS:-8}"');
  });
});

// GATE-SPEED-03 (2027-01-01): no test file a session waits on takes over a minute; a slower one is named in the slow lane with a reason.
describe("slow lane", () => {
  const fs = require("node:fs") as typeof import("node:fs");
  const path = require("node:path") as typeof import("node:path");
  const ledger = JSON.parse(fs.readFileSync(path.join(import.meta.dir, "flakes.json"), "utf8"));
  const timings = JSON.parse(fs.readFileSync(path.join(import.meta.dir, "test-timings.json"), "utf8"));
  test("every recorded file over the cap is in the slow lane", () => {
    const { overCapFiles, MAX_FILE_SECONDS } = require("./shardTests") as typeof import("./shardTests");
    expect(MAX_FILE_SECONDS).toBe(60);
    expect(overCapFiles(timings, ledger)).toEqual([]);
  });
  test("a file over the cap that is not listed is reported by name", () => {
    const { overCapFiles } = require("./shardTests") as typeof import("./shardTests");
    expect(overCapFiles({ backend: { "tests/a.test.ts": 61, "tests/b.test.ts": 600, "tests/c.test.ts": 59 } }, { slow: { backend: [{ file: "tests/b.test.ts" }] } })).toEqual(["backend/tests/a.test.ts 61 s"]);
  });
  test("the watcher and the nightly run still run the slow lane", () => {
    for (const name of ["watcher.sh", "nightly-stable.sh"]) expect(fs.readFileSync(path.join(import.meta.dir, "..", name), "utf8")).toContain("MAIPAI_GATE_INCLUDE_SLOW=1");
  });
});

// GATE-SPEED-04 (2027-01-01): full checks no longer queue behind one machine-wide lock; the shared worker pool is the guard.
describe("check.sh runs side by side", () => {
  const text = require("node:fs").readFileSync(require("node:path").join(import.meta.dir, "..", "check.sh"), "utf8") as string;
  test("the one-at-a-time lock is taken only when MAIPAI_GATE_SERIAL=1", () => {
    const serial = text.indexOf('if [ "${MAIPAI_GATE_SERIAL:-0}" != 1 ]; then');
    const acquire = text.indexOf('bash "$GATE_LOCK" acquire');
    expect(serial).toBeGreaterThan(0);
    expect(acquire).toBeGreaterThan(serial);
  });
  test("every worker still reserves a slot from the shared pool", () => {
    expect(text).toContain("MAIPAI_GATE_WORKER_SLOTS_DIR=");
  });
});

// GATE-SPEED-06 (2027-01-01): the preflight runs its steps at once and does not wait minutes for one of three shared slots.
describe("check.sh preflight runs at once and does not queue", () => {
  const text = require("node:fs").readFileSync(require("node:path").join(import.meta.dir, "..", "check.sh"), "utf8") as string;
  const body = text.slice(text.indexOf("run_preflight() {"), text.indexOf('if [ "$PRE_ONLY" = 1 ]; then\n  GATE_RUN_KIND=pre'));
  test("every step after the dependency check is in a parallel wave", () => {
    expect(body.length).toBeGreaterThan(500);
    const sequential = [...body.matchAll(/^\s*preflight_stage "([^"]+)"/gm)].map((m) => m[1]);
    expect(sequential).toEqual(["pre: dependencies match the lockfiles", "pre: generators and scans (running at once)", "pre: typechecks (running at once)"]);
    for (const step of ["settings registry", "API docs", "schema version", "elements adoption", "UI rules", "i18n lint", "bundled packages", "secrets scan", "PII wordlist"]) {
      expect(body).toContain(`wave+=("pre: ${step}`);
    }
    expect(body.match(/run_parallel_stages/g)?.length).toBe(2);
  });
  test("the preflight picks from eight slots with no load delay", () => {
    expect(text).toContain('export GATE_HEAVY_SLOTS="${MAIPAI_PRE_SLOTS:-8}" GATE_HEAVY_LOAD_WAIT_SECONDS=0');
  });
});

// GATE-SPEED-07 (2027-01-01): a check's suites do not wait for the one-at-a-time dev checkout lease or the six-job launch limit.
describe("check.sh suites skip the dev checkout queue", () => {
  const text = require("node:fs").readFileSync(require("node:path").join(import.meta.dir, "..", "check.sh"), "utf8") as string;
  test("run_tests turns the lease off unless MAIPAI_GATE_SERIAL=1 and raises the launch limit", () => {
    expect(text).toContain('MAIPAI_CHECKOUT="$([ "${MAIPAI_GATE_SERIAL:-0}" = 1 ] && echo on || echo off)"');
    expect(text).toContain('MAIPAI_JOBS_MAX_CONCURRENT="${MAIPAI_JOBS_MAX_CONCURRENT:-24}"');
  });
});

// GATE-SPEED-08 (2027-01-01): hub use halves the workers and never stops the run; processes stay short so their memory peak stays low.
describe("a check keeps moving", () => {
  test("a person using the hub halves the workers, never to zero", () => {
    const { familyCap } = require("./shardTests") as typeof import("./shardTests");
    expect(familyCap(10, false)).toBe(10);
    expect(familyCap(10, true)).toBe(5);
    expect(familyCap(1, true)).toBe(1);
    const text = require("node:fs").readFileSync(require("node:path").join(import.meta.dir, "shardTests.ts"), "utf8") as string;
    expect(text).not.toContain("starting no new workers until they stop");
  });
  test("a test process runs at most 60 files", () => {
    expect(MAX_FILES_PER_PROCESS).toBeLessThanOrEqual(60);
  });
});

// GATE-SPEED-10 (2027-01-01): a check runs the least that can catch the change; --full is a request.
describe("check.sh runs the minimal tests", () => {
  const text = require("node:fs").readFileSync(require("node:path").join(import.meta.dir, "..", "check.sh"), "utf8") as string;
  test("--full no longer forces the whole suites by itself", () => {
    expect(text).not.toContain('SCOPE_WHY="--full requested"');
    expect(text).toContain("--full asked, but this change does not need the whole suites");
  });
  test("whole suites are kept for lockfiles, the gate, spec paths, a clean tree, safety surfaces and the override", () => {
    expect(text).toContain('"a workspace package.json or lockfile"*|"the gate itself"*|"a spec workspace path"*|"no changed files"*) TESTS_MODE=whole');
    expect(text).toContain("WT_T2_GLOBS");
    expect(text).toContain('if [ "${MAIPAI_GATE_WHOLE:-0}" = 1 ]; then TESTS_MODE=whole');
  });
  test("the affected path runs test-changed.sh and ends before any suite or lock", () => {
    const affected = text.indexOf("bash scripts/test-changed.sh");
    expect(affected).toBeGreaterThan(0);
    expect(affected).toBeLessThan(text.indexOf("# One full gate at a time on this machine"));
  });
});

// GATE-SPEED-11 (2027-01-01): the machine-wide worker pool is sized for the machine, not fixed at six.
test("the shared worker pool allows up to 16 workers", () => {
  const mod = require("./shardTests") as typeof import("./shardTests");
  expect(mod.GLOBAL_WORKER_CAP).toBe(16);
  const text = require("node:fs").readFileSync(require("node:path").join(import.meta.dir, "shardTests.ts"), "utf8") as string;
  expect(text).not.toContain("files: 6");
  expect(mod.chooseShardCount({ cores: 18, freeGb: 60, files: mod.GLOBAL_WORKER_CAP, gbPerShard: 2, load: 40, minShards: 8 })).toBe(8);
  expect(mod.chooseShardCount({ cores: 18, freeGb: 60, files: mod.GLOBAL_WORKER_CAP, gbPerShard: 2, load: 4 })).toBe(14);
});

// GATE-SPEED-12 (2027-01-01): nothing in a session's check runs one file at a time, and the two backend-side suites overlap.
describe("a session's check has no one-at-a-time stretch", () => {
  const fs = require("node:fs") as typeof import("node:fs");
  const path = require("node:path") as typeof import("node:path");
  test("the run-alone files are left to the watcher with the slow lane", () => {
    expect(fs.readFileSync(path.join(import.meta.dir, "shardTests.ts"), "utf8")).toContain("const slow = [...slowFilesFor(ledger, label), ...(SERIAL_FILES[label] ?? [])];");
  });
  test("check.sh starts the backend suite before it waits for the scripts suite", () => {
    const text = fs.readFileSync(path.join(import.meta.dir, "..", "check.sh"), "utf8");
    const start = text.indexOf("tests_start backend backend tests");
    expect(start).toBeGreaterThan(0);
    expect(start).toBeLessThan(text.indexOf("tests_finish scripts"));
  });
});

// GATE-SPEED-13 (2027-01-01): in the affected-tests mode the preflight runs only the steps the change can break.
describe("check.sh preflight is narrowed to the change", () => {
  const text = require("node:fs").readFileSync(require("node:path").join(import.meta.dir, "..", "check.sh"), "utf8") as string;
  test("the lint and schema steps are tied to the paths that can break them", () => {
    expect(text).toContain("touched '^frontend/' && wave+=(\"pre: i18n lint");
    expect(text).toContain("touched '^(frontend/|scripts/hooks/)' && wave+=(\"pre: UI rules");
    expect(text).toContain("&& wave+=(\"pre: schema version");
    expect(text).toContain("&& wave+=(\"pre: bundled packages load");
  });
  test("narrowing applies only in the affected mode, and the secrets scan then reads only changed files", () => {
    expect(text).toContain('if [ "${TESTS_MODE:-whole}" = affected ] && [ -n "${GATE_DIFF_BASE:-}" ]; then');
    expect(text).toContain("pre: secrets scan (changed files)");
    expect(text).toContain('touched() { [ "$narrow" = 0 ] ||');
  });
});

describe("GATE-SPEED-14: a worker is budgeted by the typical peak, not the worst one", () => {
  test("two heavy workers among sixteen do not set the budget", () => {
    const peaks = [...Array.from({ length: 14 }, () => 1.2), 3.5, 5.8];
    expect(workerBudget(peaks)).toEqual({ typicalGb: 1.2, worstGb: 5.8 });
  });
  test("no measurement gives no budget, and bad samples are ignored", () => {
    expect(workerBudget([])).toEqual({ typicalGb: 0, worstGb: 0 });
    expect(workerBudget([Number.NaN, 0, 2])).toEqual({ typicalGb: 2, worstGb: 2 });
  });
  test("47 GB free allows 16 workers once the worst worker's excess is held back", () => {
    const { typicalGb, worstGb } = workerBudget([...Array.from({ length: 14 }, () => 1.2), 3.5, 5.8]);
    const free = 47 - (worstGb - typicalGb);
    expect(chooseShardCount({ cores: 18, freeGb: free, totalGb: 128, engineGb: 8, osReserveGb: 3, files: 900, gbPerShard: Math.max(1.25, typicalGb) })).toBe(16);
    expect(chooseShardCount({ cores: 18, freeGb: 47, totalGb: 128, engineGb: 8, osReserveGb: 3, files: 900, gbPerShard: 5.8 })).toBe(8);
  });
  test("the sharder saves the typical peak and holds the outlier back", () => {
    const src = readFileSync(join(import.meta.dir, "shardTests.ts"), "utf8");
    expect(src).toContain("peakGb: measured.typicalGb, worstGb");
    expect(src.match(/reclaimableGb - outlierGb\)/g)?.length).toBe(4);
  });
});

describe("GATE-SPEED-14: a run's own load does not shrink the pool to two workers", () => {
  test("at load 68 the live caps keep their floor", () => {
    expect(chooseShardCount({ cores: 18, load: 68, freeGb: 47, totalGb: 128, engineGb: 8, osReserveGb: 3, files: 16, gbPerShard: 1.25 })).toBe(2);
    expect(chooseShardCount({ cores: 18, load: 68, minShards: POOL_LOAD_FLOOR, freeGb: 47, totalGb: 128, engineGb: 8, osReserveGb: 3, files: 16, gbPerShard: 1.25 })).toBe(8);
  });
  test("both live caps pass the floor", () => {
    const src = readFileSync(join(import.meta.dir, "shardTests.ts"), "utf8");
    expect(src).toContain("load: loadavg()[0], minShards: liveFloor,");
    expect(src).toContain("minShards: Math.max(POOL_LOAD_FLOOR, liveFloor ?? 0),");
  });
});
