// The sidecar contract (platform plan 4.12, docs/plans/session-f-platform-
// and-trust.md step 2): one registry, one supervisor, for every background
// process the hub runs beside itself - D's SearXNG, C's voice programs,
// and this hub's own LLM engine processes. Declared once
// (registerSidecar), supervised the same way regardless of who registered
// it: spawn, poll health, restart with backoff, a bounded log ring, and a
// graceful-exit hook so a detached child never outlives the hub process
// and holds its port hostage across the next restart - the exact failure
// llmSupervisor.ts's own freePort() comment documents living through
// before this file existed to prevent it at the source.
//
// The wave-2 contract ("F to C and D: issues and sidecars") ships this
// alone, merged to main second (right after lib/issues.ts), so the other
// sessions can register their own sidecars against the real thing.
//
// A crashed or unhealthy sidecar raises a real Repairs issue
// (source `sidecar:<id>`) with a one-click fix wired to registerFixHandler
// - the same mechanism POST /api/repairs/:id/fix already calls into - and
// resolves it the moment health returns, so this is real Repairs content
// from the day it ships, not a mechanism waiting for a first caller.
import { TIMEOUTS } from "@/lib/timeouts";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { raiseIssue, resolveIssue, listIssues, registerFixHandler, type RaiseIssueInput } from "@/lib/issues";
import { hotReloadState } from "@/lib/hotReloadState";
import { withTimeout } from "@maipai/core/src/withTimeout";
import type { Logger } from "@maipai/core/src/log";
import { classDir } from "@/lib/paths";
import { followingLogger } from "@/lib/log";
import { readProcessFacts, type ProcessFacts } from "@/lib/instanceLock";
import type { EngineHealthEntry, EngineHealthKind } from "@/wire";
import { classFolderMissing, makeDir } from "@/lib/classFolders";

const execFileAsync = promisify(execFile);

// ENGINE-PORT-01 (dev.md "The generation_failed outage on the new path
// was a killed engine, not a prompt shape," 2026-09-23): freePort()
// used to kill whatever held the target port unconditionally - fine
// for a genuine orphan (this exact install's own previous instance,
// left over from a crash or a dev reload), a real bug for a live
// foreign process (the household's own currently-running hub, killed
// by a second, unrelated process - a headless repro, a bench, a
// sibling worktree - that called spawnAndWaitHealthy() with the same
// production-default port and had no way to know one was already
// there). The fix is ownership, not politeness: this install persists
// which pid it last spawned on each port to a small on-disk record (a
// plain file, not a lock - MAIPAI_DATA_DIR-scoped, so a test's own
// scratch data dir gets its own empty record and never reads or writes
// the real household's), and freePort() only ever kills a pid that
// record names. A pid on the port that record does NOT name is a live
// foreign holder: never killed, the spawn is refused instead, and the
// condition is both logged (pid and reason, every time) and left for
// the caller to report on the health list, exactly like any other
// engine failure.
interface OwnedPortRecord {
  pid: number;
  command: string;
  startedAt: string;
}

// BACKLOG.md's own ENGINE-PORT-01 row: "beside data/local-app/pid" -
// scripts/app.sh already writes this install's own hub pid to
// data/local-app/pid (tests/localApp.test.ts), so the engines' own pid
// record lives right next to it, the same directory standing for "this
// exact install's own process identity," rather than a second,
// unrelated directory this file would otherwise invent.
function ownedPortsFile(): string {
  return join(classDir("runtime"), "engine-pids.json");
}

function readOwnedPorts(): Record<string, OwnedPortRecord> {
  try {
    return JSON.parse(readFileSync(ownedPortsFile(), "utf-8")) as Record<string, OwnedPortRecord>;
  } catch {
    return {};
  }
}

function writeOwnedPorts(record: Record<string, OwnedPortRecord>): void {
  const file = ownedPortsFile();
  if (classFolderMissing(classDir("runtime"))) return; // only the orphan sweep is lost
  makeDir(classDir("runtime"), { recursive: true });
  writeFileSync(file, JSON.stringify(record, null, 2));
}

/** Called once a spawn on `port` has actually passed its health check
 * (spawnAndWaitHealthy(), below) - this install's own record of "the
 * last pid I put on this port," read back by the next freePort() call
 * against the same port, whether that's later this run or a fresh
 * process after a restart. */
function recordOwnedPort(port: number, pid: number, command: string): void {
  const record = readOwnedPorts();
  record[String(port)] = { pid, command, startedAt: new Date().toISOString() };
  writeOwnedPorts(record);
}

function ownedPid(port: number): number | null {
  return readOwnedPorts()[String(port)]?.pid ?? null;
}

/** Every port this install recorded a child on (OPS-09): the readiness check asks who holds each. */
export function recordedEnginePorts(): number[] {
  return Object.keys(readOwnedPorts()).map(Number).filter((port) => Number.isInteger(port) && port > 0);
}

/** Pids listening on a local TCP port. Best effort: no `lsof` or a slow one reads as nobody. */
export function listenerPids(port: number): number[] {
  try {
    const out = Bun.spawnSync(["lsof", "-nP", `-iTCP:${port}`, "-sTCP:LISTEN", "-t"], { timeout: 3_000 }).stdout.toString();
    return out.split("\n").map((line) => Number(line.trim())).filter((pid) => Number.isInteger(pid) && pid > 0);
  } catch { return []; }
}

/** OPS-09: who holds a bound port. "own" only when a holder is the exact pid this install recorded when it spawned the
 * child (engine-pids.json); never decided by a process name or command pattern. */
export type PortHolder = { kind: "free" } | { kind: "own"; pid: number } | { kind: "foreign"; pid: number };

export function classifyPortHolder(port: number, listeners: readonly number[]): PortHolder {
  if (listeners.length === 0) return { kind: "free" };
  const recorded = ownedPid(port);
  if (recorded !== null && listeners.includes(recorded)) return { kind: "own", pid: recorded };
  return { kind: "foreign", pid: listeners[0]! };
}

/** The plain-words line for a bound port, or null when nothing holds it. */
export function portHolderNote(port: number, holder: PortHolder): string | null {
  if (holder.kind === "free") return null;
  if (holder.kind === "own") return `our own previous engine is still running (pid ${holder.pid})`;
  return `another program holds port ${port} (pid ${holder.pid})`;
}

/** In-memory, this-process-only: the last port freePort() refused to
 * touch because a live foreign process held it, so a caller (the
 * health status functions) can report the condition without freePort()
 * itself knowing anything about engine roles or the wire shape. Reset
 * the moment that same port is later freed or spawned onto
 * successfully - a stale "blocked" reading a caller couldn't reproduce
 * would be its own bug. */
const blockedPorts = new Map<number, { pid: number; command: string; at: string; startedAtMs: number }>();

export function blockedPortReason(port: number): { pid: number; command: string; at: string } | undefined {
  const holder = blockedPorts.get(port);
  return holder ? { pid: holder.pid, command: holder.command, at: holder.at } : undefined;
}

/** Kill a permission-blocked holder only if its process identity still
 * matches the exact command and start time observed during the port scan. */
export function stopBlockedPortHolder(port: number): { pid: number; command: string } {
  const holder = blockedPorts.get(port);
  if (!holder) throw new Error("The process holding MaiPai's AI port has changed. Check Repairs and try again.");
  const current = factsForFreePort(holder.pid);
  if (!current || current.command !== holder.command || current.startedAtMs === null || Math.abs(current.startedAtMs - holder.startedAtMs) > 1_000) {
    blockedPorts.delete(port);
    throw new Error("The process holding MaiPai's AI port has changed. It was not stopped. Check Repairs and try again.");
  }
  const recheck = factsForFreePort(holder.pid);
  if (!recheck || recheck.command !== holder.command || recheck.startedAtMs === null || Math.abs(recheck.startedAtMs - holder.startedAtMs) > 1_000) {
    blockedPorts.delete(port);
    throw new Error("The process holding MaiPai's AI port has changed. It was not stopped. Check Repairs and try again.");
  }
  try {
    process.kill(holder.pid, "SIGKILL");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error;
  }
  blockedPorts.delete(port);
  return { pid: holder.pid, command: holder.command };
}

/** True only while the recorded foreign port holder still exists. A dead
 * holder's stale entry is removed so the next chat turn may start again. */
export function blockedPortHolderAlive(port: number): boolean {
  const holder = blockedPorts.get(port);
  if (!holder) return false;
  try {
    process.kill(holder.pid, 0);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EPERM") return true;
    if ((error as NodeJS.ErrnoException).code === "ESRCH") {
      blockedPorts.delete(port);
      return false;
    }
    return true;
  }
}

/** Test-only: lets a test simulate "this install already spawned
 * something on this port" without going through a real spawn +
 * health-check round trip - sidecars.test.ts's own freePort() tests
 * are the real caller. MAIPAI_DATA_DIR is a fresh scratch directory per
 * suite run (tests/preload.ts), so this never touches a real
 * household's own data/local-app/engine-pids.json. */
export function __recordOwnedPortForTests(port: number, pid: number, command = "test"): void {
  recordOwnedPort(port, pid, command);
}

/** Test-only: mark a port as held by a foreign process without needing
 * a real listener or process lookup. The turn availability tests use
 * this to exercise the same blocked-port state freePort() records. */
export function __blockPortForTests(port: number, pid: number): void {
  const facts = factsForFreePort(pid);
  blockedPorts.set(port, { pid, command: facts?.command ?? "test", at: new Date().toISOString(), startedAtMs: facts?.startedAtMs ?? Date.now() });
}

/** Test-only: set the same terminal auto-restart state real sidecar
 * retries write after their backoff budget is exhausted. */
export function __failEngineForTests(role: string): void {
  respawnState[role] = "gave_up";
}

/** Test-only: clears both the on-disk ownership record and the
 * in-memory blocked-ports map, so one test's port numbers (often
 * reused across files) never leak an owned/blocked reading into the
 * next. */
export function __resetPortOwnershipForTests(): void {
  writeOwnedPorts({});
  blockedPorts.clear();
  freePortProcessScanForTests = null;
  freePortProcessFactsForTests = null;
  freePortKillForTests = null;
}

type FreePortFactsReader = (pid: number) => ProcessFacts | null;
type FreePortKill = (pid: number, signal: NodeJS.Signals | 0) => unknown;
let freePortProcessScanForTests: (() => Promise<PsMatch[]>) | null = null;
let freePortProcessFactsForTests: FreePortFactsReader | null = null;
let freePortKillForTests: FreePortKill | null = null;

export function __setFreePortProcessScanForTests(scan: (() => Promise<PsMatch[]>) | null): void {
  freePortProcessScanForTests = scan;
}
export function __setFreePortProcessFactsForTests(facts: FreePortFactsReader | null): void {
  freePortProcessFactsForTests = facts;
}
export function __setFreePortKillForTests(kill: FreePortKill | null): void {
  freePortKillForTests = kill;
}

type KillIdentityResult = "gone" | "identity_changed" | "killed" | "still_alive" | "not_permitted";
const factsForFreePort = (pid: number): ProcessFacts | null => (freePortProcessFactsForTests ?? readProcessFacts)(pid);
const killForFreePort = (pid: number, signal: NodeJS.Signals | 0): unknown => (freePortKillForTests ?? process.kill)(pid, signal);

/** Signal only the same process observed during the port scan. */
export async function killWithIdentityCheck(
  pid: number,
  expected: { command: string; startedAtMs: number },
  opts: { termTimeoutMs?: number; killTimeoutMs?: number } = {},
): Promise<KillIdentityResult> {
  const current = factsForFreePort(pid);
  if (current === null) return "gone";
  if (
    current.command !== expected.command || current.startedAtMs === null ||
    Math.abs(current.startedAtMs - expected.startedAtMs) > 1_000
  ) return "identity_changed";

  const signal = (sig: NodeJS.Signals | 0): KillIdentityResult | null => {
    try {
      killForFreePort(pid, sig);
      return null;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === "ESRCH") return "gone";
      if (code === "EPERM") return "not_permitted";
      return "still_alive";
    }
  };
  const termError = signal("SIGTERM");
  if (termError) return termError;

  const waitForExit = async (ms: number): Promise<boolean> => {
    const deadline = Date.now() + ms;
    while (Date.now() < deadline) {
      try {
        killForFreePort(pid, 0);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ESRCH") return true;
      }
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    try {
      killForFreePort(pid, 0);
      return false;
    } catch (error) {
      return (error as NodeJS.ErrnoException).code === "ESRCH";
    }
  };
  if (await waitForExit(opts.termTimeoutMs ?? 2_000)) return "killed";

  const killError = signal("SIGKILL");
  if (killError) return killError;
  return (await waitForExit(opts.killTimeoutMs ?? 1_000)) ? "killed" : "still_alive";
}

/** A live process is holding `port` and this install's own record does
 * not name its pid as ours - freePort() refuses to kill it and throws
 * this instead of proceeding, so spawnAndWaitHealthy() fails the spawn
 * cleanly rather than racing a bind against a process still very much
 * alive. */
export class ForeignPortHolderError extends Error {
  constructor(
    public readonly port: number,
    public readonly pid: number,
    public readonly reason: "still_alive" | "not_permitted" = "still_alive",
  ) {
    super(`port ${port} is held by pid ${pid}, a process this install did not spawn - refusing to kill it`);
    this.name = "ForeignPortHolderError";
  }
}

export type SidecarBackupMode = "exclude" | "include";

export interface SidecarConfig {
  id: string;
  /** Optional plain-language name used in Repairs. */
  label?: string;
  command: string[];
  cwd?: string;
  /** Extra environment for the process, read at every start (after beforeStart). Merged over this process's environment. */
  env?: () => Record<string, string>;
  /** Fixed port the sidecar binds - freed (see freePort()) before every
   * spawn, and how its base URL is derived. Omit for a sidecar with no
   * HTTP surface of its own. */
  port?: number;
  /** Polled every HEALTH_POLL_MS once running. Omit for a sidecar with no
   * health endpoint - it's then considered healthy as long as its process
   * hasn't exited (no periodic poll loop starts). */
  healthUrl?: string;
  /** Custom health probe for non-HTTP sidecars. */
  healthCheck?: () => Promise<boolean>;
  /** Called with the failure text before the generic crash item is raised; return true when the owner raised its own
   * Repairs item (so there is exactly one). */
  onFailure?: (reason: string) => Promise<boolean> | boolean;
  /** Called once each time a process of this sidecar goes down or cannot start, with why (see SidecarDown). Must not throw. */
  onDown?: (down: SidecarDown) => void;
  /** Called whenever the sidecar is seen healthy (start or recovery). */
  onHealthy?: () => void;
  /** Runs at the top of every start (first start, crash restart, Repairs Restart). Throwing fails that start like a spawn failure. */
  beforeStart?: () => Promise<void> | void;
  /** Called with the child's pid once it is running. */
  onSpawn?: (pid: number) => void;
  /** ROBOT-HOST-SURVIVE-01: when Home exits as the installed service (MAIPAI_SUPERVISED=1, so the service manager starts Home
   * again), a healthy process of this sidecar is left running instead of killed. A dev or test Home stops it as before. */
  survivesHubRestart?: boolean;
  /** Runs at the top of every start, before beforeStart: return the pid of an already running process that is exactly what
   * this start would produce (the owner proves that), and Home supervises it instead of starting another. Null starts one. */
  adopt?: () => Promise<number | null> | number | null;
  /** Return false to refuse every start (timer restarts and the Repairs Restart button included). */
  canStart?: () => boolean;
  /** Ascending start order, descending stop order. Ties keep insertion
   * order (Array.sort is stable). Default 0. */
  startupOrder?: number;
  /** Whether a backup includes this sidecar's own data - lib/backup.ts
   * (step 8) is the real consumer; "exclude" (re-provisionable caches,
   * search indexes, model runtimes) is the default, matching the org's
   * own "third-party models and binaries are fetched on demand, never
   * tracked" posture applied to backups instead of git. */
  backupMode?: SidecarBackupMode;
  /** Glob patterns under the sidecar's own data dir excluded from backup
   * even when backupMode is "include" (its own re-downloadable model
   * cache, say, alongside state genuinely worth saving). */
  excludePatterns?: string[];
}

/** Why a sidecar's process went down: it exited by itself (code), was killed from outside (signal), stopped answering its
 * health check and was killed by Home, was stopped on purpose (why says by what), was stopped because Home is exiting, or
 * never came up. */
export type SidecarDown =
  | { cause: "exit_code"; code: number }
  | { cause: "signal"; signal: string }
  | { cause: "health_check" }
  | { cause: "stopped"; why: string }
  | { cause: "home_stopping" }
  | { cause: "start_failed" }
  // An adopted process is not Home's child, so Home sees only that its pid is gone, never an exit code.
  | { cause: "exited_while_adopted" };
function pidAlive(pid: number): boolean { try { process.kill(pid, 0); return true; } catch { return false; } }
/** Stands in for the child handle of a process Home adopted: the same four things the supervisor uses, read from the pid. */
function adoptedProcess(pid: number): Bun.Subprocess {
  let exited: Promise<number> | null = null;
  return {
    pid,
    get exitCode() { return pidAlive(pid) ? null : -1; },
    signalCode: null,
    kill(signal?: number | NodeJS.Signals) { try { process.kill(pid, signal ?? "SIGTERM"); } catch { /* already gone */ } },
    get exited() {
      exited ??= new Promise<number>((resolve) => { const timer = setInterval(() => { if (!pidAlive(pid)) { clearInterval(timer); resolve(-1); } }, 100); });
      return exited;
    },
  } as unknown as Bun.Subprocess;
}
function tellDown(entry: SidecarEntry, down: SidecarDown): void {
  try { entry.config.onDown?.(down); } catch { /* an owner's bookkeeping must never break supervision */ }
}

export type SidecarStatus =
  "stopped" | "starting" | "running" | "unhealthy" | "crashed";

interface SidecarEntry {
  config: SidecarConfig;
  status: SidecarStatus;
  proc: Bun.Subprocess | null;
  logRing: string[];
  consecutiveFailures: number;
  restartAttempts: number;
  /** Set by Home's exit handler when it left this process running on purpose (the handler can run twice). */
  survived?: boolean;
  /** True while the process was adopted, not started, by this Home (see SidecarConfig.adopt). */
  adopted?: boolean;
  /** When the current process was started; the backoff resets only after it has stayed healthy for the stable time. */
  startedAt?: number;
  healthTimer: ReturnType<typeof setInterval> | null;
  /** The pending crash-backoff restart, cancelled by stopSidecar() and unregisterSidecar(). */
  restartTimer?: ReturnType<typeof setTimeout> | null;
  /** True only during an intentional stopSidecar() - so its own health
   * loop tick (already scheduled, may fire mid-teardown) and the process
   * exit it causes are never mistaken for a crash. */
  stopping: boolean;
}

const MAX_LOG_LINES = 200;
const MAX_CONSECUTIVE_FAILURES = 3;
const DEFAULT_BACKOFF_MS = [1_000, 2_000, 4_000, 8_000, 16_000, 30_000];
// A sidecar with no healthUrl has no real signal that it's actually
// serving anything - only that its process hasn't exited yet. Requiring
// it to survive this long before being trusted is what makes
// spawnAndWaitHealthy's exitCode check meaningful for it at all (see
// SpawnAndWaitOptions.minUptimeMs's own comment for the bug this fixes).
const NO_HEALTH_URL_GRACE_MS = 500;

// Overridable for tests only (a real 10s poll would make the restart-
// backoff tests slow without making them any more real - the process
// spawning and health-checking they exercise is real either way).
let healthPollMs = 10_000;
// A start that passes its health check proves little: a program can open its port and exit seconds later. The restart backoff
// goes back to its first step only after the process has stayed healthy this long, so a program that dies after every start is
// restarted at 1, 2, 4 ... 30 seconds, not every 12 seconds forever (2026-12-24: 86 starts of a robot program in 30 minutes).
const DEFAULT_STABLE_UPTIME_MS = 60_000;
let stableUptimeMs = DEFAULT_STABLE_UPTIME_MS;
let backoffMs = DEFAULT_BACKOFF_MS;
let diedNoticeDelayMs = 60_000;

const registry = new Map<string, SidecarEntry>();

function baseUrlFor(config: SidecarConfig): string | null {
  return config.port ? `http://127.0.0.1:${config.port}` : null;
}

function log(entry: SidecarEntry, line: string): void {
  entry.logRing.push(`[${new Date().toISOString()}] ${line}`);
  if (entry.logRing.length > MAX_LOG_LINES) entry.logRing.shift();
}

/** Registers (or re-registers, e.g. across a test's beforeEach) a
 * sidecar's declaration. Does not start it - startAllSidecars() (called
 * once at boot) or a direct startSidecar() call does that. */
export function registerSidecar(config: SidecarConfig): void {
  registry.set(config.id, {
    config,
    status: "stopped",
    proc: null,
    logRing: [],
    consecutiveFailures: 0,
    restartAttempts: 0,
    healthTimer: null,
    stopping: false,
  });
  // One handler per sidecar, keyed the way the schema's own `fix.action`
  // comment describes: "an opaque id the owning source recognises."
  // startSidecar() never throws on its own (a failed start is a status
  // change plus its own raiseIssue() call, not a rejection) - it has to
  // stay that way for the health-poll loop's internal restarts, which
  // have no caller to propagate a rejection to. fixIssue()'s own contract
  // is the opposite: it resolves the issue on success and leaves it open
  // when the handler throws, so this handler checks the real outcome and
  // throws itself when the restart didn't actually come back up, rather
  // than letting a still-broken sidecar get marked fixed just because
  // startSidecar() itself didn't reject.
  registerFixHandler(`restart_sidecar:${config.id}`, async () => {
    // A person asked for this start, so it begins a fresh backoff.
    const asked = registry.get(config.id);
    if (asked) asked.restartAttempts = 0;
    await startSidecar(config.id);
    if (getSidecar(config.id)?.status !== "running") {
      throw new Error(`${config.id} did not come back up`);
    }
  });
}

export function getSidecar(
  id: string,
): { status: SidecarStatus; baseUrl: string | null } | undefined {
  const entry = registry.get(id);
  if (!entry) return undefined;
  return { status: entry.status, baseUrl: baseUrlFor(entry.config) };
}

/** The registered launch command, available for identifying the release a running sidecar uses. */
export function getSidecarCommand(id: string): string[] | undefined {
  const entry = registry.get(id);
  return entry ? [...entry.config.command] : undefined;
}

/** Remove a declaration and its restart handler after its owner forgets it. */
export function unregisterSidecar(id: string): void {
  const entry = registry.get(id);
  if (entry?.healthTimer) clearInterval(entry.healthTimer);
  if (entry?.restartTimer) clearTimeout(entry.restartTimer);
  if (entry) { entry.stopping = true; entry.restartTimer = null; }
  registry.delete(id);
}

export type SidecarStartPhase = "installing" | "preparing" | "starting";

/** Longest a step normally takes before the household is told it is
 * taking longer than usual. A first install downloads a program, so it
 * gets the longest allowance; spawning and library setup are seconds. */
export const SIDECAR_START_STUCK_MS: Record<SidecarStartPhase, number> = {
  installing: 10 * 60_000,
  preparing: 2 * 60_000,
  starting: 2 * 60_000,
};

const PHASE_LABELS: Record<SidecarStartPhase, string> = {
  installing: "Downloading the offline library program for the first time. This can take a few minutes.",
  preparing: "Getting the offline library ready.",
  starting: "Starting the offline library.",
};

export interface SidecarStartDiagnostic {
  phase: SidecarStartPhase;
  elapsed_seconds: number;
  stuck: boolean;
  message: string;
}

interface StartProgress { phase: SidecarStartPhase; phaseStartedAtMs: number }

// Keyed by sidecar id, not by registry entry: a first install runs before
// the sidecar is registered, and the Status page should still say so.
const startProgress = hotReloadState<Map<string, StartProgress>>("sidecarStartProgress", () => new Map());
const STALL_CHECK_MS = 30_000;
let stallTimer: ReturnType<typeof setInterval> | null = null;

function diagnosticFor(p: StartProgress, nowMs: number): SidecarStartDiagnostic {
  const elapsedMs = Math.max(0, nowMs - p.phaseStartedAtMs);
  const stuck = elapsedMs > SIDECAR_START_STUCK_MS[p.phase];
  const minutes = Math.max(1, Math.round(elapsedMs / 60_000));
  const message = stuck
    ? `The offline library has been starting for ${minutes} ${minutes === 1 ? "minute" : "minutes"}, longer than usual. Restarting it from Repairs may help.`
    : PHASE_LABELS[p.phase];
  return { phase: p.phase, elapsed_seconds: Math.floor(elapsedMs / 1000), stuck, message };
}

/** Records which step a sidecar's start is on. Calling it again moves to
 * the next step and restarts that step's clock. */
export function markSidecarStartPhase(id: string, phase: SidecarStartPhase, nowMs: number = Date.now()): void {
  startProgress.set(id, { phase, phaseStartedAtMs: nowMs });
  if (!stallTimer) {
    stallTimer = setInterval(() => void checkStalledSidecarStarts(), STALL_CHECK_MS);
    stallTimer.unref?.();
  }
}

/** Ends the start diagnostic (running, failed or stopped) and resolves a
 * "taking longer than usual" Repairs row if one was raised. */
export function clearSidecarStart(id: string): void {
  startProgress.delete(id);
  resolveIssue(`sidecar:${id}`, "slow_start");
  if (startProgress.size === 0 && stallTimer) {
    clearInterval(stallTimer);
    stallTimer = null;
  }
}

/** Raises one Repairs warning for each start past its threshold. Also run
 * on a timer while any start is in progress. */
export async function checkStalledSidecarStarts(nowMs: number = Date.now()): Promise<void> {
  for (const [id, progress] of startProgress) {
    const diag = diagnosticFor(progress, nowMs);
    if (!diag.stuck) continue;
    await raiseIssue({
      source: `sidecar:${id}`,
      key: "slow_start",
      severity: "warning",
      title: "The offline library is taking a long time to start",
      detail: diag.message,
      fix: registry.has(id) ? { label: registry.get(id)!.config.label ? "Restart" : `Restart ${id}`, action: `restart_sidecar:${id}` } : null,
    });
    // The start may have ended while the row was being raised.
    if (!startProgress.has(id)) resolveIssue(`sidecar:${id}`, "slow_start");
  }
}

/** For GET /api/health: every registered sidecar, start order first, plus
 * a "starting" row for one still installing before it is registered. */
export function listSidecars(nowMs: number = Date.now()): Array<{
  id: string;
  status: SidecarStatus;
  baseUrl: string | null;
  start?: SidecarStartDiagnostic;
}> {
  const rows = [...registry.values()]
    .sort((a, b) => (a.config.startupOrder ?? 0) - (b.config.startupOrder ?? 0))
    .map((e) => {
      const progress = startProgress.get(e.config.id);
      return {
        id: e.config.id,
        status: e.status,
        baseUrl: baseUrlFor(e.config),
        ...(progress ? { start: diagnosticFor(progress, nowMs) } : {}),
      };
    });
  for (const [id, progress] of startProgress) {
    if (registry.has(id)) continue;
    rows.push({ id, status: "starting", baseUrl: null, start: diagnosticFor(progress, nowMs) });
  }
  return rows;
}


/** Kills whatever's listening on `port`, best-effort. Moved here from
 * llmSupervisor.ts (2026-09-04's original home, see that file's `git log`
 * for the full incident writeup this guards against: a `bun --hot`
 * reload wipes a supervisor module's own tracking without touching the
 * real child process it spawned, leaving it bound to a fixed port that
 * the next spawn attempt then either fails to bind or, worse, silently
 * polls as if it were the fresh one). Every sidecar-shaped spawn in this
 * codebase - the declarative registry below AND llmSupervisor.ts/
 * implementation instead of each hand-rolling its own.
 *
 * `ps`, not `lsof`: proved unreliably slow on the machine this was first
 * written on, enough to make a passing test flake into a timeout.
 *
 * SEC-9 (code review, 2026-09-06): the original version ran plain
 * `ps aux` - BSD ps's own "a" flag means "every user's processes," not
 * just this one's - so a dev's Vite server started with `--port 8788`,
 * or a second hub in a sibling worktree pointed at the same data
 * directory, matched and got SIGKILLed right along with a real orphaned
 * engine. `-u <uid>` scopes the scan to processes this hub's own OS user
 * actually owns; `process.getuid` doesn't exist on Windows, where `ps`
 * itself doesn't either, so this returns no matches there rather than
 * guessing a uid (0 would mean root, which is not a safe fallback to
 * silently substitute). */
interface PsMatch {
  pid: number;
  command: string;
}

async function findPidsMatching(pattern: RegExp): Promise<PsMatch[]> {
  if (typeof process.getuid !== "function") return [];
  try {
    const { stdout } = await execFileAsync(
      "ps",
      ["-u", String(process.getuid()), "-o", "pid=,command="],
      { timeout: 5_000 },
    );
    return stdout
      .split("\n")
      .filter((line) => pattern.test(line))
      .map((line) => {
        const trimmed = line.trim();
        const pid = Number(trimmed.split(/\s+/)[0]);
        const command = trimmed.slice(String(pid).length).trim();
        return { pid, command };
      })
      .filter((m) => Number.isFinite(m.pid) && m.pid > 0);
  } catch {
    return [];
  }
}

function ageLabel(startedAtMs: number): string {
  const seconds = Math.max(0, Math.floor((Date.now() - startedAtMs) / 1000));
  return seconds < 60 ? `${seconds}s` : seconds < 3600 ? `${Math.floor(seconds / 60)}m` : `${Math.floor(seconds / 3600)}h`;
}

/** Home owns its engine ports. Reap holders after checking their process
 * identity, while protecting this hub and its parent from the scan. */
export async function freePort(port: number): Promise<void> {
  // Anchored to a word boundary after the number: a plain substring test
  // ("--port 8788".includes(...)) would also match "--port 87889" and
  // kill an unrelated process whose port has this one as a numeric
  // prefix (a real bug a code review caught in the original version).
  const portPattern = new RegExp(`--port[= ]${port}\\b`);
  const matches = await (freePortProcessScanForTests?.() ?? findPidsMatching(portPattern));
  if (matches.length === 0) {
    blockedPorts.delete(port);
    return;
  }

  const owned = ownedPid(port);
  let attemptedReap = false;
  for (const match of matches) {
    if (match.pid === process.pid || match.pid === process.ppid) continue;
    const snapshot = factsForFreePort(match.pid);
    if (!snapshot || snapshot.startedAtMs === null) continue;
    const expected = { command: match.command, startedAtMs: snapshot.startedAtMs };
    const result = await killWithIdentityCheck(match.pid, expected);
    attemptedReap = true;
    if (result === "still_alive" || result === "not_permitted") {
      blockedPorts.set(port, { pid: match.pid, command: match.command, at: new Date().toISOString(), startedAtMs: expected.startedAtMs });
      console.error(`[sidecars] freePort(${port}): could not reap pid ${match.pid} (${ageLabel(expected.startedAtMs)} old, ${match.command}): ${result}`);
      console.error(`[sidecars] port ${port} is held by pid ${match.pid}, not ours: set MAIPAI_LLAMA_SERVER_PORT, MAIPAI_BACKGROUND_PORT and MAIPAI_EMBED_PORT (command: ${match.command})`);
      throw new ForeignPortHolderError(port, match.pid, result);
    }
    if (result === "killed") console.error(`[sidecars] freePort(${port}): reaped pid ${match.pid} (${ageLabel(expected.startedAtMs)} old${owned === match.pid ? ", an orphan this install spawned previously" : ""}, ${match.command})`);
    else if (result === "gone") console.error(`[sidecars] freePort(${port}): holder pid ${match.pid} was already gone (${match.command})`);
    else if (result === "identity_changed") console.error(`[sidecars] freePort(${port}): holder pid ${match.pid} changed identity; did not signal it (${match.command})`);
  }
  blockedPorts.delete(port);

  if (!attemptedReap) return;

  // Give the OS a moment to actually release the socket before the
  // caller tries to bind it again - SIGKILL is immediate but the kernel's
  // own port teardown isn't guaranteed synchronous. A real connect
  // attempt (not another ps scan) is both faster and the thing that
  // actually matters: can something bind this port yet.
  const deadline = Date.now() + 3_000;
  while (Date.now() < deadline) {
    const stillUp = await fetch(`http://127.0.0.1:${port}`, {
      signal: AbortSignal.timeout(300),
    }).then(
      () => true,
      () => false,
    );
    if (!stillUp) return;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

/** Kills every process whose command line contains `matchSubstring` (a
 * stable, absolute path is the intended match - an installed engine's own
 * directory, say - not a generic binary name that could collide with an
 * unrelated tool). freePort() only ever catches an orphan holding the
 * EXACT port a fresh spawn is about to claim; an orphan sitting on some
 * other port (a leftover from a since-changed MAIPAI_LLAMA_SERVER_PORT,
 * or any other stale process this codebase spawned before a crash or a
 * dev-mode reload wiped the tracking) is invisible to that check
 * entirely, and legacy's own incident - "orphaned runners once forced
 * every load to CPU: a 90s 'hi'" - was exactly a leftover resident
 * process nothing was watching, not a port collision. Meant to run once
 * at boot (session-f-platform-and-trust.md step 3's own "max-resident
 * models policy with an orphan sweep"), before anything real spawns.
 * Best-effort like freePort() (no-op if `ps` is missing); returns how
 * many processes it killed.
 *
 * `excludePids` (Fix A2, docs/dev.md's 2026-09-07 incident note): pids a
 * caller's own registry already knows are genuinely alive and owned -
 * llmSupervisor.ts's `sweepOrphanEngineProcesses()` is the real caller,
 * passing its own chat backend's pid plus embed's and tts's. Without
 * this, a `bun --hot` reload (which re-runs this same boot-time sweep on
 * every module reload, not just a real process start) would kill every
 * matching process regardless of whether something still holds it,
 * because a substring match on `enginesDir` can't tell a genuine orphan
 * apart from a backend this exact process is still using. */
export async function sweepOrphanProcesses(
  matchSubstring: string,
  opts: { excludePids?: readonly number[] } = {},
): Promise<number> {
  const exclude = new Set(opts.excludePids ?? []);
  const pattern = new RegExp(
    matchSubstring.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"),
  );
  const pids = (await findPidsMatching(pattern))
    .map((m) => m.pid)
    .filter((pid) => pid !== process.pid && !exclude.has(pid));
  for (const pid of pids) {
    try {
      process.kill(pid, "SIGKILL");
    } catch {
      // already gone
    }
  }
  return pids.length;
}

export interface SpawnAndWaitOptions {
  command: string[];
  /** Called with the child's pid right after it is spawned, before it is healthy. */
  onSpawn?: (pid: number) => void;
  cwd?: string;
  /** Freed via freePort() before spawning, when given. */
  port?: number;
  /** Bun.spawn's own env option REPLACES process.env rather than merging
   * with it - a caller that needs to add to the environment (the speech supervisor's
   * HF_TOKEN, say) must spread process.env into this itself. Omitted, the
   * spawned process inherits process.env unchanged (Bun.spawn's default),
   * exactly the prior behavior for callers that never needed this. */
  env?: Record<string, string | undefined>;
  healthCheck: () => Promise<boolean>;
  timeoutMs?: number;
  /** Minimum time the process must stay alive (exitCode still null)
   * before a passing `healthCheck` is trusted. Real health checks
   * `healthUrl`) don't need this - a check that only starts passing once
   * the server is genuinely serving requests already proves aliveness.
   * It matters for a caller with no real health signal at all
   * (`healthCheck: async () => true`, a sidecar declared with no
   * `healthUrl`): without a minimum, `exitCode !== null` and
   * `healthCheck()` both get checked on the very first loop tick,
   * microseconds after `Bun.spawn` returns - long before the OS has even
   * scheduled the new process, so a command that's about to fail
   * immediately still reads as instantly healthy. Default 0 (no wait). */
  minUptimeMs?: number;
  /** Used only in error messages. */
  label: string;
  /** LAT-00: when given, stdout/stderr are piped (not inherited) and every
   * line is mirrored to the real terminal (unchanged debug visibility
   * under `bun run dev`) AND appended to a rotating `<logName>.log`
   * beside hub.log - SERVICES.md's own "one rotating file per engine"
   * requirement, using hub.log's own rotation (`@maipai/core/src/log`'s
   * createLogger, size-and-days rotated), not a second implementation of
   * it. Omitted, behavior is unchanged (`stdout`/`stderr: "inherit"`) -
   * every sidecar caller except the chat engine's own spawn. */
  logName?: string;
}

// LAT-00: a piped stream (never "inherit") loses the child's own line
// buffering, so a chunk can split mid-line - buffered here and flushed
// one real line at a time, the same shape a terminal would have shown.
// Code review: stdout and stderr each run their own independently-
// scheduled loop of this, both calling the SAME logger - safe, not by
// luck: createLogger's own appendLine() writes with appendFileSync (a
// synchronous syscall), so one call always finishes its rotate-then-
// write before the event loop can start the other, the same guarantee
// that already makes every other caller of a shared logger safe. What
// isn't guaranteed is which of two lines emitted at nearly the same
// instant on DIFFERENT streams lands first in the file - each stream's
// own line order is preserved, cross-stream order is not, a cosmetic
// limit nothing here reads programmatically.
async function pipeAndLog(stream: ReadableStream<Uint8Array>, terminal: NodeJS.WriteStream, logger: Logger): Promise<void> {
  const decoder = new TextDecoder();
  let buffered = "";
  try {
    for await (const chunk of stream) {
      terminal.write(chunk);
      buffered += decoder.decode(chunk, { stream: true });
      const lines = buffered.split("\n");
      buffered = lines.pop() ?? "";
      for (const line of lines) logger.appendLine(line);
    }
  } catch {
    // best-effort, matching createLogger's own appendLine contract - a
    // read failure on a dying process's stream must never throw into the
    // caller's own health-poll loop
  }
  if (buffered) logger.appendLine(buffered);
}

/** The shared low-level primitive every process-shaped supervisor in this
 * codebase now spawns through: free the port if one is claimed, spawn,
 * poll `healthCheck` until it passes (failing fast if the process exits
 * first, not just on timeout), return the live process. Callers that need
 * build that themselves - this only proves the process is up. */
export async function spawnAndWaitHealthy(
  opts: SpawnAndWaitOptions,
): Promise<Bun.Subprocess> {
  // ENGINE-PORT-01: a ForeignPortHolderError propagates straight out of
  // this call (never caught here) - a live process this install did not
  // spawn already answers on `opts.port`, so the spawn below never
  // the speech supervisor) already turns a thrown spawn failure into its own
  // "unavailable"/health-list reporting; this is one more real reason
  // for that same path, not a new one to build.
  if (opts.port) await freePort(opts.port);
  const proc = Bun.spawn(opts.command, {
    cwd: opts.cwd,
    stdout: opts.logName ? "pipe" : "inherit",
    stderr: opts.logName ? "pipe" : "inherit",
    ...(opts.env ? { env: opts.env } : {}),
  });
  if (proc.pid) opts.onSpawn?.(proc.pid);
  if (opts.logName) {
    const logger = followingLogger(opts.logName);
    void pipeAndLog(proc.stdout as ReadableStream<Uint8Array>, process.stdout, logger);
    void pipeAndLog(proc.stderr as ReadableStream<Uint8Array>, process.stderr, logger);
  }
  const timeoutMs = opts.timeoutMs ?? 60_000;
  const minUptimeMs = opts.minUptimeMs ?? 0;
  const spawnedAt = Date.now();
  const deadline = spawnedAt + timeoutMs;
  while (Date.now() < deadline) {
    if (proc.exitCode !== null) {
      throw new Error(
        `${opts.label} exited early (code ${proc.exitCode}) before becoming healthy`,
      );
    }
    if (Date.now() - spawnedAt >= minUptimeMs && (await opts.healthCheck())) {
      // ENGINE-PORT-01: this install's own record of "the pid I put on
      // this port," so the NEXT freePort() call against it - later this
      // run, or a fresh process after a restart - recognizes this pid
      // as a real orphan if it's still there, rather than a foreign
      // one. Only recorded once healthy, never at spawn time: a process
      // that never came up is nothing to remember owning.
      if (opts.port && proc.pid) recordOwnedPort(opts.port, proc.pid, opts.command.join(" "));
      return proc;
    }
    await new Promise((resolve) => setTimeout(resolve, 300));
  }
  proc.kill();
  throw new Error(`${opts.label} did not become healthy within ${timeoutMs}ms`);
}

/** "signal SIGKILL" or "exit code 1": the one phrasing for how a process
 * ended, in the log line and the Repairs issue alike. */
function describeExit(proc: Bun.Subprocess): string {
  return proc.signalCode
    ? `signal ${proc.signalCode}`
    : `exit code ${proc.exitCode ?? "unknown"}`;
}

// The auto-heal for the lazily spawned engines (chat, embed, TTS), which
// live outside the declarative registry above because which process they
// are is decided per spawn (llmSupervisor.ts's four tiers), not declared
// once at boot. Found live 2026-09-07 (docs/dev.md, "What was actually
// killing the chat engine"): nothing observed a spawned engine's exit at
// all, so a SIGKILLed engine left every caller repeating "could not
// reach" against a cached client until someone restarted the whole hub,
// and the Health page kept saying fine. Jesse's standing ask that same
// morning: "even if you prevent this from happening in the future, I
// still need an autoheal for when llm, voice, etc are down." One
// implementation, three callers: watch the exit, poll health the same
// way registered sidecars are polled, and on either signal drop the
// supervisor's cached backend, raise a Repairs issue, and start it
// again with the same backoff the registry uses - bounded by a crash-loop
// cap, because respawning a process something keeps killing (or that
// keeps running out of memory) forever would be its own outage.
export interface EngineWatchOptions {
  proc: Bun.Subprocess;
  /** Names the Repairs issue source (`<role>-engine`) and the one-click
   * fix action (`restart_engine:<role>`) once the crash-loop cap trips. */
  role: string;
  /** How the log and the Repairs detail name it: "the chat engine". */
  label: string;
  healthCheck: () => Promise<boolean>;
  /** Drops the supervisor's cached backend so its next client call spawns
   * fresh - each supervisor's own restart function. */
  drop: () => void;
  /** The supervisor's own lazy start; resolves once a fresh process is
   * healthy again (each supervisor's get*Client()). */
  respawn: () => Promise<unknown>;
  /** Dad-language Repairs title, e.g. "MaiPai's AI stopped unexpectedly". */
  title: string;
  remindAfterMs?: number;
}

export interface EngineWatch {
  pid: number;
  /** A deliberate stop (an admin action, a model swap, a test reset):
   * kills the process and never reports it as a death. Recorded at kill
   * time, on purpose - a code review (2026-09-07) found that inferring
   * intent afterwards from "does the supervisor still hold this pid"
   * misread a death during an in-flight request as deliberate, because
   * the request's own failure handler dropped the backend before the
   * exit was observed. */
  stop(timeoutMs?: number): Promise<void>;
  /** A caller saw the engine unreachable (llm.ts's "could not reach"):
   * treat it as down right now, without waiting for the exit or the next
   * health poll. Idempotent with both. */
  markDown(reason: string): void;
}

const MAX_AUTO_RESPAWNS = 5;
const RESPAWN_WINDOW_MS = 10 * 60_000;

// Respawn timestamps per role, kept across a `bun --hot` reload for the
// same reason the supervisors' own state is (hotReloadState.ts): a reload
// mid-crash-loop must not reset the count and hand a dying engine five
// more attempts.
const respawnHistory = hotReloadState<Record<string, number[]>>(
  "engineRespawnHistory",
  () => ({}),
);
// Per role, what the auto-heal is doing right now, for GET /api/health:
// "pending" while a respawn is scheduled or in flight (the supervisor's
// own state is empty then, which would otherwise read as "not started
// yet"), "gave_up" once the crash-loop cap tripped. Same reload-proofing
// as the history above.
const respawnState = hotReloadState<
  Record<string, "pending" | "gave_up" | undefined>
>("engineRespawnState", () => ({}));
const engineWatchTimers = new Set<ReturnType<typeof setInterval>>();
// The one armed respawn per role, so a deliberate stop landing inside the
// backoff window cancels it (a code review, 2026-09-07: an untracked
// timer fired getChatClient() against an engine the admin had just
// stopped, counted the resulting "it is stopped" rejection as a crash,
// and walked the role into "gave up" for an action that was never a
// failure). On globalThis (hotReloadState), not module-local: a second
// review caught that a `bun --hot` reload gave a fresh module instance
// its own empty Map, so its cancelEngineRespawn() could never find (or
// clear) a timer the PREVIOUS instance armed - the exact "reload wipes
// tracking a live child still needs" bug Fix A exists to prevent
// everywhere else in this file.
const pendingRespawnTimers = hotReloadState<
  Map<string, ReturnType<typeof setTimeout>>
>("engineRespawnTimers", () => new Map());
const pendingDiedNoticeTimers = hotReloadState<
  Map<string, ReturnType<typeof setTimeout>>
>("engineDiedNoticeTimers", () => new Map());
// Bumped by cancelEngineRespawn() and by every watchEngine() call: the
// respawn a backoff timer eventually settles is only allowed to write
// respawnState or raise/resolve an issue if the role's generation hasn't
// moved since it was scheduled. A second code review (2026-09-07) found
// this was the one case cancelEngineRespawn() could not actually cancel:
// a timer that had ALREADY fired and was awaiting its respawn() call (a
// real spawn takes 20-60s) when a deliberate stop landed - there was no
// pending setTimeout left to clear, so the stop did nothing, and the
// in-flight respawn's own "it is stopped" rejection was counted as a
// crash. Also on globalThis, for the same reload reason as the map above.
const respawnGeneration = hotReloadState<Record<string, number>>(
  "engineRespawnGeneration",
  () => ({}),
);

export function engineRespawnState(role: string): "pending" | "gave_up" | null {
  return respawnState[role] ?? null;
}

/** A deliberate stop or restart of a role: nothing the auto-heal armed
 * may fire against it afterwards, whether or not a timer is still
 * pending. Called by each supervisor's own stop/restart, and by a fresh
 * healthy watch (watchEngine() calls it before resolving any prior
 * issue, so an old backoff's eventual result is disowned even when it
 * already fired and is mid-respawn). */
export function cancelEngineRespawn(role: string): void {
  const timer = pendingRespawnTimers.get(role);
  if (timer) clearTimeout(timer);
  pendingRespawnTimers.delete(role);
  const noticeTimer = pendingDiedNoticeTimers.get(role);
  if (noticeTimer) clearTimeout(noticeTimer);
  pendingDiedNoticeTimers.delete(role);
  respawnState[role] = undefined;
  respawnGeneration[role] = (respawnGeneration[role] ?? 0) + 1;
}

export function watchEngine(opts: EngineWatchOptions): EngineWatch {
  const { proc, role, label } = opts;
  const source = `${role}-engine`;
  let deliberate = false;
  let handled = false;
  let failures = 0;
  let polling = false;
  // A watched process is healthy by construction (spawnAndWaitHealthy()
  // just proved it), whoever started it: the auto-heal's own respawn, an
  // admin's restart, a model swap. So this is where a prior death closes
  // out - not only on the auto-heal's own success path, which a code
  // review (2026-09-07) found left "gave up" (and the Health page's
  // "keeps stopping") stuck after a manual restart had already fixed it.
  //
  // registerFixHandler here, not once at each supervisor's module load
  // (a second code review, 2026-09-07): fixHandlers is a plain in-memory
  // Map (issues.ts), and __resetFixHandlersForTests() - called in every
  // test file's own beforeEach - clears it for the rest of the shared
  // bun test process; a registration that only ever ran once, at import
  // time, was gone for good after the first test file that reset it,
  // poisoning every later test that raised this role's "died" issue.
  // Registering here means it comes back with every real spawn, the
  // same way registerSidecar()'s own registerFixHandler call does for
  // its declared sidecars. The gap this leaves - a crash-looping engine
  // that has never once become healthy since the last process restart
  // has no fix button yet - is real but narrow (docs/dev.md's "What was
  // actually killing the chat engine" section records it rather than
  // building a persisted-handler rehydration mechanism for it).
  registerFixHandler(`restart_engine:${role}`, async () => {
    cancelEngineRespawn(role);
    respawnHistory[role] = [];
    respawnState[role] = "pending";
    try {
      await opts.respawn();
    } catch (err) {
      respawnState[role] = "gave_up";
      throw err;
    }
  });
  cancelEngineRespawn(role);
  if (listIssues({ includeResolved: true }).some((issue) => issue.source === source && issue.key === "died" && !issue.resolved_at)) {
    resolveIssue(source, "died");
  }
  const timer = setInterval(() => void poll(), healthPollMs);
  engineWatchTimers.add(timer);

  function dispose(): void {
    clearInterval(timer);
    engineWatchTimers.delete(timer);
  }

  async function poll(): Promise<void> {
    if (handled || deliberate || polling) return;
    // An exited process is the exit handler's to report, with how it ended.
    if (proc.exitCode !== null || proc.signalCode !== null) return;
    polling = true;
    try {
      if (await opts.healthCheck()) {
        failures = 0;
        return;
      }
    } finally {
      polling = false;
    }
    failures++;
    if (failures >= MAX_CONSECUTIVE_FAILURES) {
      down(`stopped answering health checks (${failures} in a row)`);
      proc.kill();
    }
  }

  function down(reason: string): void {
    if (handled || deliberate) return;
    handled = true;
    dispose();
    console.error(`[sidecars] ${label} (pid ${proc.pid}) ${reason}`);
    opts.drop();
    scheduleRespawn(reason);
  }

  function scheduleRespawn(reason: string): void {
    const now = Date.now();
    const recent = (respawnHistory[role] ?? []).filter(
      (t) => now - t < RESPAWN_WINDOW_MS,
    );
    respawnHistory[role] = recent;
    const sentence = `${label[0]!.toUpperCase()}${label.slice(1)} ${reason}.`;
    if (recent.length >= MAX_AUTO_RESPAWNS) {
      const noticeTimer = pendingDiedNoticeTimers.get(role);
      if (noticeTimer) clearTimeout(noticeTimer);
      pendingDiedNoticeTimers.delete(role);
      respawnState[role] = "gave_up";
      void raiseIssue({
        source,
        key: "died",
        severity: "error",
        title: opts.title,
        detail:
          `${sentence} MaiPai started it again ${recent.length} times in the last ${RESPAWN_WINDOW_MS / 60_000} minutes and it keeps stopping, ` +
          `so it is not trying again on its own. Something on this machine is ending it, or it is running out of memory.`,
        ...(opts.remindAfterMs === undefined ? {} : { remindAfterMs: opts.remindAfterMs }),
        fix: { label: "Start it again", action: `restart_engine:${role}` },
      });
      return;
    }
    const delay = backoffMs[Math.min(recent.length, backoffMs.length - 1)]!;
    recent.push(now);
    const oldRespawnTimer = pendingRespawnTimers.get(role);
    if (oldRespawnTimer) clearTimeout(oldRespawnTimer);
    pendingRespawnTimers.delete(role);
    respawnGeneration[role] = (respawnGeneration[role] ?? 0) + 1;
    respawnState[role] = "pending";
    const myGeneration = respawnGeneration[role] ?? 0;
    if (!pendingDiedNoticeTimers.has(role)) {
      const noticeTimer = setTimeout(() => {
        if (pendingDiedNoticeTimers.get(role) !== noticeTimer) return;
        pendingDiedNoticeTimers.delete(role);
        void raiseIssue({
          source,
          key: "died",
          severity: "error",
          title: opts.title,
          detail: `${sentence} MaiPai is starting it again now.`,
          ...(opts.remindAfterMs === undefined ? {} : { remindAfterMs: opts.remindAfterMs }),
        });
      }, diedNoticeDelayMs);
      pendingDiedNoticeTimers.set(role, noticeTimer);
    }
    const timer = setTimeout(() => {
      pendingRespawnTimers.delete(role);
      // A rejection here never produced a process (the engine is
      // deliberately stopped, a crash-boot hold, a model not downloaded,
      // a spawn that failed) - so it is not another crash to count or
      // retry on a timer. The issue stays open saying why, with the
      // "Start it again" button as the retry; a spawn failure also
      // raises its own issue (llmSupervisor.ts's chat-engine/spawn).
      opts.respawn().then(
        () => {
          // A spawned replacement already cleared this in watchEngine();
          // a respawn that resolved to something unwatched (the tier
          // changed underneath to a URL or the stub) still counts as back.
          if (respawnState[role] === "pending") respawnState[role] = undefined;
          const noticeTimer = pendingDiedNoticeTimers.get(role);
          if (noticeTimer) clearTimeout(noticeTimer);
          pendingDiedNoticeTimers.delete(role);
          resolveIssue(source, "died");
        },
        (err: unknown) => {
          // Stale: a deliberate stop/restart (or a fresh watch) landed
          // while this respawn was in flight and already bumped the
          // generation - a second code review (2026-09-07) found this
          // rejection (the caller's OWN "it is stopped") was otherwise
          // still counted as a crash even though nothing this timer
          // scheduled is still authoritative.
          if ((respawnGeneration[role] ?? 0) !== myGeneration) return;
          const message = err instanceof Error ? err.message : String(err);
          console.error(`[sidecars] ${label} did not come back: ${message}`);
          respawnState[role] = "gave_up";
          void raiseIssue({
            source,
            key: "died",
            severity: "error",
            title: opts.title,
            detail: `${sentence} MaiPai tried to start it again and could not: ${message}`,
            fix: { label: "Start it again", action: `restart_engine:${role}` },
          });
        },
      );
    }, delay);
    pendingRespawnTimers.set(role, timer);
  }

  const onExit = (): void => {
    if (deliberate) {
      dispose();
      return;
    }
    down(`exited unexpectedly (${describeExit(proc)})`);
  };
  proc.exited.then(onExit, onExit);

  return {
    pid: proc.pid,
    // #73: SIGTERM, then SIGKILL once the timeout passes, and the
    // promise resolves only when the process has actually exited (a
    // bounded wait after the SIGKILL too, so a caller reading the exit
    // reads a real one; a review found the first cut returning right
    // after sending SIGKILL, with `signalCode` still null).
    async stop(timeoutMs = 5_000): Promise<void> {
      deliberate = true;
      dispose();
      cancelEngineRespawn(role);
      proc.kill();
      const exited = proc.exited.then(() => true, () => true);
      const within = (ms: number) => Promise.race([exited, new Promise<boolean>((resolve) => setTimeout(() => resolve(false), ms))]);
      if (await within(timeoutMs)) return;
      proc.kill("SIGKILL");
      await within(1_000);
    },
    markDown(reason) {
      // One real probe first (a code review, 2026-09-07): the caller's
      // failure can be its own (a client that disconnected before the
      // engine answered, a connect-time hiccup), and killing a healthy
      // engine mid-generation for everyone else on that word would be
      // the outage, not the cure.
      void (async () => {
        if (handled || deliberate) return;
        if (await opts.healthCheck()) return;
        down(reason);
        proc.kill();
      })();
    },
  };
}

/** Live-probes one engine's client for GET /api/health: true/false for a
 * backend that is supposed to be up, null when there is nothing to probe
 * (not started yet, starting, stopped). A stale cached client to a dead
 * process answers false here - the exact case the Health page used to
 * report as fine, because it showed the engine's configured kind and
 * never asked the process anything. */
export async function probeAlive(
  client: { health(): Promise<boolean> } | null | undefined,
  timeoutMs = 3_000,
): Promise<boolean | null> {
  if (!client) return null;
  try {
    return await withTimeout(
      client.health(),
      timeoutMs,
      () => new Error("health probe timed out"),
    );
  } catch {
    return false;
  }
}

/** One engine's row in GET /api/health - wire.ts's type, re-exported the
 * way restoreStaging.ts re-exports PendingRestore, so the supervisors,
 * the route and the frontend all draw from the one declaration. `kind`
 * is the supervisor's own kind, or "restarting" while the auto-heal is
 * between a death and the next spawn, or "failed" once it gave up. */
export type EngineHealth = EngineHealthEntry;

/** A real cold model load can take a while, but an abandoned supervisor
 * start should become visible well before a household waits an hour. */
export const ENGINE_START_STALL_TIMEOUT_MS = TIMEOUTS.engineStartStallMs;

export interface EngineStartupState<T> {
  startingPromise: Promise<T> | null;
  startingStartedAtMs: number | null;
  startupStalled: boolean;
  generation: number;
}

/** Drops one abandoned start exactly once, raises its Repairs row, and
 * bumps the generation so a late completion cannot replace a retry. */
export function expireStalledStart<T>(state: EngineStartupState<T>, issue: RaiseIssueInput): boolean {
  if (!state.startingPromise) return state.startupStalled;
  state.startingStartedAtMs ??= Date.now(); // tolerate state from a pre-fix hot-reload instance
  if (Date.now() - state.startingStartedAtMs < ENGINE_START_STALL_TIMEOUT_MS) return false;
  state.generation++;
  state.startingPromise = null;
  state.startingStartedAtMs = null;
  state.startupStalled = true;
  void raiseIssue(issue);
  return true;
}

/** Folds the auto-heal's own state into a supervisor's kind for
 * GET /api/health, so the page never says "starts when needed" about an
 * engine that just died, and says "failed" (not merely "not started")
 * once the cap tripped. */
/** ENGINE-PORT-01: `port`, when given, is checked against
 * `blockedPorts` first - a live foreign holder refusing this role's own
 * spawn is a more specific, more actionable condition than the generic
 * "restarting"/"failed" the healing state below already reports, and a
 * caller (the Health page, Repairs) needs to be able to tell "trying
 * again" apart from "won't work until whatever else is on that port is
 * dealt with." */
export function engineHealthKind(role: string, kind: EngineHealthKind, port?: number): EngineHealthKind {
  if (port !== undefined && blockedPorts.has(port)) return "blocked";
  const healing = engineRespawnState(role);
  if (healing === "gave_up") return "failed";
  if (healing === "pending" && (kind === "none" || kind === "starting"))
    return "restarting";
  return kind;
}

async function checkHealthUrl(url: string): Promise<boolean> {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(3_000) });
    return res.ok;
  } catch {
    return false;
  }
}

async function raiseCrashIssue(id: string, detail: string): Promise<void> {
  const label = registry.get(id)?.config.label;
  if (await registry.get(id)?.config.onFailure?.(detail)) return;
  await raiseIssue({
    source: `sidecar:${id}`,
    key: "crashed",
    severity: "error",
    title: label ? `${label} stopped` : `${id} isn't running`,
    detail,
    fix: { label: label ? "Restart" : `Restart ${id}`, action: `restart_sidecar:${id}` },
  });
}

/** Spawns a registered sidecar and waits for it to become healthy (or
 * throws) - a no-op if it's already running or in the middle of starting.
 * On success, starts the ongoing health-poll loop; on failure, raises the
 * Repairs issue directly rather than waiting for a poll tick, so a
 * sidecar that never manages to start at all still shows up immediately. */
export async function startSidecar(id: string): Promise<void> {
  const entry = registry.get(id);
  if (!entry) throw new Error(`no sidecar registered as "${id}"`);
  if (entry.proc || entry.status === "starting") return;
  if (entry.config.canStart && !entry.config.canStart()) return;
  entry.stopping = false;
  entry.status = "starting";
  const { config } = entry;
  markSidecarStartPhase(id, "starting");
  try {
    const running = (await config.adopt?.()) ?? null;
    if (running !== null && !entry.stopping) {
      clearSidecarStart(id);
      entry.proc = adoptedProcess(running);
      entry.adopted = true;
      entry.status = "running";
      entry.consecutiveFailures = 0;
      entry.startedAt = Date.now();
      log(entry, `adopted the running process (pid ${running})`);
      resolveIssue(`sidecar:${id}`, "crashed");
      config.onHealthy?.();
      startHealthLoop(entry);
      return;
    }
    await config.beforeStart?.();
    // A stop, or Robots turned off, while beforeStart() was waiting must not spawn the child anyway.
    if (entry.stopping || (config.canStart && !config.canStart())) {
      clearSidecarStart(id);
      if (entry.status === "starting") entry.status = "stopped";
      log(entry, "start aborted: stopped before spawning");
      return;
    }
    const healthCheck = config.healthCheck ?? (config.healthUrl
      ? () => checkHealthUrl(config.healthUrl!)
      : async () => true);
    const proc = await spawnAndWaitHealthy({
      command: config.command,
      cwd: config.cwd,
      ...(config.env ? { env: { ...process.env, ...config.env() } } : {}),
      port: config.port,
      healthCheck,
      minUptimeMs: config.healthUrl || config.healthCheck ? 0 : NO_HEALTH_URL_GRACE_MS,
      label: id,
      onSpawn: config.onSpawn,
    });
    // A code review (2026-09-06) found a race here: stopSidecar() called
    // while this await was in flight sets `stopping` and status
    // "stopped", but entry.proc was still null then so its own kill()
    // was a no-op - leaving nothing to actually stop. Re-checking here,
    // before this resolves the race the other way (silently resurrecting
    // a sidecar someone just explicitly stopped, unmonitored forever
    // since startHealthLoop() below would find `stopping` already true
    // and refuse to poll it).
    if (entry.stopping) {
      proc.kill();
      clearSidecarStart(id);
      log(entry, "start aborted: stopped while spawning");
      return;
    }
    clearSidecarStart(id);
    entry.proc = proc;
    entry.adopted = false;
    entry.status = "running";
    entry.consecutiveFailures = 0;
    entry.startedAt = Date.now();
    log(entry, "started");
    resolveIssue(`sidecar:${id}`, "crashed");
    config.onHealthy?.();
    startHealthLoop(entry);
  } catch (err) {
    clearSidecarStart(id);
    entry.proc = null;
    const message = err instanceof Error ? err.message : String(err);
    // The same race as above, the failure side of it: a stop that landed
    // mid-spawn already left this sidecar "stopped" on purpose, so a
    // spawn failure here (chasing a start nobody wants anymore) isn't a
    // real crash - reporting one would raise a Repairs issue for a
    // sidecar the household never expected to be running.
    if (entry.stopping) {
      log(entry, `start aborted (and failed) while stopping: ${message}`);
      return;
    }
    entry.status = "crashed";
    log(entry, `failed to start: ${message}`);
    const early = /exited early \(code (-?\d+)\)/.exec(message);
    tellDown(entry, early ? { cause: "exit_code", code: Number(early[1]) } : { cause: "start_failed" });
    await raiseCrashIssue(id, message);
  }
}

function startHealthLoop(entry: SidecarEntry): void {
  // No health URL declared: nothing to poll periodically. The process
  // exiting on its own is the only failure this shape can detect, and
  // nothing currently registers a sidecar with no health URL, so that
  // detection is deferred rather than built for zero real callers.
  if (!entry.config.healthUrl && !entry.config.healthCheck) return;
  entry.healthTimer = setInterval(() => void pollHealth(entry), healthPollMs);
}

async function pollHealth(entry: SidecarEntry): Promise<void> {
  if (entry.stopping || !entry.proc) return;
  // A process killed by a signal has no exit code, only the signal's name.
  if (entry.proc.exitCode !== null || entry.proc.signalCode) {
    const signal = entry.proc.signalCode;
    if (entry.adopted) await handleDown(entry, "the adopted process is gone", { cause: "exited_while_adopted" });
    else await handleDown(entry, signal ? `process was killed (${signal})` : `process exited (code ${entry.proc.exitCode})`,
      signal ? { cause: "signal", signal } : { cause: "exit_code", code: entry.proc.exitCode! });
    return;
  }
  const healthy = entry.config.healthCheck ? await entry.config.healthCheck() : await checkHealthUrl(entry.config.healthUrl!);
  // A stop that landed while this check was in flight already set "stopped"; a check that then answers healthy (the process had not
  // exited yet) must not turn it back into "running", which nothing would ever correct again (the robot-host on/off test, under load).
  if (entry.stopping) return;
  if (healthy) {
    entry.consecutiveFailures = 0;
    if (entry.restartAttempts > 0 && Date.now() - (entry.startedAt ?? 0) >= stableUptimeMs) entry.restartAttempts = 0;
    if (entry.status !== "running") {
      entry.status = "running";
      resolveIssue(`sidecar:${entry.config.id}`, "crashed");
      entry.config.onHealthy?.();
    }
    return;
  }
  entry.consecutiveFailures++;
  if (entry.consecutiveFailures >= MAX_CONSECUTIVE_FAILURES) {
    await handleDown(
      entry,
      `health check failed ${entry.consecutiveFailures} times in a row`,
      { cause: "health_check" },
    );
  } else {
    entry.status = "unhealthy";
  }
}

async function handleDown(entry: SidecarEntry, reason: string, down: SidecarDown): Promise<void> {
  if (entry.stopping) return;
  tellDown(entry, down);
  if (entry.healthTimer) clearInterval(entry.healthTimer);
  entry.healthTimer = null;
  entry.proc?.kill();
  entry.proc = null;
  entry.status = "crashed";
  log(entry, `down: ${reason}`);
  await raiseCrashIssue(entry.config.id, reason);

  const attempt = entry.restartAttempts;
  const delay = backoffMs[Math.min(attempt, backoffMs.length - 1)]!;
  entry.restartAttempts++;
  if (entry.stopping) return;
  const id = entry.config.id;
  entry.restartTimer = setTimeout(() => {
    entry.restartTimer = null;
    // A stop or an unregister since the crash cancels this restart; an error must never become an unhandled rejection.
    if (registry.get(id) !== entry || entry.stopping) return;
    startSidecar(id).catch(() => {});
  }, delay);
}

export async function stopSidecar(id: string, why = "stopped"): Promise<void> {
  const entry = registry.get(id);
  if (!entry) return;
  if (entry.proc && !entry.stopping) tellDown(entry, { cause: "stopped", why });
  entry.stopping = true;
  if (entry.healthTimer) clearInterval(entry.healthTimer);
  entry.healthTimer = null;
  if (entry.restartTimer) clearTimeout(entry.restartTimer);
  entry.restartTimer = null;
  const proc = entry.proc;
  proc?.kill();
  entry.proc = null;
  entry.status = "stopped";
  // A deliberate stop ends the crash history: the next start begins a fresh backoff.
  entry.restartAttempts = 0;
  // Wait for the child's real exit (our own child, so a stuck one is force-killed) so its ports are free when this returns.
  if (proc) {
    const gone = (ms: number) => Promise.race([proc.exited.then(() => true), new Promise<boolean>((r) => setTimeout(() => r(false), ms).unref?.())]);
    if (!(await gone(5000))) { proc.kill(9); await gone(2000); }
  }
}

/** Boots every registered sidecar, ascending startupOrder. Awaited in
 * series (not parallel): a sidecar earlier in the order may be a
 * dependency of one later, and plan 4.12 calls for a "declared startup
 * order" specifically so that's expressible. */
export async function startAllSidecars(): Promise<void> {
  const ordered = [...registry.values()].sort(
    (a, b) => (a.config.startupOrder ?? 0) - (b.config.startupOrder ?? 0),
  );
  for (const entry of ordered) await startSidecar(entry.config.id);
}

/** Reverse startupOrder: whatever started last (most likely to depend on
 * something earlier) stops first. */

let gracefulExitRegistered = false;

/** Registers synchronous cleanup hooks that kill every running sidecar's child
 * process. index.ts owns SIGINT/SIGTERM shutdown and process exit so its
 * awaited engine shutdown cannot be bypassed by an earlier listener - the actual fix for the class of
 * bug freePort() only ever papered over after the fact (a leaked child
 * from a reload or crash, discovered and killed on the NEXT spawn attempt
 * rather than prevented). Idempotent and called once from index.ts at
 * boot; safe to call more than once (a second call is a no-op) since
 * nothing guarantees a caller only invokes it a single time. */
function killAll(): void {
  // Read at exit time: the installed service sets it, and its manager starts Home again, so the next Home can adopt.
  const supervised = process.env.MAIPAI_SUPERVISED === "1";
  for (const entry of registry.values()) {
    if (supervised && entry.config.survivesHubRestart && entry.proc && (entry.status === "running" || entry.survived)) {
      entry.survived = true;
      entry.stopping = true;
      if (entry.healthTimer) clearInterval(entry.healthTimer);
      continue;
    }
    // Told once: the handlers below can run this twice (a signal, then "exit").
    if (entry.proc && !entry.stopping) tellDown(entry, { cause: "home_stopping" });
    entry.stopping = true;
    if (entry.healthTimer) clearInterval(entry.healthTimer);
    entry.proc?.kill();
  }
}
/** Test-only: a new Home process has an empty registry and has killed nothing. Timers of the old one are cleared. */
export function __forgetSidecarsLikeANewHomeForTests(): void {
  for (const entry of registry.values()) {
    if (entry.healthTimer) clearInterval(entry.healthTimer);
    if (entry.restartTimer) clearTimeout(entry.restartTimer);
  }
  registry.clear();
  startProgress.clear();
}
/** Test-only: what Home's exit handler does to the sidecars, without exiting the test process. */
export function __homeExitForTests(): void { killAll(); }
export function registerGracefulExit(): void {
  if (gracefulExitRegistered) return;
  gracefulExitRegistered = true;
  // "exit" handlers must be synchronous - killAll() is (Bun.Subprocess.kill()
  // sends the signal and returns immediately, it doesn't await the exit).
  process.on("exit", killAll);
  process.on("SIGINT", killAll);
  process.on("SIGTERM", killAll);
}

/** Test-only: clears the registry and any in-flight timers, and restores
 * the real poll/backoff intervals - the same reset-between-test-files
 * shape as __resetLlmSupervisorForTests and friends. Does NOT touch
 * gracefulExitRegistered (a process-level hook, not per-test state). */
export function __resetSidecarsForTests(): void {
  for (const entry of registry.values()) {
    if (entry.healthTimer) clearInterval(entry.healthTimer);
    entry.proc?.kill();
  }
  registry.clear();
  startProgress.clear();
  if (stallTimer) { clearInterval(stallTimer); stallTimer = null; }
  blockedPorts.clear();
  freePortProcessScanForTests = null;
  freePortProcessFactsForTests = null;
  freePortKillForTests = null;
  for (const timer of engineWatchTimers) clearInterval(timer);
  engineWatchTimers.clear();
  for (const timer of pendingRespawnTimers.values()) clearTimeout(timer);
  pendingRespawnTimers.clear();
  for (const timer of pendingDiedNoticeTimers.values()) clearTimeout(timer);
  pendingDiedNoticeTimers.clear();
  for (const role of Object.keys(respawnHistory)) delete respawnHistory[role];
  for (const role of Object.keys(respawnGeneration)) delete respawnGeneration[role];
  for (const role of Object.keys(respawnState)) delete respawnState[role];
  healthPollMs = 10_000;
  stableUptimeMs = DEFAULT_STABLE_UPTIME_MS;
  backoffMs = DEFAULT_BACKOFF_MS;
  diedNoticeDelayMs = 60_000;
}

/** Test-only: real timers, sped way up - a health-poll and restart-backoff
 * test proves the real logic (a real spawned process, a real health
 * fetch, a real setInterval/setTimeout) without a 10s poll interval or a
 * 30s backoff cap making the suite slow. */
export function __setSidecarTimingForTestsOnly(opts: {
  healthPollMs?: number;
  backoffMs?: number[];
  diedNoticeDelayMs?: number;
  stableUptimeMs?: number;
}): void {
  if (opts.stableUptimeMs !== undefined) stableUptimeMs = opts.stableUptimeMs;
  if (opts.healthPollMs !== undefined) healthPollMs = opts.healthPollMs;
  if (opts.backoffMs !== undefined) backoffMs = opts.backoffMs;
  if (opts.diedNoticeDelayMs !== undefined) diedNoticeDelayMs = opts.diedNoticeDelayMs;
}
