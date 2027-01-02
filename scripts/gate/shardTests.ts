import "../runTemp";
// GATE-SPEED-01 (a): runs one workspace's bun test files as N parallel bun
// processes ("shards"), split by measured duration, with the same pass/fail
// meaning as a single `bun test`: exit 0 only if every file passed, otherwise
// the first failing shard's exit code, one printed summary, and the failing
// test named. A parsable unlisted test failure waits for every shard and gets
// one isolated file rerun before it is treated as real.
//
// Why processes and not bun's own concurrency: a test file's preload
// (backend/tests/preload.ts) sets process-wide env (data dir, ports) at
// import time, so files only isolate from each other across processes.
// Each shard gets its own TMPDIR, so every mkdtemp the preload and the tests
// make lands in a folder this run deletes when it ends (the gate no longer
// leaves temp folders behind, TEST-TMP-LEAK-01).
//
// Usage: bun scripts/gate/shardTests.ts --dir backend [--root tests]
//          [--shards N] [--record] [-- extra bun test args]
//   --lane L     gate (default: everything but the ledger's bench files) or bench (only them)
//   --shards N   requested ceiling; the engine/OS memory budget and CPU cap
//                still apply (chooseShardCount)
//   --record     rewrites scripts/gate/test-timings.json for this workspace
//                from the junit reports of this run
import { Glob } from "bun";
import { cpus, freemem, loadavg, tmpdir, totalmem } from "node:os";
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import flakesFile from "./flakes.json";
import knownRedFile from "./known-red-src.json";

/** KNOWN_RED_SRC_TESTS: backend/src tests left out of the run until fixed (single source: known-red-src.json). */
export const KNOWN_RED_SRC_TESTS: string[] = (knownRedFile.files as Array<{ file: string }>).map((e) => e.file);
import { familyPresent } from "../jobs/lease";

export type Timings = Record<string, number>;

const TEST_GLOB = "**/*{.test,_test,.spec,_spec}.{ts,tsx,js,jsx,mjs,cjs,mts,cts}";
export type FlakeEntry = { workspace: string; file: string; test: string; owner: string; date_added: string; deadline: string; cause: string; log: string; issue: number };
export type FlakeLedger = { version: 2; flakes: FlakeEntry[]; serial: Record<string, { file: string; reason: string }[]>; skipped: { workspace: string; file: string }[]; bench?: Record<string, { file: string; reason: string }[]>; slow?: Record<string, { file: string; reason: string }[]> };
// GATE-FAST-01 (2026-10-16): the bench lane holds tests that need the real
// network or wall-clock timing. The gate (lane "gate") never runs them;
// `check.sh --bench` (lane "bench") runs only them, on demand, one shard.
export type Lane = "gate" | "bench";

// getmaipai/home#216: bun's default per-test timeout is 5 s, a unit-test
// number. A turn test drives a real HTTP stub engine, a recording proxy, a
// searxng stand-in and SQLite, and takes 1 to 3 s alone; inside the full
// backend shard, with the frontend leg and the lints on the same machine,
// tests crossed 5 s in about one gate in ten and passed on every rerun (38
// red gates between 2026-10-12 and 2026-10-16, the failing runs' logs
// identical to the passing ones). 20 s keeps a real hang loud and stops
// load alone from turning a gate red. It has to be the CLI flag: bun 1.3.14
// resets the default timeout at the start of every test file, so a
// setDefaultTimeout() in the preload covers only the first file of a shard,
// and bunfig's [test] timeout key is ignored. Every bun test this script
// spawns (shards, serial files, the ledger's isolated rerun) passes it;
// check.sh's unsharded fallback passes the same number by hand.
export const TEST_TIMEOUT_MS = 20_000;

export function validateLedger(value: unknown, today = new Date().toISOString().slice(0, 10)): FlakeLedger {
  if (!value || typeof value !== "object") throw new Error("flake ledger must be an object");
  const ledger = value as FlakeLedger;
  if (ledger.version !== 2 || !Array.isArray(ledger.flakes) || !ledger.serial || !Array.isArray(ledger.skipped)) throw new Error("flake ledger must use schema version 2 with flakes, serial, and skipped");
  if (ledger.skipped.length !== 0) throw new Error("flake ledger skipped must stay empty");
  for (const [workspace, entries] of Object.entries(ledger.slow ?? {})) {
    if (!Array.isArray(entries)) throw new Error(`flake ledger slow.${workspace} must be a list`);
    for (const entry of entries) if (!entry.file || !entry.reason) throw new Error(`slow entry needs file and reason: ${workspace} ${JSON.stringify(entry)}`);
  }
  for (const [workspace, entries] of Object.entries(ledger.bench ?? {})) {
    if (!Array.isArray(entries)) throw new Error(`flake ledger bench.${workspace} must be a list`);
    for (const entry of entries) if (!entry.file || !entry.reason) throw new Error(`bench entry needs file and reason: ${workspace} ${JSON.stringify(entry)}`);
  }
  const causes = new Set(["clock", "port", "network", "shared-state", "load-timeout", "order", "random", "unknown"]);
  const live = ledger.flakes.filter((entry) => entry.deadline >= today);
  if (live.length > 8) throw new Error(`flake ledger has ${live.length} live entries; maximum is 8`);
  for (const entry of ledger.flakes) {
    if (!entry.workspace || !entry.file || !entry.test || !entry.owner || !entry.log || !Number.isInteger(entry.issue) || entry.issue < 1 || !causes.has(entry.cause)) throw new Error(`invalid flake ledger entry: ${JSON.stringify(entry)}`);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(entry.date_added) || !/^\d{4}-\d{2}-\d{2}$/.test(entry.deadline)) throw new Error(`flake dates must be YYYY-MM-DD: ${entry.file} ${entry.test}`);
    const days = (Date.parse(`${entry.deadline}T00:00:00Z`) - Date.parse(`${entry.date_added}T00:00:00Z`)) / 86400000;
    if (days < 0 || days > 7 || entry.date_added > today) throw new Error(`flake deadline must be within seven days of a non-future date: ${entry.file} ${entry.test}`);
  }
  return ledger;
}

const flakes = validateLedger(flakesFile);
const SERIAL_FILES: Record<string, string[]> = Object.fromEntries(
  Object.entries(flakes.serial).map(([workspace, entries]) => [workspace, entries.map(({ file }) => file)]),
);
const SKIPPED_FILES: Record<string, string[]> = Object.fromEntries(
  Object.entries(flakes.skipped.reduce<Record<string, string[]>>((byWorkspace, entry) => {
    (byWorkspace[entry.workspace] ??= []).push(entry.file);
    return byWorkspace;
  }, {})).map(([workspace, files]) => [workspace, files]),
);

/** Test files bun would discover under `root` of `dir`, as paths relative to `dir`, sorted. `root` may list several folders separated by commas ("tests,src"). */
export function discoverTests(dir: string, root = "."): string[] {
  const out: string[] = [];
  for (const one of root.split(",").filter(Boolean)) {
    const base = join(dir, one);
    if (!existsSync(base)) continue;
    for (const f of new Glob(TEST_GLOB).scanSync({ cwd: base, onlyFiles: true })) {
      if (f.includes("node_modules/") || f.startsWith("dist/") || f.includes("/dist/")) continue;
      out.push(one === "." ? f : `${one}/${f}`);
    }
  }
  return [...new Set(out)].sort();
}

/** One test process runs at most about this many files. Bun keeps file descriptors open across test files, and past about 10,240 open
 * macOS refuses every posix_spawn with EBADF (2026-12-29: 108 false failures in a 1,100-file shard). */
/** GATE-SPEED-11 (2027-01-01): the most test workers all checks on this Mac may run at once. It was 6, so with checks running side by
 * side every session's workers logged "waiting for a shared worker slot" on an 18-core, 137 GB machine. Cores and free memory still
 * lower it (chooseShardCount). */
export const GLOBAL_WORKER_CAP = 16;

export const MAX_FILES_PER_PROCESS = 60;
// GATE-SPEED-08 (2027-01-01): 300 became 60. A frontend worker that ran 154 files in one process peaked at 10.7 GB, and the memory
// budget then allowed only 6 workers on an 18-core Mac. Shorter processes peak lower, so more of them run at once.

/** Seconds a test file may take in the lane sessions wait on. A slower file belongs in the ledger's slow lane, or gets faster. */
export const MAX_FILE_SECONDS = 60;

export function slowFilesFor(ledger: { slow?: Record<string, { file: string }[]> }, workspace: string): string[] {
  return (ledger.slow?.[workspace] ?? []).map(({ file }) => file);
}

/** Files whose recorded time is over the cap and that are not in the slow lane: each one is a check that crept past a minute. */
export function overCapFiles(timings: Record<string, Record<string, number>>, ledger: { slow?: Record<string, { file: string }[]> }, cap = MAX_FILE_SECONDS): string[] {
  const out: string[] = [];
  for (const [workspace, files] of Object.entries(timings)) {
    const slow = slowFilesFor(ledger, workspace);
    for (const [file, seconds] of Object.entries(files)) if (seconds > cap && !slow.includes(file)) out.push(`${workspace}/${file} ${Math.round(seconds)} s`);
  }
  return out.sort();
}

/** How many processes to split `files` into: at least one per worker, and enough that none takes more than the cap. */
export function planSize(files: number, workers: number): number {
  return Math.max(workers, Math.ceil(files / MAX_FILES_PER_PROCESS));
}

/**
 * Longest-processing-time-first bin packing: heaviest file to the lightest
 * shard. A file with no recorded time gets the median of the recorded ones
 * (a new file is an average file until `--record` measures it). Within a shard
 * the heaviest files run first, so a shard never ends on its biggest file.
 */
/** One line for a worker's slow files (2 minutes and up), printed when it starts: some accept tests mostly wait, printing nothing, and were read as hung. */
export function slowFilesLine(files: string[], timings: Timings, minSeconds = 120): string | null {
  const slow = files.map((f) => f.replace(/^\.\//, "")).filter((f) => (timings[f] ?? 0) >= minSeconds).sort((a, b) => timings[b]! - timings[a]!);
  return slow.length ? `slow, quiet files (expected minutes): ${slow.map((f) => `${f} ${Math.ceil(timings[f]! / 60)}`).join(", ")}` : null;
}

export function balance(files: string[], timings: Timings, n: number): string[][] {
  const known = files.map((f) => timings[f]).filter((t): t is number => typeof t === "number").sort((a, b) => a - b);
  const median = known.length ? (known[Math.floor(known.length / 2)] as number) : 1;
  const weight = (f: string) => timings[f] ?? median;
  const shards = Array.from({ length: Math.max(1, n) }, () => ({ load: 0, files: [] as string[] }));
  for (const f of [...files].sort((a, b) => weight(b) - weight(a) || a.localeCompare(b))) {
    let lightest = shards[0] as (typeof shards)[number];
    for (const s of shards) if (s.load < lightest.load) lightest = s;
    lightest.files.push(f);
    lightest.load += weight(f);
  }
  // A file with no recorded time runs first in its shard: a brand-new test
  // is the likeliest to fail, and a red gate should say so in seconds.
  const unknownFirst = (a: string, b: string) => Number(timings[a] !== undefined) - Number(timings[b] !== undefined);
  return shards.map((s) => s.files.sort(unknownFirst)).filter((s) => s.length > 0);
}

/**
 * The requested shard count can never exceed the budget: reclaimable pages
 * are capped by total memory minus the Stack and OS/editor reserves, then
 * divided by the sampled peak of a prior worker or a conservative bootstrap
 * value. Worker count is also capped at the logical core count minus two,
 * sixteen, and the discovered file count, with at least one worker when
 * current memory pressure allows a new launch.
 */
export function chooseShardCount(opts: {
  env?: string | undefined;
  cores: number;
  /** Reclaimable pages, not the kernel's optimistic availability percentage. */
  freeGb: number;
  totalGb?: number;
  engineGb?: number;
  osReserveGb?: number;
  files: number;
  gbPerShard?: number;
  /** The one-minute load average. Workers are capped at the cores the host has left, never below two, so a Studio already at
   * load 60 to 90 (2026-10-30) is not handed ten more test processes by every gate and the watcher at once. */
  load?: number;
  /** Floor for the load cap (default 2). The watcher raises it so a busy host cannot starve its own run down to two workers. */
  minShards?: number;
}): number {
  const reclaimableGb = Math.min(opts.freeGb, Math.max(0, (opts.totalGb ?? Number.POSITIVE_INFINITY) - (opts.engineGb ?? 0) - (opts.osReserveGb ?? 0)));
  const gbPerShard = opts.gbPerShard ?? 1.25;
  const byCores = Math.max(1, opts.cores - 2);
  const byMem = Math.max(1, Math.floor(reclaimableGb / gbPerShard));
  const byLoad = opts.load === undefined || !Number.isFinite(opts.load) ? Number.POSITIVE_INFINITY : Math.max(opts.minShards !== undefined && Number.isInteger(opts.minShards) && opts.minShards > 0 ? opts.minShards : 2, opts.cores - Math.round(opts.load));
  const safeMaximum = Math.max(1, Math.min(byCores, byMem, byLoad, opts.files, 16));
  const forced = Number.parseInt(opts.env ?? "", 10);
  if (Number.isInteger(forced) && forced > 0) return Math.min(forced, safeMaximum);
  return safeMaximum;
}

/** The machine-wide worker pool never falls below this many slots for load alone (memory, pressure and hub use still lower it). */
export const POOL_LOAD_FLOOR = 8;

/** GATE-SPEED-14 (2027-01-01): what one test worker is budgeted. The budget was the single worst worker ever seen: two frontend files
 * (a production build at 2.4 GB and one screen test at 3.5 GB) made one worker peak at 5.8 GB while the other workers peaked near 1.2 GB,
 * so 47 GB of free memory allowed 8 workers instead of 16. Now a worker is budgeted at the 75th percentile of the measured peaks, and
 * the worst worker's excess over that is held back once from free memory (one outlier at a time has room; capped.sh stops a runaway). */
export function workerBudget(peaks: number[]): { typicalGb: number; worstGb: number } {
  const sorted = peaks.filter((p) => Number.isFinite(p) && p > 0).sort((a, b) => a - b);
  if (sorted.length === 0) return { typicalGb: 0, worstGb: 0 };
  const typicalGb = sorted[Math.min(sorted.length - 1, Math.ceil(sorted.length * 0.75) - 1)]!;
  return { typicalGb, worstGb: sorted.at(-1)! };
}

/** A system tool by absolute path when it exists there: launchd hands the gate a PATH without /usr/sbin,
 * and Bun.spawnSync throws ENOENT for a bare name it cannot find instead of returning a nonzero exit. */
function sysTool(name: string, ...dirs: string[]): string {
  for (const dir of dirs) if (existsSync(`${dir}/${name}`)) return `${dir}/${name}`;
  return name;
}

/** devShed: the host guard asked development work to shed (scripts/studio/host-guard, the dev-shed flag). */
export type ResourceSnapshot = { reclaimableGb: number; totalGb: number; pressureLevel: number; devShed?: boolean };

/** HOST-GUARD-09: the exit code of a run deferred for memory pressure. It is not a pass and not a failure of the code under test:
 * the lander holds the entry and retries, the watcher records nothing and retries, check.sh reports it as not passed. */
export const DEFERRED_EXIT = 75;

/** Seconds of continuous pressure (kernel level 2+, or the host guard's dev-shed flag) the sharder works through on one worker
 * before it stops and exits DEFERRED_EXIT. On 2026-11-12 it paused with no deadline until the lander killed it at 2,400 s, twice. */
export function pressureWaitMs(env = process.env.MAIPAI_GATE_PRESSURE_WAIT): number {
  const seconds = Number(env ?? 300);
  return (Number.isFinite(seconds) && seconds >= 0 ? Math.min(seconds, 3600) : 300) * 1000;
}

const hostGuardDir = () => process.env.MAIPAI_HOST_GUARD_STATE_DIR ?? "/var/db/maipai-host-guard";

/** The host guard's dev-shed flag counts while it was refreshed in the last 10 minutes (a stopped guard cannot hold work back). */
export function devShedActive(stateDir = hostGuardDir(), now = Date.now()): boolean {
  try { return now - statSync(join(stateDir, "dev-shed")).mtimeMs <= 600_000; } catch { return false; }
}

/** LOCK-LANDING-01 (2026-11-12): the watcher's post-landing suite yields to a landing. MAIPAI_GATE_YIELD_FILE names the lander's
 * current-entry file (it exists while a landing runs); while it was written in the last 20 minutes the sharder starts no new worker
 * (running ones finish, nothing is stopped mid-test) for at most MAIPAI_GATE_YIELD_MAX seconds (default 600) in total, so a long
 * queue cannot starve the suite. Without the variable (check.sh, the lander's own safety tests) nothing yields. */
export function landingActive(env = process.env, now = Date.now()): boolean {
  const file = env.MAIPAI_GATE_YIELD_FILE;
  if (!file) return false;
  try { return now - statSync(file).mtimeMs <= 1_200_000; } catch { return false; }
}

/** VOICE-FIRST-01 (2026-12-22): test workers hold back while a person is using the hub. Robot turns were silent for up to 74 s while
 * ten test shards shared the machine (load 8, low-memory reports). While a turn runs or a voice was just heard (the hub's claim
 * file, or its answer when the file is closed to this account) no new worker starts, for at most MAIPAI_GATE_YIELD_MAX seconds in
 * total so a busy household cannot starve the suite; running workers finish. Asked at most every FAMILY_ASK_MS because the fallback
 * asks the hub over HTTP. MAIPAI_GATE_FAMILY_YIELD=off turns it off. */
export const FAMILY_ASK_MS = 5_000;
export function familyYield(ask: () => boolean = familyPresent, env = process.env): (now: number) => boolean {
  let at = -Infinity;
  let last = false;
  return (now) => {
    if (env.MAIPAI_GATE_FAMILY_YIELD === "off") return false;
    if (now - at >= FAMILY_ASK_MS) { at = now; try { last = ask(); } catch { last = false; } }
    return last;
  };
}

/** Workers allowed while a person is using the hub: half, never fewer than one. */
export function familyCap(cap: number, personThere: boolean): number {
  return personThere ? Math.max(1, Math.floor(cap / 2)) : cap;
}

/** The shard command, started at a lower scheduling priority (nice) so a voice turn always gets the CPU first. MAIPAI_GATE_NICE=0 turns it off. */
export function niceWrap(args: string[], env = process.env): string[] {
  const level = Number(env.MAIPAI_GATE_NICE ?? 10);
  if (!Number.isFinite(level) || level <= 0) return args;
  return [sysTool("nice", "/usr/bin", "/bin"), "-n", String(Math.min(19, Math.floor(level))), ...args];
}

/** The worker command, run under scripts/lib/capped.sh: a worker whose process tree passes 12 percent of RAM (2 to 16 GB) is stopped (exit 137)
 * instead of taking the machine down (a runaway `bun test` reached 171 GB on 2026-12-22 and macOS ran out of application memory).
 * MAIPAI_TEST_CAP=off turns it off; MAIPAI_TEST_MAX_RSS_MB sets the cap. */
export function capWrap(args: string[], env = process.env): string[] {
  if (env.MAIPAI_TEST_CAP === "off") return args;
  return [join(import.meta.dir, "..", "lib", "capped.sh"), "--", ...args];
}

/** SOURCE THROTTLE (HOST-GUARD-09). On 2026-11-12 the file-event daemon grew about 45 GB in two hours while safety-test shards
 * ran (the mechanism is unproven; the host guard records the evidence). When its footprint grows 1 GB or more in 10 minutes the
 * guard writes the source-throttle flag, and while it is fresh (10 minutes) a run uses half the workers it would otherwise start.
 * MAIPAI_GATE_SOURCE_THROTTLE=off ignores the flag. Returns the cap to use. */
export function sourceThrottleCap(cap: number, stateDir = hostGuardDir(), env = process.env, now = Date.now()): number {
  if (env.MAIPAI_GATE_SOURCE_THROTTLE === "off" || !Number.isFinite(cap)) return cap;
  try {
    if (now - statSync(join(stateDir, "source-throttle")).mtimeMs > 600_000) return cap;
  } catch { return cap; }
  return Math.max(1, Math.floor(cap / 2));
}

export function processTreeRssGb(rootPid: number): number {
  let output: string;
  try {
    const res = Bun.spawnSync([sysTool("ps", "/bin", "/usr/bin"), "-A", "-o", "pid=,ppid=,rss="]);
    if (res.exitCode !== 0) return 0;
    output = res.stdout.toString();
  } catch {
    return 0;
  }
  const rows = output.split(/\r?\n/).flatMap((line) => {
    const values = line.trim().split(/\s+/).map(Number);
    const [pid, ppid, rssKb] = values;
    return Number.isInteger(pid) && Number.isInteger(ppid) && Number.isFinite(rssKb)
      ? [{ pid: pid as number, ppid: ppid as number, rssKb: rssKb as number }]
      : [];
  });
  const children = new Map<number, typeof rows>();
  for (const row of rows) children.set(row.ppid, [...(children.get(row.ppid) ?? []), row]);
  let rssKb = 0;
  const visit = (pid: number) => {
    for (const row of children.get(pid) ?? []) {
      rssKb += row.rssKb;
      visit(row.pid);
    }
  };
  const root = rows.find((row) => row.pid === rootPid);
  if (!root) return 0;
  rssKb += root.rssKb;
  visit(rootPid);
  return rssKb / 1024 ** 2;
}

/** Atomically reserves one shared worker slot across all gate runners on this machine. */
export function reserveWorkerSlot(directory: string, capacity: number, ownerPid = process.pid): string | null {
  mkdirSync(directory, { recursive: true });
  const perl = `
    use Fcntl qw(:flock O_CREAT O_EXCL O_WRONLY);
    my ($dir, $owner, $capacity) = @ARGV;
    open(my $lock, ">>", "$dir/.mutex") or die "worker slots: open mutex: $!\\n";
    flock($lock, LOCK_EX) or die "worker slots: lock mutex: $!\\n";
    my @live;
    for my $path (glob("$dir/slot-*")) {
      open(my $record, "<", $path) or next;
      my $pid = <$record> // "";
      close($record);
      $pid =~ s/\\s+\\z//;
      if ($pid =~ /^\\d+$/ && kill(0, $pid)) { push @live, $path; }
      else { unlink($path); }
    }
    exit 75 if @live >= $capacity;
    my $path = "$dir/slot-$owner-$$";
    sysopen(my $record, $path, O_CREAT | O_EXCL | O_WRONLY, 0600) or die "worker slots: create slot: $!\\n";
    print $record "$owner\\n";
    close($record);
    print "$path\\n";
  `;
  const result = Bun.spawnSync([sysTool("perl", "/usr/bin"), "-e", perl, directory, String(ownerPid), String(capacity)]);
  if (result.exitCode === 75) return null;
  if (result.exitCode !== 0) throw new Error(result.stderr.toString() || `worker slots: could not reserve in ${directory}`);
  return result.stdout.toString().trim();
}

export function workerSlotCount(directory: string): number {
  mkdirSync(directory, { recursive: true });
  const perl = `
    use Fcntl qw(:flock);
    my ($dir) = @ARGV;
    open(my $lock, ">>", "$dir/.mutex") or die "worker slots: open mutex: $!\\n";
    flock($lock, LOCK_EX) or die "worker slots: lock mutex: $!\\n";
    my $count = 0;
    for my $path (glob("$dir/slot-*")) {
      open(my $record, "<", $path) or next;
      my $pid = <$record> // "";
      close($record);
      $pid =~ s/\\s+\\z//;
      if ($pid =~ /^\\d+$/ && kill(0, $pid)) { $count += 1; }
      else { unlink($path); }
    }
    print "$count\\n";
  `;
  const result = Bun.spawnSync([sysTool("perl", "/usr/bin"), "-e", perl, directory]);
  if (result.exitCode !== 0) throw new Error(result.stderr.toString() || `worker slots: could not count ${directory}`);
  return Number(result.stdout.toString().trim());
}

export function parseStackBudget(data: unknown): number {
  if (!data || typeof data !== "object" || !Array.isArray((data as { loaded?: unknown }).loaded)) return 8;
  let bytes = 0;
  for (const loaded of (data as { loaded: unknown[] }).loaded) {
    if (!loaded || typeof loaded !== "object") return 8;
    const entry = loaded as { peakBytes?: unknown; measured?: unknown };
    if (typeof entry.peakBytes !== "number" || !Number.isFinite(entry.peakBytes) || entry.peakBytes < 0 || entry.measured !== true) return 8;
    bytes += entry.peakBytes;
  }
  return bytes / 1024 ** 3;
}

export async function engineResidentGb(stackUrl = process.env.MAIPAI_STACK_URL ?? "http://127.0.0.1:8770/stack/v1/hardware/budget"): Promise<number> {
  try {
    const response = await fetch(stackUrl, { signal: AbortSignal.timeout(1000) });
    if (!response.ok) return 8;
    return parseStackBudget(await response.json());
  } catch {
    return 8;
  }
}

export function memoryPressureLevel(): number {
  if (process.platform !== "darwin") return 0;
  try {
    const result = Bun.spawnSync([sysTool("sysctl", "/usr/sbin", "/sbin"), "-n", "kern.memorystatus_vm_pressure_level"]);
    const level = Number(result.stdout.toString().trim());
    return result.exitCode === 0 && Number.isFinite(level) ? level : 0;
  } catch {
    return 0; // a missing diagnostic tool must never fail the gate
  }
}

export function resourceSnapshot(): ResourceSnapshot {
  return { reclaimableGb: availableGb(), totalGb: totalmem() / 1024 ** 3, pressureLevel: memoryPressureLevel(), devShed: devShedActive() };
}

export interface Summary {
  pass: number;
  fail: number;
  tests: number;
  files: number;
}

/** Reads bun test's closing lines (" 12 pass", " 0 fail", "Ran 12 tests across 3 files."). */
export function parseSummary(output: string): Summary {
  const num = (re: RegExp) => Number(re.exec(output)?.[1] ?? 0);
  const footers = [...output.matchAll(/^Ran (\d+) tests? across (\d+) files?\./gm)];
  const footer = footers.at(-1);
  return {
    pass: num(/^\s*(\d+) pass\b/m),
    fail: num(/^\s*(\d+) fail\b/m),
    tests: Number(footer?.[1] ?? 0),
    files: Number(footer?.[2] ?? 0),
  };
}

/** What a worker that ended without bun's summary leaves to go on: how the process ended, the last test file it named and its last lines. */
export function unfinishedShardReport(label: string, index: number, shards: number, fileCount: number, output: string, exitCode: number | null, signal: string | null): string {
  const how = signal ? `was stopped by ${signal}` : `exited with code ${exitCode ?? "unknown"}`;
  const lines = output.split(/\r?\n/);
  const lastFile = lines.findLast((line) => /^[^\s].*\.(?:test|spec|_test|_spec)\.(?:ts|tsx|js|jsx|mjs|cjs|mts|cts):\s*$/.test(line))?.replace(/:\s*$/, "");
  const ran = parseSummary(output).files;
  return [
    `shard: ${label}: worker ${index + 1}/${shards} ${how} and reported ${ran} of its ${fileCount} files. ${signal ? "Something outside the test run stopped it (a kill, the launcher's limit, or memory); look for what ran at that moment." : "bun ended before its summary (a crash or a process.exit in a test)."}`,
    `shard: ${label}: the last test file it named: ${lastFile ?? "none"}. Its last 40 lines:`,
    ...lines.slice(-40),
  ].join("\n");
}

/** A shard's whole log: what its tests printed to stdout, then bun's own
 * stderr report, which ends with the summary parseSummary() reads. */
export function readShardLog(logPath: string): string {
  const read = (path: string) => (existsSync(path) ? readFileSync(path, "utf8") : "");
  return `${read(`${logPath}.out`)}\n${read(logPath)}`;
}

/** The `(fail) ...` lines of a bun test log: the test names that went red. */
export function failedTests(output: string): string[] {
  return output.split("\n").filter((l) => l.startsWith("(fail)"));
}

/** Test files that contain a `(fail)` line, in the order bun reports them. */
export function failedFiles(output: string): string[] {
  const files = new Set<string>();
  let current = "";
  for (const line of output.split(/\r?\n/)) {
    const header = /^([^\s].*\.(?:test|spec|_test|_spec)\.(?:ts|tsx|js|jsx|mjs|cjs|mts|cts)):\s*$/.exec(line);
    if (header) current = header[1] as string;
    // Bun ends a run with "N tests failed:" and re-lists every failure; those lines belong to earlier files, not the last header.
    else if (/^\d+ tests? failed:\s*$/.test(line)) current = "";
    else if (line.startsWith("(fail)") && current) files.add(current);
  }
  return [...files];
}

/** Per-file seconds from a junit report: the sum of each file's testcase times. */
export function junitFileSeconds(xml: string): Timings {
  const out: Timings = {};
  for (const m of xml.matchAll(/<testcase\b[^>]*?\btime="([\d.]+)"[^>]*?\bfile="([^"]+)"/g)) {
    const file = m[2] as string;
    out[file] = (out[file] ?? 0) + Number(m[1]);
  }
  for (const k of Object.keys(out)) out[k] = Math.round((out[k] as number) * 100) / 100;
  return out;
}

function descendants(pid: number): number[] {
  let output: string;
  try {
    const res = Bun.spawnSync([sysTool("ps", "/bin", "/usr/bin"), "-A", "-o", "pid=,ppid="]);
    if (res.exitCode !== 0) return [];
    output = res.stdout.toString();
  } catch {
    return [];
  }
  const kids = new Map<number, number[]>();
  for (const line of output.split("\n")) {
    const [p, pp] = line.trim().split(/\s+/).map(Number);
    if (!p || pp === undefined) continue;
    kids.set(pp, [...(kids.get(pp) ?? []), p]);
  }
  const all: number[] = [];
  const walk = (x: number) => {
    for (const k of kids.get(x) ?? []) {
      all.push(k);
      walk(k);
    }
  };
  walk(pid);
  return all;
}

/** KIWIX-LEAK-01: processes a test started inside a shard's temp folder (a kiwix-serve sidecar whose --library path lives there)
 * are detached from the shard's process tree once their parent is killed, so killTree misses them and they outlive the run (38
 * orphans, some 21 h old, 2026-12-26). Finds every process whose command line names `dir/` and SIGKILLs it. The folder comes from
 * mkdtemp, so nothing outside this run can match; our own pid never does. */
export function killProcessesUnder(dir: string): number {
  let output: string;
  try {
    const res = Bun.spawnSync([sysTool("ps", "/bin", "/usr/bin"), "-A", "-ww", "-o", "pid=,command="]);
    if (res.exitCode !== 0) return 0;
    output = res.stdout.toString();
  } catch {
    return 0;
  }
  const needle = `${dir.replace(/\/+$/, "")}/`;
  let killed = 0;
  for (const line of output.split("\n")) {
    const m = /^\s*(\d+)\s+(.*)$/.exec(line);
    if (!m || !m[2]!.includes(needle)) continue;
    const pid = Number(m[1]);
    if (pid === process.pid) continue;
    try { process.kill(pid, "SIGKILL"); killed += 1; } catch { /* already gone */ }
  }
  return killed;
}

/** Removes a scratch folder after stopping anything still running from inside it. */
function cleanScratch(dir: string): void {
  killProcessesUnder(dir);
  rmSync(dir, { recursive: true, force: true });
}

function killTree(pid: number): void {
  for (const p of [...descendants(pid).reverse(), pid]) {
    try {
      process.kill(p, "SIGKILL");
    } catch {
      /* already gone */
    }
  }
}

export interface RunOptions {
  dir: string;
  root?: string;
  shards?: number;
  record?: boolean;
  extraArgs?: string[];
  timingsPath?: string;
  ledger?: FlakeLedger;
  /** "gate" (default) excludes the ledger's bench files; "bench" runs only them. */
  lane?: Lane;
  /** Run the ledger's slow-lane files too (default: only when MAIPAI_GATE_INCLUDE_SLOW=1). */
  includeSlow?: boolean;
  failureLog?: string;
  changedFiles?: string[];
  resourceProbe?: () => ResourceSnapshot | Promise<ResourceSnapshot>;
  engineGb?: number;
  gbPerShard?: number;
  sleep?: (milliseconds: number) => Promise<void>;
  /** The clock for the pressure deadline (tests pass a fake one). */
  now?: () => number;
  peakFile?: string;
  workerSlotsDir?: string;
}

export async function run(opts: RunOptions): Promise<number> {
  const dir = resolve(opts.dir);
  const label = opts.dir.replace(/\/$/, "").split("/").pop() ?? "tests";
  const timingsPath = opts.timingsPath ?? join(import.meta.dir, "test-timings.json");
  const allTimings: Record<string, Timings> = existsSync(timingsPath) ? JSON.parse(readFileSync(timingsPath, "utf8")) : {};
  const discovered = discoverTests(dir, opts.root ?? ".");
  const ledger = validateLedger(opts.ledger ?? flakes);
  const lane: Lane = opts.lane ?? "gate";
  const bench = (ledger.bench?.[label] ?? []).map(({ file }) => file);
  const serial = lane === "bench" ? [] : (SERIAL_FILES[label] ?? []);
  const skipped = SKIPPED_FILES[label] ?? [];
  // GATE-SPEED-03 (2027-01-01): the slow lane holds test files of a minute or more (8 backend files were 2,015 of the suite's 2,600 s).
  // A session's check never waits on them; the watcher and the nightly run set MAIPAI_GATE_INCLUDE_SLOW=1, so main still goes red on one.
  // GATE-SPEED-12: the run-alone files join the slow lane for a session's check. They run one at a time at 1 to 3 minutes each (ten
  // of them held a whole check for 20 minutes on 2027-01-01); the watcher still runs every one of them alone on main.
  const slow = [...slowFilesFor(ledger, label), ...(SERIAL_FILES[label] ?? [])];
  const includeSlow = (opts.includeSlow ?? process.env.MAIPAI_GATE_INCLUDE_SLOW === "1") || lane === "bench";
  const inLane = (f: string) => (lane === "bench" ? bench.includes(f) : !bench.includes(f) && (includeSlow || !slow.includes(f)));
  if (lane === "gate" && !includeSlow && slow.length > 0) console.log(`shard: ${label}: ${slow.length} slow-lane files left to the watcher (MAIPAI_GATE_INCLUDE_SLOW=1 runs them here)`);
  const knownRed = label === "backend" ? KNOWN_RED_SRC_TESTS : [];
  const files = discovered.filter((f) => inLane(f) && !serial.includes(f) && !skipped.includes(f) && !knownRed.includes(f));
  const serialFiles = discovered.filter((f) => inLane(f) && serial.includes(f));
  if (lane === "bench") console.log(`shard: ${label}: bench lane, ${files.length} of ${bench.length} listed bench files found`);
  if (files.length === 0 && serialFiles.length === 0) {
    console.log(`shard: no test files under ${dir}`);
    return 0;
  }
  const probe = opts.resourceProbe ?? resourceSnapshot;
  const workerSlotsDir = opts.workerSlotsDir;
  const initialResources = await probe();
  const engineGb = opts.engineGb ?? await engineResidentGb();
  const peakFile = opts.peakFile ?? (process.env.MAIPAI_GATE_SHARD_PEAKS_DIR ? join(process.env.MAIPAI_GATE_SHARD_PEAKS_DIR, `${label}.json`) : undefined);
  let shardPeakGb = opts.gbPerShard ?? 1.25;
  /** The worst measured worker's excess over the typical one, held back once from free memory. */
  let outlierGb = 0;
  if (peakFile && existsSync(peakFile)) {
    try {
      const record = JSON.parse(readFileSync(peakFile, "utf8")) as { peakGb?: unknown; worstGb?: unknown };
      const saved = Number(record.peakGb);
      if (Number.isFinite(saved) && saved > 0) shardPeakGb = Math.max(shardPeakGb, saved);
      const worst = Number(record.worstGb);
      if (Number.isFinite(worst) && worst > shardPeakGb) outlierGb = worst - shardPeakGb;
    } catch { /* use the conservative bootstrap peak */ }
  }
  const initialReservedGb = workerSlotsDir ? workerSlotCount(workerSlotsDir) * shardPeakGb : 0;
  const maxWorkers = files.length === 0 ? 0 : chooseShardCount({
    env: process.env.MAIPAI_GATE_SHARDS,
    cores: cpus().length, load: loadavg()[0],
    minShards: Number.parseInt(process.env.MAIPAI_GATE_MIN_SHARDS ?? "", 10) || undefined,
    freeGb: Math.max(0, initialResources.reclaimableGb - outlierGb) + initialReservedGb,
    totalGb: initialResources.totalGb,
    engineGb,
    osReserveGb: 3,
    files: files.length,
    gbPerShard: shardPeakGb,
  });
  const requestedWorkers = opts.shards === undefined ? maxWorkers : Math.max(1, Math.min(opts.shards, maxWorkers));
  const n = files.length === 0 ? 0 : requestedWorkers;
  const plan = balance(files, allTimings[label] ?? {}, planSize(files.length, n));
  const started = Date.now();
  const scratch = mkdtempSync(join(tmpdir(), "maipai-gate-shards-"));
  console.log(`shard: ${label}: ${files.length} parallel files in ${plan.length} shards; ${serialFiles.length} serial; ${skipped.length} skipped (workers capped by ${shardPeakGb.toFixed(2)} GB measured/bootstrap peak, engine reserve ${engineGb.toFixed(2)} GB, pressure ${initialResources.pressureLevel})`);

  interface Live {
    index: number;
    proc: ReturnType<typeof Bun.spawn>;
    logPath: string;
    junit: string;
    done: Promise<number>;
    files: string[];
  }
  const live: Live[] = [];
  const active = new Set<Live>();
  let firstFail: { shard: Live; code: number; line?: string } | null = null;
  let maxObservedPeakGb = 0;
  const workerPeaks: number[] = [];
  const flakyCandidates = new Map<string, { entry: FlakeEntry; line: string }>();
  const unlistedFailures = new Map<string, { line: string; shard: Live }>();
  const serialUnlistedFailures = new Map<string, { line: string; file: string }>();
  const liveEntries = ledger.flakes.filter((entry) => entry.deadline >= new Date().toISOString().slice(0, 10));
  const changedFiles = opts.changedFiles ?? changedTestFiles(dir, liveEntries);
  const eligible = (entry: FlakeEntry) => entry.workspace === label && !changedFiles.includes(entry.file);
  const uniqueTestFile = (entry: FlakeEntry) => {
    const leaf = entry.test.split(" > ").at(-1) ?? entry.test;
    const quotedTitle = new RegExp(`\\b(?:test|it)\\s*\\(\\s*(["'\x60])${leaf.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\1`);
    return discovered.filter((file) => quotedTitle.test(readFileSync(join(dir, file), "utf8")));
  };
  const recordFlaky = (entry: FlakeEntry, line: string) => {
    if (opts.failureLog ?? process.env.GATE_FAILURE_LOG) appendFileSync(opts.failureLog ?? process.env.GATE_FAILURE_LOG as string, `flaky\t${entry.workspace}/${entry.file} > ${entry.test}\t${entry.owner}\t${entry.deadline}\t${line}\n`);
  };
  const cleanFailureName = (line: string) => line.replace(/^\(fail\)\s*/, "").replace(/\s+\[[^\]]+\]\s*$/, "").trim();
  const isListed = (line: string, shardFiles: string[]) => {
    const name = cleanFailureName(line);
    const found = liveEntries.filter((entry) => eligible(entry) && shardFiles.includes(entry.file) && entry.test === name && uniqueTestFile(entry).length === 1 && uniqueTestFile(entry)[0] === entry.file);
    return found.length === 1 ? found[0] : undefined;
  };
  const stopAll = (except?: Live) => {
    for (const s of active) if (s !== except) killTree(s.proc.pid);
  };

  const launchShard = (shardFiles: string[], index: number, slot: string | undefined) => {
    const tmp = join(scratch, `s${index}`);
    Bun.spawnSync([sysTool("mkdir", "/bin"), "-p", tmp]);
    const logPath = join(scratch, `s${index}.log`);
    const slowLine = slowFilesLine(shardFiles, allTimings[label] ?? {});
    if (slowLine) console.log(`shard: worker ${index + 1}: ${slowLine}`);
    const junit = join(scratch, `s${index}.xml`);
    const args = ["test", "--timeout", String(TEST_TIMEOUT_MS), ...(opts.record ? [`--reporter=junit`, `--reporter-outfile=${junit}`] : []), ...(opts.extraArgs ?? []), ...shardFiles.map((f) => (f.startsWith("./") ? f : `./${f}`))];
    const proc = Bun.spawn(niceWrap(capWrap(["bun", ...args])), {
      cwd: dir,
      env: { ...process.env, TMPDIR: tmp },
      // Two sinks on one path each write from offset 0 and overwrite each
      // other (a test that prints to stdout clobbered bun's own summary on
      // stderr, so a green shard read as "ran 1 of 9 files"): stdout gets
      // its own file and readShardLog() joins them, the summary last.
      stdout: "pipe",
      stderr: "pipe",
    });
    const shard: Live = { index, proc, logPath, junit, files: shardFiles, done: Promise.resolve(0) };
    active.add(shard);
    setSlotOwner(slot, proc.pid);
    let shardPeakGb = processTreeRssGb(proc.pid);
    maxObservedPeakGb = Math.max(maxObservedPeakGb, shardPeakGb);
    const sampler = setInterval(() => {
      shardPeakGb = Math.max(shardPeakGb, processTreeRssGb(proc.pid));
      maxObservedPeakGb = Math.max(maxObservedPeakGb, shardPeakGb);
    }, 1000);
    const drain = async (stream: ReadableStream<Uint8Array>, path: string) => {
      const reader = stream.getReader();
      const decoder = new TextDecoder();
      let pending = "";
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        const chunk = decoder.decode(value, { stream: true });
        appendFileSync(path, chunk);
        pending += chunk;
        const lines = pending.split(/\r?\n/);
        pending = lines.pop() ?? "";
        for (const line of lines) {
          if (!line.startsWith("(fail)")) continue;
          const entry = isListed(line, shardFiles);
          if (entry) flakyCandidates.set(`${entry.workspace}/${entry.file}\0${entry.test}`, { entry, line });
          else if (!unlistedFailures.has(`${shard.index}\0${line}`)) unlistedFailures.set(`${shard.index}\0${line}`, { line, shard });
        }
      }
      if (pending.startsWith("(fail)")) {
        const entry = isListed(pending, shardFiles);
        if (entry) flakyCandidates.set(`${entry.workspace}/${entry.file}\0${entry.test}`, { entry, line: pending });
        else if (!unlistedFailures.has(`${shard.index}\0${pending}`)) unlistedFailures.set(`${shard.index}\0${pending}`, { line: pending, shard });
      }
    };
    shard.done = Promise.all([drain(proc.stdout, `${logPath}.out`), drain(proc.stderr, logPath), proc.exited]).then(([, , code]) => {
      const failures = failedTests(readShardLog(logPath));
      const allListed = failures.length > 0 && failures.every((line) => isListed(line, shardFiles));
      if (code !== 0 && failures.length === 0 && !allListed && !firstFail) { firstFail = { shard, code }; }
      return code;
    }).finally(() => {
      clearInterval(sampler);
      shardPeakGb = Math.max(shardPeakGb, processTreeRssGb(proc.pid));
      maxObservedPeakGb = Math.max(maxObservedPeakGb, shardPeakGb);
      workerPeaks.push(shardPeakGb);
      killProcessesUnder(tmp);
      active.delete(shard);
      releaseSlot(slot);
    });
    live.push(shard);
  };

  const onSignal = () => {
    stopAll();
    cleanScratch(scratch);
    process.exit(130);
  };
  process.on("SIGINT", onSignal);
  process.on("SIGTERM", onSignal);

  const pause = opts.sleep ?? ((milliseconds: number) => Bun.sleep(milliseconds));
  // HOST-GUARD-09: under pressure the run sheds to one worker (only when there is room for two worker peaks), and after
  // pressureWaitMs of continuous pressure it starts nothing more, lets running workers finish and exits DEFERRED_EXIT.
  const clock = opts.now ?? Date.now;
  const waitMs = pressureWaitMs();
  let pressureSince: number | null = null;
  let deferred: string | null = null;
  const tight = (resources: ResourceSnapshot) => {
    const under = resources.pressureLevel >= 2 || resources.devShed === true;
    if (!under) { pressureSince = null; return false; }
    pressureSince ??= clock();
    if (!deferred && clock() - pressureSince >= waitMs) {
      deferred = `${resources.devShed ? "the host guard paused heavy development work" : `memory pressure level ${resources.pressureLevel}`} for ${Math.round((clock() - pressureSince) / 1000)} s`;
      console.log(`shard: ${deferred}; starting nothing more`);
    }
    return true;
  };
  const roomForOne = (resources: ResourceSnapshot) => resources.reclaimableGb >= 2 * shardPeakGb;
  const reserveSharedSlot = (capacity: number) => workerSlotsDir ? reserveWorkerSlot(workerSlotsDir, capacity) : undefined;
  const setSlotOwner = (slot: string | undefined, pid: number) => {
    if (!slot) return;
    const replacement = join(dirname(slot), `.worker-slot-owner-${process.pid}`);
    writeFileSync(replacement, `${pid}\n`);
    renameSync(replacement, slot);
  };
  const releaseSlot = (slot: string | undefined) => {
    if (slot) rmSync(slot, { force: true });
  };
  /** A slot for one serial worker, or undefined when the run was deferred for memory (the caller stops). */
  const reserveForSingleWorker = async () => {
    while (true) {
      const resources = await probe();
      if (tight(resources)) {
        if (deferred) return undefined;
        if (!roomForOne(resources)) {
          console.log(`shard: pressure ${resources.pressureLevel}; pausing new workers`);
          await pause(1000);
          continue;
        }
      }
      const reservedGb = workerSlotsDir ? workerSlotCount(workerSlotsDir) * shardPeakGb : 0;
      const capacity = chooseShardCount({ cores: cpus().length, load: loadavg()[0], freeGb: Math.max(0, resources.reclaimableGb - outlierGb) + reservedGb, totalGb: resources.totalGb, engineGb, osReserveGb: 3, files: GLOBAL_WORKER_CAP, gbPerShard: shardPeakGb });
      const slot = reserveSharedSlot(capacity);
      if (slot !== null) return slot;
      console.log("shard: waiting for a shared worker slot");
      await pause(1000);
    }
  };
  const liveFloor = Number.parseInt(process.env.MAIPAI_GATE_MIN_SHARDS ?? "", 10) || undefined;
  let nextShard = 0;
  let yieldedMs = 0;
  const familyBusy = familyYield();
  let saidFamily = false;
  let saidPool = false;
  const yieldMaxMs = (Number.isFinite(Number(process.env.MAIPAI_GATE_YIELD_MAX)) ? Number(process.env.MAIPAI_GATE_YIELD_MAX) : 600) * 1000;
  while (nextShard < plan.length || active.size > 0) {
    if (firstFail || deferred) {
      nextShard = plan.length;
      if (active.size === 0) break;
      await Promise.race([...active].map((shard) => shard.done));
      continue;
    }
    const resources = await probe();
    // GATE-SPEED-14: the load floor applies while the run goes on, not only at its start. The one-minute load counts this run's own
    // niced workers, so without a floor a run at 16 workers read its own load, fell to 2 and stayed there (three suites shared 2 slots).
    const currentCap = chooseShardCount({
      cores: cpus().length, load: loadavg()[0], minShards: liveFloor,
      freeGb: Math.max(0, resources.reclaimableGb - outlierGb) + (workerSlotsDir ? workerSlotCount(workerSlotsDir) * shardPeakGb : 0),
      totalGb: resources.totalGb,
      engineGb,
      osReserveGb: 3,
      files: Math.max(1, plan.length),
      gbPerShard: shardPeakGb,
    });
    const globalCap = chooseShardCount({
      cores: cpus().length, load: loadavg()[0], minShards: Math.max(POOL_LOAD_FLOOR, liveFloor ?? 0),
      freeGb: Math.max(0, resources.reclaimableGb - outlierGb) + (workerSlotsDir ? workerSlotCount(workerSlotsDir) * shardPeakGb : 0),
      totalGb: resources.totalGb,
      engineGb,
      osReserveGb: 3,
      files: GLOBAL_WORKER_CAP,
      gbPerShard: shardPeakGb,
    });
    const underPressure = tight(resources);
    if (deferred) continue;
    if (nextShard < plan.length && yieldedMs < yieldMaxMs && landingActive(process.env, clock())) {
      if (yieldedMs === 0) console.log("shard: a landing is running; starting no new workers until it ends");
      const t0 = clock();
      await Promise.race([pause(1000), ...[...active].map((shard) => shard.done)]);
      yieldedMs += Math.max(1000, clock() - t0);
      continue;
    }
    // GATE-SPEED-08: while a person uses the hub the run keeps going on half its workers (they are already niced below a voice turn).
    // Starting none at all left whole checks idle for up to ten minutes on 2027-01-01.
    const personThere = nextShard < plan.length && familyBusy(clock());
    if (personThere && !saidFamily) { saidFamily = true; console.log("shard: a person is using the hub; running on half the workers until they stop"); }
    // Under pressure: one worker at a time, and only with room for two worker peaks. The source throttle hook caps the rest.
    const cap = underPressure ? (roomForOne(resources) ? 1 : 0) : familyCap(Math.min(n, sourceThrottleCap(currentCap)), personThere); // extra processes queue; they never add concurrency
    if (active.size >= cap || nextShard >= plan.length) {
      if (active.size > 0) {
        await Promise.race([...active].map((shard) => shard.done));
      } else if (nextShard < plan.length) {
        console.log(`shard: pressure ${resources.pressureLevel}; pausing new workers`);
        await pause(1000);
      } else {
        break;
      }
      continue;
    }
    const slot = reserveSharedSlot(globalCap);
    if (slot === null) {
      if (!saidPool) { saidPool = true; console.log(`shard: waiting for a shared worker slot (the machine-wide pool holds ${globalCap} now and all are in use by other runs)`); }
      if (active.size > 0) await Promise.race([...active].map((shard) => shard.done));
      else await pause(1000);
      continue;
    }
    launchShard(plan[nextShard] as string[], nextShard, slot);
    nextShard += 1;
  }
  await Promise.all(live.map((s) => s.done));

  // Any shard that failed without a parsable test name is a compile/crash
  // failure. Preserve the existing fast failure behavior for that case.
  if (!firstFail) {
    for (const shard of live) {
      const code = await shard.proc.exited;
      const out = readShardLog(shard.logPath);
      if (code !== 0 && failedTests(out).length === 0 && failedFiles(out).length === 0) {
        firstFail = { shard, code };
        break;
      }
    }
  }

  // Real network tests and UI fetch mocks run alone after parallel shards to
  // avoid cross-file multicast and process-global fetch interference.
  for (const file of serialFiles) {
    if (firstFail || deferred) break;
    const slot = await reserveForSingleWorker();
    if (deferred) break;
    const proc = Bun.spawn(capWrap(["bun", "test", "--timeout", String(TEST_TIMEOUT_MS), file.startsWith("./") ? file : `./${file}`]), {
      cwd: dir,
      env: process.env,
      stdout: "pipe",
      stderr: "pipe",
    });
    setSlotOwner(slot, proc.pid);
    let serialPeakGb = processTreeRssGb(proc.pid);
    const serialSampler = setInterval(() => {
      serialPeakGb = Math.max(serialPeakGb, processTreeRssGb(proc.pid));
      maxObservedPeakGb = Math.max(maxObservedPeakGb, serialPeakGb);
    }, 1000);
    const [stdout, stderr] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text()]);
    const code = await proc.exited;
    releaseSlot(slot);
    clearInterval(serialSampler);
    serialPeakGb = Math.max(serialPeakGb, processTreeRssGb(proc.pid));
    maxObservedPeakGb = Math.max(maxObservedPeakGb, serialPeakGb);
    process.stdout.write(stdout);
    process.stderr.write(stderr);
    if (code !== 0) {
      const failures = failedTests(`${stdout}\n${stderr}`);
      const allListed = failures.length > 0 && failures.every((line) => isListed(line, [file]));
      if (allListed) for (const line of failures) { const entry = isListed(line, [file]); if (entry) flakyCandidates.set(`${entry.workspace}/${entry.file}\0${entry.test}`, { entry, line }); }
      else if (failures.length > 0) for (const line of failures) serialUnlistedFailures.set(`${file}\0${line}`, { file, line });
      else firstFail = { shard: { index: plan.length, proc, logPath: "", junit: "", files: [file], done: Promise.resolve(code) }, code };
    }
  }

  for (const { file, line } of serialUnlistedFailures.values()) {
    unlistedFailures.set(`serial\0${file}\0${line}`, {
      line,
      shard: { index: plan.length, proc: {} as ReturnType<typeof Bun.spawn>, logPath: "", junit: "", files: [file], done: Promise.resolve(1) },
    });
  }

  // Rerun each listed, unchanged test once, by its exact name, after all
  // shards have finished. Expired entries were excluded above and therefore
  // fail fast as ordinary failures.
  if (!firstFail && !deferred) for (const { entry, line } of flakyCandidates.values()) {
    const slot = await reserveForSingleWorker();
    if (deferred) break;
    // bun's -t matches "describe test" joined by single spaces, never the
    // " > " the failure line prints; the " > " form matched 0 tests and the
    // rerun exited 1, so a listed flake still went red (#216, 2026-10-16).
    const exactName = `^${entry.test.split(" > ").join(" ").replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`;
    const proc = Bun.spawn(capWrap(["bun", "test", "--timeout", String(TEST_TIMEOUT_MS), entry.file, "-t", exactName]), { cwd: dir, env: process.env, stdout: "pipe", stderr: "pipe" });
    setSlotOwner(slot, proc.pid);
    const [stdout, stderr] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text()]);
    const rerunCode = await proc.exited;
    releaseSlot(slot);
    if (rerunCode !== 0) {
      process.stdout.write(stdout);
      process.stderr.write(stderr);
      firstFail = { shard: { index: plan.length, proc, logPath: "", junit: "", files: [entry.file], done: Promise.resolve(rerunCode) }, code: rerunCode, line };
      break;
    }
    console.log(`FLAKY ${entry.workspace}/${entry.file} > ${entry.test} (passed on one isolated rerun)`);
    recordFlaky(entry, line);
  }

  // Rerun each unlisted failing file once, by itself. A repeat failure is a
  // real failure; a pass is recorded in the same event log used by stats.
  if (!firstFail && !deferred) {
    const unlistedFiles = new Map<string, { shard: Live; line: string }>();
    for (const { line, shard } of unlistedFailures.values()) {
      const parsed = shard.logPath ? failedFiles(readShardLog(shard.logPath)) : [];
      const fallback = parsed.length ? parsed : shard.files;
      for (const file of fallback) if (!unlistedFiles.has(file)) unlistedFiles.set(file, { shard, line });
    }
    for (const [file, failure] of unlistedFiles) {
      const slot = await reserveForSingleWorker();
      if (deferred) break;
      const proc = Bun.spawn(capWrap(["bun", "test", "--timeout", String(TEST_TIMEOUT_MS), file.startsWith("./") ? file : `./${file}`]), { cwd: dir, env: process.env, stdout: "pipe", stderr: "pipe" });
      setSlotOwner(slot, proc.pid);
      const [stdout, stderr] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text()]);
      const rerunCode = await proc.exited;
      releaseSlot(slot);
      if (rerunCode !== 0) {
        process.stdout.write(stdout);
        process.stderr.write(stderr);
        firstFail = { shard: failure.shard, code: rerunCode, line: failure.line };
        break;
      }
      console.log(`FLAKY-UNLISTED ${label}/${file} (failed in the shard, passed on one isolated rerun)`);
      if (opts.failureLog ?? process.env.GATE_FAILURE_LOG) appendFileSync(opts.failureLog ?? process.env.GATE_FAILURE_LOG as string, `flaky\t${label}/${file} > ${cleanFailureName(failure.line)}\tgate\t\t${failure.line}\n`);
    }
  }

  if (peakFile && maxObservedPeakGb > 0) {
    try {
      mkdirSync(dirname(peakFile), { recursive: true });
      const measured = workerBudget(workerPeaks.length > 0 ? workerPeaks : [maxObservedPeakGb]);
      const worstGb = Math.max(measured.worstGb, maxObservedPeakGb);
      writeFileSync(peakFile, `${JSON.stringify({ peakGb: measured.typicalGb, worstGb, workers: workerPeaks.length, measuredAt: new Date().toISOString(), platform: process.platform })}\n`);
      console.log(`shard: a typical worker peaked at ${measured.typicalGb.toFixed(2)} GB (worst ${worstGb.toFixed(2)} GB, ${workerPeaks.length} workers); this run budgeted ${shardPeakGb.toFixed(2)} GB each; saved ${peakFile}`);
    } catch (error) {
      console.warn(`shard: could not save measured worker peak: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  const elapsed = (Date.now() - started) / 1000;
  // A real failure seen before the deferral still fails the run; otherwise a deferred run is neither a pass nor a failure.
  if (deferred && !firstFail) {
    console.log(`shard: deferred (memory): ${label}: ${deferred}; not a pass and not a failure of the code under test; run it again when the Mac has room`);
    cleanScratch(scratch);
    return DEFERRED_EXIT;
  }
  let code = 0;
  const failure = firstFail as { shard: Live; code: number; line?: string } | null;
  if (failure) {
    code = failure.code;
    const out = failure.shard.logPath ? readShardLog(failure.shard.logPath) : (failure.line ?? "");
    const lines = out.split("\n");
    console.log(`== shard ${failure.shard.index + 1}/${plan.length} FAILED (exit ${code}); the other shards were stopped. Its last 120 lines:`);
    console.log(lines.slice(-120).join("\n"));
    const failed = failedTests(out);
    console.log(`shard: ${label}: FAILED after ${elapsed.toFixed(1)}s, ${failed.length} failing test(s):`);
    for (const l of failed) console.log(`  ${l}`);
    // A failure that does not repeat alone usually depends on which files
    // shared the process: name them, in run order, to reproduce it.
    console.log(`shard: files in the failing shard, in run order: ${failure.shard.files.join(" ")}`);
    console.log(`shard: failing files: ${failedFiles(out).join(" ")}`);
  } else {
    const total: Summary = { pass: 0, fail: 0, tests: 0, files: 0 };
    for (const s of live) {
      const sm = parseSummary(readShardLog(s.logPath));
      total.pass += sm.pass;
      total.fail += sm.fail;
      total.tests += sm.tests;
      total.files += sm.files;
    }
    console.log(`shard: ${label}: ${total.pass} pass, ${total.fail} fail`);
    console.log(`Ran ${total.tests} tests across ${total.files} files in ${plan.length} shards. [${elapsed.toFixed(1)}s]`);
    if (total.files !== files.length) {
      console.log(`shard: ${label}: expected ${files.length} files but bun ran ${total.files}; a shard did not finish cleanly`);
      // Say which worker it was and how it ended. On 2026-12-14 a 600-file worker ended with no summary after 2,500 s and this line
      // was all the gate printed: its log is deleted with the scratch folder, so nothing was left to tell a kill from a crash.
      for (const s of live) {
        const out = readShardLog(s.logPath);
        if (parseSummary(out).files === s.files.length) continue;
        console.log(unfinishedShardReport(label, s.index, plan.length, s.files.length, out, s.proc.exitCode, s.proc.signalCode));
      }
      code = 1;
    }
    if (opts.record && code === 0) {
      const merged: Timings = {};
      for (const s of live) Object.assign(merged, junitFileSeconds(existsSync(s.junit) ? readFileSync(s.junit, "utf8") : ""));
      for (const f of files) merged[f] ??= 0.1;
      allTimings[label] = Object.fromEntries(Object.entries(merged).sort(([a], [b]) => a.localeCompare(b)));
      writeFileSync(timingsPath, `${JSON.stringify(allTimings, null, 1)}\n`);
      console.log(`shard: recorded ${files.length} timings for ${label} in ${timingsPath}`);
    }
  }
  cleanScratch(scratch);
  return code;
}

function changedTestFiles(dir: string, entries: FlakeEntry[]): string[] {
  if (!entries.length) return [];
  const base = process.env.GATE_DIFF_BASE;
  if (!base) return entries.map((entry) => entry.file);
  const result = Bun.spawnSync(["git", "diff", "--name-only", base, "--", ...entries.map((entry) => entry.file)], { cwd: dir });
  const untracked = Bun.spawnSync(["git", "ls-files", "--others", "--exclude-standard", "--", ...entries.map((entry) => entry.file)], { cwd: dir });
  if (result.exitCode !== 0 || untracked.exitCode !== 0) return entries.map((entry) => entry.file);
  return [...new Set([...result.stdout.toString().split(/\r?\n/), ...untracked.stdout.toString().split(/\r?\n/)].filter(Boolean))];
}

/** Reclaimable memory in GB (free + inactive + speculative + purgeable pages on macOS). */
export function availableGb(): number {
  try {
    if (process.platform === "darwin") {
      const out = Bun.spawnSync([sysTool("vm_stat", "/usr/bin")]).stdout.toString();
      const page = Number(/page size of (\d+) bytes/.exec(out)?.[1] ?? 16384);
      const pages = (k: string) => Number(new RegExp(`${k}:\\s+(\\d+)`).exec(out)?.[1] ?? 0);
      const reclaimable = ((pages("Pages free") + pages("Pages inactive") + pages("Pages speculative") + pages("Pages purgeable")) * page) / 1024 ** 3;
      return reclaimable;
    }
    const m = /MemAvailable:\s+(\d+) kB/.exec(readFileSync("/proc/meminfo", "utf8"));
    if (m) return Number(m[1]) / 1024 ** 2;
  } catch {
    /* fall through */
  }
  return freemem() / 1024 ** 3;
}

/**
 * DEV-BUDGET-01: a suite run started on its own (the lander, the watcher, the nightly, a person) goes through the job launcher, so it
 * has a process group, a time limit and an audit line; a run already inside a launcher job (check.sh under `wt.sh check`) is left alone.
 * MAIPAI_JOBS_OFF=1 skips it. A run the launcher stops or defers ends non-zero and says UNFINISHED: never a pass.
 */
export function jobWrapArgs(argv: string[], env: Record<string, string | undefined>, scriptPath: string, launcher: string): string[] | null {
  if (env.MAIPAI_JOB_ID || env.MAIPAI_JOBS_OFF === "1") return null;
  return ["bash", launcher, "run", "--type", "test", "--timeout", env.MAIPAI_GATE_JOB_TIMEOUT ?? "90m", "--", process.execPath, scriptPath, ...argv];
}

if (import.meta.main) {
  const argv = Bun.argv.slice(2);
  const wrapped = jobWrapArgs(argv, process.env, import.meta.path, join(import.meta.dir, "..", "jobs", "job.sh"));
  if (wrapped && existsSync(wrapped[1]!)) {
    const res = Bun.spawnSync(wrapped, { stdin: "inherit", stdout: "inherit", stderr: "inherit", env: process.env });
    process.exit(res.exitCode ?? 1);
  }
  const sep = argv.indexOf("--");
  const own = sep === -1 ? argv : argv.slice(0, sep);
  const extraArgs = sep === -1 ? [] : argv.slice(sep + 1);
  const get = (k: string) => {
    const i = own.indexOf(k);
    return i === -1 ? undefined : own[i + 1];
  };
  const dir = get("--dir");
  if (!dir) {
    console.error("usage: bun scripts/gate/shardTests.ts --dir <workspace> [--root tests] [--shards N] [--lane gate|bench] [--record] [-- bun test args]");
    process.exit(2);
  }
  const shards = get("--shards") ? Number(get("--shards")) : undefined;
  const laneArg = get("--lane") ?? "gate";
  if (laneArg !== "gate" && laneArg !== "bench") { console.error(`unknown lane "${laneArg}"; use gate or bench`); process.exit(2); }
  const code = await run({ dir, root: get("--root"), shards, lane: laneArg, record: own.includes("--record"), extraArgs, workerSlotsDir: process.env.MAIPAI_GATE_WORKER_SLOTS_DIR });
  console.log(`shard: exit ${code}`);
  process.exit(code);
}
