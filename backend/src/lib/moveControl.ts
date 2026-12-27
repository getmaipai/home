// DATA-LOCATION-02c (docs/dev.md "DATA-LOCATION" section (c), steps 1 to 3,
// 8 and 11): the running hub's side of a move from Settings > Storage.
// Preflight with the hub up and nothing changed; the backup; the plan written
// as `planned`; the stop (engines, WAL checkpoint, database closed) and exit
// 75, after which the boot guard's move-mode child does the copy. Then, on the
// first boot on the new folders, the proof that sets `healthy`, and later the
// delete of the old copy.
//
// DATA-LOCATION-02d: when every class in the move is declared `online` or
// `empty` and Home has registered its users (lib/moveUsers.ts), the move runs
// with the hub up instead: no backup (nothing irreplaceable moves offline),
// no restart, only those classes' users pause. Any other class in the move
// sends the whole move down the offline path.
import { createPrivateKey } from "node:crypto";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { inArray, notInArray } from "drizzle-orm";
import { readDataLocation, readFolderMarker } from "@maipai/core/src/dataLocation";
import { db, sqlite } from "@/db";
import { biometricPrints, jobs, modelDownloadJobs } from "@/db/schema";
import { runBackupAndMirror } from "@/lib/backup";
import { backupHolding, neverBackedUpReason } from "@/lib/backupClasses";
import { decryptSecret } from "@/lib/secrets";
import { DATA_CLASSES, dataClassById } from "@/lib/dataClasses";
import { deleteOldCopy, markMoveHealthy, planMove, preflightMove, readMove, runMove, unprovenSteps, type MoveRequest, type MoveSeams, type OnlineUsers, type PreflightResult } from "@/lib/dataMove";
import { classUsers, pauseClass, resumeClass } from "@/lib/moveUsers";
import { locateClass, type BootLocations } from "@/lib/dataRecord";
import { shutdownEngines } from "@/lib/hubShutdown";
import { chatActivity } from "@/lib/jobs/householdQueue";
import { raiseIssue } from "@/lib/issues";
import { readMovePlan, updateMovePlan, writeMovePlan, type MovePlan } from "@/lib/movePlan";
import { backupDir, bootLocations, classDir, dataDir } from "@/lib/paths";
import { pendingRestore } from "@/lib/restoreStaging";
import { getRegistryKey } from "@/lib/settingsRegistry";

export const MOVE_EXIT_CODE = 75;
const MARKER_FILE = "maipai-folder.json";

export interface MoveControlDeps {
  locations: BootLocations;
  /** True when a service manager or `bun start`'s loop restarts the hub on exit 75. */
  supervised: () => boolean;
  /** Why the hub is not idle enough to stop now; empty when it is. */
  busy: () => string[];
  /** One fresh backup into the current backups folder. */
  backup: () => Promise<{ filename: string; createdAt: string }>;
  /** Stops the hub for the move: called after the plan is written. */
  stop: (recordPath: string, moveId: string) => void;
  /** The newest backup whose sealed manifest says it copied `classId` from
   * `folder` and started after `afterIso`; null when there is none. */
  backupHolding: (classId: string, afterIso: string, folder: string) => string | null;
  seams?: MoveSeams;
  /** Pauses and resumes a class's users for an online move. */
  online?: OnlineUsers;
  /** Whether a class can move with the hub up (declared online or empty,
   * and its users registered). */
  canMoveOnline?: (classId: string) => boolean;
}

// ── Defaults ─────────────────────────────────────────────────────────────

let backupRunning = false;
let starting = false;
/** The online move running in this process, if any. */
let onlineRun: Promise<void> | null = null;

function defaultBusy(): string[] {
  const reasons: string[] = [];
  if (chatActivity().inFlight > 0) reasons.push("Someone is getting an answer right now. Wait until it finishes, then move.");
  const active = db.select({ title: jobs.title }).from(jobs).where(inArray(jobs.state, ["queued", "running"])).all();
  if (active.length > 0) {
    const names = active.slice(0, 3).map((row) => row.title).join(", ");
    reasons.push(`${active.length} ${active.length === 1 ? "job is" : "jobs are"} running or waiting (${names}). Wait until ${active.length === 1 ? "it finishes" : "they finish"} or cancel ${active.length === 1 ? "it" : "them"}, then move.`);
  }
  const downloads = db.select({ id: modelDownloadJobs.modelId }).from(modelDownloadJobs).where(notInArray(modelDownloadJobs.status, ["ready", "failed"])).all();
  if (downloads.length > 0) reasons.push("A model download is running. Wait until it finishes, then move.");
  if (pendingRestore(dataDir)) reasons.push("A restore is waiting for the next restart. Finish or cancel it in Settings, System, Storage and backups, then move.");
  if (backupRunning) reasons.push("A backup is running. Wait until it finishes, then move.");
  return reasons;
}

async function defaultBackup(): Promise<{ filename: string; createdAt: string }> {
  backupRunning = true;
  try {
    // No prune: the backup this move depends on must not evict an older one.
    const info = await runBackupAndMirror({ prune: false });
    return { filename: info.filename, createdAt: info.createdAt };
  } finally {
    backupRunning = false;
  }
}

/** Step 3 for offline classes: engines stopped, the WAL folded into hub.db,
 * the database closed, the plan marked `ready`, exit 75. A failure anywhere
 * leaves the plan `stopping`, which the next boot abandons with nothing
 * changed. */
export async function stopForMove(recordPath: string, moveId: string): Promise<never> {
  try {
    await shutdownEngines();
    sqlite.exec("PRAGMA wal_checkpoint(TRUNCATE)");
    sqlite.close();
    updateMovePlan(recordPath, moveId, { state: "ready" });
  } catch (err) {
    console.error(`[move] the hub could not stop cleanly for the move, so the move will not run: ${err instanceof Error ? err.message : String(err)}`);
  }
  process.exit(MOVE_EXIT_CODE);
}

const defaults = (): MoveControlDeps => ({
  locations: bootLocations,
  supervised: () => process.env.MAIPAI_SUPERVISED === "1",
  busy: defaultBusy,
  backup: defaultBackup,
  // Let the response reach the person before the hub stops.
  stop: (recordPath, moveId) => void setTimeout(() => void stopForMove(recordPath, moveId), 200),
  backupHolding: (classId, afterIso, folder) => backupHolding(backupDir, classId, afterIso, folder),
  online: { pause: pauseClass, resume: resumeClass },
  canMoveOnline: defaultCanMoveOnline,
});

function defaultCanMoveOnline(classId: string): boolean {
  const decl = DATA_CLASSES.find((cls) => cls.id === classId);
  return Boolean(decl && decl.move !== "offline" && classUsers(classId));
}

/** True when the whole move can run with the hub up. */
function movesOnline(d: MoveControlDeps, moves: MoveRequest[]): boolean {
  const can = d.canMoveOnline ?? defaultCanMoveOnline;
  return moves.length > 0 && moves.every((move) => can(move.classId));
}

/** What keeps an online move from starting now: a run already going, and
 * each moving class's own users' reasons. */
function onlineBusy(moves: MoveRequest[]): string[] {
  const reasons: string[] = [];
  if (onlineRun) reasons.push("A move is already running. Wait until it finishes, then move again.");
  for (const move of moves) reasons.push(...(classUsers(move.classId)?.busy?.() ?? []));
  return reasons;
}

let overrides: Partial<MoveControlDeps> | null = null;
function deps(): MoveControlDeps {
  return { ...defaults(), ...overrides };
}

/** Route tests swap the household, the checks and the stop. */
export function __setMoveControlForTests(next: Partial<MoveControlDeps> | null): void {
  overrides = next;
  starting = false;
}

/** Resolves when the online move this process started has ended. */
export async function onlineMoveSettled(): Promise<void> {
  await onlineRun;
}

function reread(locations: BootLocations): void {
  const fresh = readDataLocation(locations.recordPath, { knownClassIds: DATA_CLASSES.map((cls) => cls.id) });
  if (fresh) locations.record = fresh;
}

// ── Preflight and start ──────────────────────────────────────────────────

export interface MovePreflight extends PreflightResult {
  supervised: boolean;
  busy: string[];
  /** True when the move runs with the hub up (only these classes pause). */
  online: boolean;
}

const NOT_SUPERVISED = "MaiPai is running without its restart loop (for example `bun run dev`), so it cannot stop and start itself for a move. Start it with `bun start` or as the installed service, then move again.";

/** Step 1, read-only: every refusal with its reason. */
export function preflightFromSettings(moves: MoveRequest[]): MovePreflight {
  const d = deps();
  reread(d.locations);
  const result = preflightMove({ locations: d.locations, moves, ...d.seams });
  const supervised = d.supervised();
  const online = movesOnline(d, moves);
  // An online move needs no restart loop and only its own classes idle.
  const busy = online ? onlineBusy(moves) : d.busy();
  const problems = [...(supervised || online ? [] : [NOT_SUPERVISED]), ...busy, ...result.problems];
  return { ...result, ok: problems.length === 0, problems, supervised, busy, online };
}

export type StartMoveResult =
  | { ok: true; moveId: string; backup: { filename: string; createdAt: string } | null; online: boolean; preflight: MovePreflight }
  | { ok: false; problems: string[] };

/** Steps 1 to 3: preflight, the backup, the plan, then the stop. Nothing on
 * disk changes unless every check passes and the backup succeeded. */
export async function startMove(moves: MoveRequest[]): Promise<StartMoveResult> {
  if (starting) return { ok: false, problems: ["A move is already starting. Wait for MaiPai to restart."] };
  starting = true;
  let handedOver = false;
  try {
    const d = deps();
    const first = preflightFromSettings(moves);
    if (!first.ok) return { ok: false, problems: first.problems };
    if (first.online) return startOnlineMove(d, moves, first);
    let backup: { filename: string; createdAt: string };
    try {
      backup = await d.backup();
    } catch (err) {
      return { ok: false, problems: [`The backup before the move failed, so the move did not start and nothing changed: ${err instanceof Error ? err.message : String(err)}`] };
    }
    // The backup took time: check again before anything is written.
    const second = preflightFromSettings(moves);
    if (!second.ok) return { ok: false, problems: second.problems };
    const moveId = planMove({ locations: d.locations, moves, ...d.seams });
    const now = new Date().toISOString();
    writeMovePlan(d.locations.recordPath, { moveId, state: "stopping", requests: moves.map((m) => ({ classId: m.classId, to: second.sizes.find((s) => s.classId === m.classId)?.to ?? m.to })), requestedAt: now, updatedAt: now, backup });
    handedOver = true;
    d.stop(d.locations.recordPath, moveId);
    return { ok: true, moveId, backup, online: false, preflight: second };
  } finally {
    // Once the stop is scheduled the hub is going away: refuse a second start.
    if (!handedOver) starting = false;
  }
}

/** The online path: the plan is recorded as `planned`, then the move runs in
 * this process while the hub serves. Each class's users pause just for that
 * class. A failure abandons the unfinished class (recovery inside runMove)
 * and goes into Repairs at once. */
function startOnlineMove(d: MoveControlDeps, moves: MoveRequest[], preflight: MovePreflight): StartMoveResult {
  const moveId = planMove({ locations: d.locations, moves, ...d.seams });
  const now = new Date().toISOString();
  const requests = moves.map((m) => ({ classId: m.classId, to: preflight.sizes.find((s) => s.classId === m.classId)?.to ?? m.to, ...(m.refetch ? { refetch: true } : {}) }));
  writeMovePlan(d.locations.recordPath, { moveId, state: "running", requests, requestedAt: now, updatedAt: now, backup: null });
  const online = d.online ?? { pause: pauseClass, resume: resumeClass };
  onlineRun = (async () => {
    try {
      await runMove({ locations: d.locations, moves: requests, moveId, online, ...d.seams });
      updateMovePlan(d.locations.recordPath, moveId, { state: "proved" });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      console.error(`[move] the online move stopped: ${message}`);
      updateMovePlan(d.locations.recordPath, moveId, { state: "failed", reported: false, message: `The move did not finish, so nothing changed for the folders that had not moved yet. ${message}` });
      await reportMoveOutcome(d.locations.recordPath).catch((err) => console.error(`[move] the failed move was not reported to Repairs: ${err instanceof Error ? err.message : String(err)}`));
    } finally {
      reread(d.locations);
      onlineRun = null;
      starting = false;
    }
  })();
  return { ok: true, moveId, backup: null, online: true, preflight };
}

// ── Status ───────────────────────────────────────────────────────────────

export interface MoveStatus {
  supervised: boolean;
  move: ReturnType<typeof readMove>;
  plan: MovePlan | null;
  /** Per class whose old copy is kept: where, since when, and whether it may be deleted now. */
  oldCopies: Array<{ classId: string; moveId: string; path: string; retiredAt: string | null; deletable: boolean; reason: string | null }>;
}

export function moveStatus(): MoveStatus {
  const d = deps();
  reread(d.locations);
  const move = readMove(d.locations);
  const oldCopies = (move?.steps ?? [])
    .filter((step) => step.state === "healthy" || step.state === "deleting-old")
    // A rename leaves nothing behind, so there is no old copy to show.
    .filter((step) => existsSync(step.from))
    .map((step) => {
      const retiredAt = retiredAtOf(step.from);
      const reason = retiredAt ? deleteBlocker(d, step.class, retiredAt, locateClass(d.locations, step.class).path) : "There is no old copy to delete.";
      return { classId: step.class, moveId: move!.id, path: step.from, retiredAt, deletable: reason === null, reason };
    });
  return { supervised: d.supervised(), move, plan: readMovePlan(d.locations.recordPath), oldCopies };
}

// ── Delete the old copy (step 11) ────────────────────────────────────────

function retiredAtOf(folder: string): string | null {
  try {
    return readFolderMarker(folder)?.retired?.at ?? null;
  } catch {
    return null;
  }
}

/** An irreplaceable class's old copy goes only when a backup started after
 * the move holds that class from its new folder, as the backup's own sealed
 * manifest says (DATA-LOCATION-06), never judged by a file date. */
export function deleteBlocker(d: Pick<MoveControlDeps, "backupHolding">, classId: string, retiredAt: string, newFolder: string): string | null {
  const cls = dataClassById(classId);
  if (cls.durability !== "irreplaceable") return null;
  const title = cls.title.toLowerCase();
  if (cls.backup === "kit") {
    return `MaiPai never puts ${title} in a backup, so the old copy is the only other copy of them and MaiPai keeps it. Save your backup key in Settings, System, Storage and backups. Remove the old copy yourself only after MaiPai has started from the new folder.`;
  }
  const never = neverBackedUpReason(classId);
  if (never !== null) {
    return `MaiPai does not back up ${title} yet: ${never} The old copy is the only other copy of them, so MaiPai keeps it. Remove the old copy yourself only after MaiPai has started from the new folder and you no longer need it.`;
  }
  if (d.backupHolding(classId, retiredAt, newFolder)) return null;
  return `Back up first: the old copy of ${title} is the only other copy until a backup of the new folder holds it. Run a backup in Settings, System, Storage and backups, then delete it.`;
}

export type DeleteOldResult = { ok: true; deleted: string[]; removedFolder: boolean } | { ok: false; status: 400 | 409; reason: string };

export function deleteOldCopyFromSettings(input: { moveId: string; classId: string }): DeleteOldResult {
  const d = deps();
  if (!DATA_CLASSES.some((cls) => cls.id === input.classId)) return { ok: false, status: 400, reason: `${input.classId} is not a data class MaiPai knows.` };
  reread(d.locations);
  const step = d.locations.record?.move?.id === input.moveId ? d.locations.record.move.steps.find((s) => s.class === input.classId) : undefined;
  if (!step) return { ok: false, status: 409, reason: `Move ${input.moveId} has no old copy of ${input.classId} to delete. Nothing was deleted.` };
  const retiredAt = retiredAtOf(step.from);
  if (retiredAt) {
    const blocker = deleteBlocker(d, input.classId, retiredAt, locateClass(d.locations, input.classId).path);
    if (blocker) return { ok: false, status: 409, reason: blocker };
  }
  const result = deleteOldCopy({ locations: d.locations, moveId: input.moveId, classId: input.classId });
  if (result.reason) return { ok: false, status: 409, reason: result.reason };
  return { ok: true, deleted: result.deleted, removedFolder: result.removedFolder };
}

// ── First boot on the new folders (step 8) ───────────────────────────────

export interface ProofChecks {
  /** PRAGMA quick_check on the open database: "ok" or the problem. */
  quickCheck: () => string;
  /** Decrypts one stored secret; false when there is none to decrypt. Throws when one fails. */
  decryptOneSecret: () => boolean;
  /** Decrypts one live biometric print; false when the household has none. Throws when one fails. */
  decryptOnePrint: () => boolean;
  /** Loads the household CA key; false when there is none yet. Throws when it fails. */
  loadCaKey: () => boolean;
  /** The HTTP server answers a sign-in route. */
  signIn: (port: number) => Promise<boolean>;
  /** Reads one file from a class folder; false only when one could not be read. */
  readOneFile: (folder: string) => boolean;
}

function firstFile(folder: string, depth = 0): string | null {
  if (depth > 6) return null;
  let names: string[];
  try {
    names = readdirSync(folder).sort();
  } catch {
    return null;
  }
  for (const name of names) {
    if (name === MARKER_FILE) continue;
    const path = join(folder, name);
    const st = statSync(path, { throwIfNoEntry: false });
    if (st?.isFile()) return path;
  }
  for (const name of names) {
    const path = join(folder, name);
    if (statSync(path, { throwIfNoEntry: false })?.isDirectory()) {
      const found = firstFile(path, depth + 1);
      if (found) return found;
    }
  }
  return null;
}

const realChecks: ProofChecks = {
  quickCheck: () => {
    const rows = sqlite.query("PRAGMA quick_check").all() as Array<{ quick_check: string }>;
    return rows.map((row) => row.quick_check).join("; ") || "no answer";
  },
  decryptOneSecret: () => {
    const rows = sqlite.query("SELECT key, value FROM settings_values").all() as Array<{ key: string; value: string }>;
    const secret = rows.find((row) => getRegistryKey(row.key)?.secret);
    if (!secret) return false;
    JSON.parse(decryptSecret(secret.value));
    return true;
  },
  decryptOnePrint: () => {
    const row = db.select({ embedding: biometricPrints.embeddingEncrypted, deletedAt: biometricPrints.deletedAt }).from(biometricPrints).all().find((r) => r.embedding && !r.deletedAt);
    if (!row) return false;
    JSON.parse(decryptSecret(row.embedding!));
    return true;
  },
  loadCaKey: () => {
    const path = join(classDir("keys"), "household-ca-key.pem");
    if (!existsSync(path)) return false;
    createPrivateKey(decryptSecret(readFileSync(path, "utf8")));
    return true;
  },
  signIn: async (port) => {
    const res = await fetch(`http://127.0.0.1:${port}/api/auth/locale`, { signal: AbortSignal.timeout(5_000) });
    return res.status < 500;
  },
  readOneFile: (folder) => {
    const file = firstFile(folder);
    if (!file) return true;
    readFileSync(file);
    return true;
  },
};

export interface ProofResult {
  moveId: string;
  ok: boolean;
  failures: string[];
  proved: string[];
}

/** Step 8: with switched folders not yet proven, prove the move on this boot
 * and set every switched step `healthy`. Null when nothing waits for proof.
 * On a failure nothing is marked: the caller ends this boot, and the boot
 * guard rolls back after two. */
export async function proveMoveAtBoot(input: { port: number; locations?: BootLocations; checks?: Partial<ProofChecks> }): Promise<ProofResult | null> {
  const locations = input.locations ?? deps().locations;
  reread(locations);
  const steps = unprovenSteps(locations.record);
  if (steps.length === 0) return null;
  const moveId = locations.record!.move!.id;
  const checks = { ...realChecks, ...input.checks };
  const failures: string[] = [];
  const attempt = async (name: string, run: () => unknown) => {
    try {
      const result = await run();
      if (result === false && name === "sign-in") failures.push("the sign-in page did not answer");
    } catch (err) {
      failures.push(`${name}: ${err instanceof Error ? err.message : String(err)}`);
    }
  };
  await attempt("database check", () => {
    const answer = checks.quickCheck();
    if (answer !== "ok") throw new Error(answer);
  });
  await attempt("secret", () => checks.decryptOneSecret());
  await attempt("face or voice print", () => checks.decryptOnePrint());
  await attempt("household certificate key", () => checks.loadCaKey());
  await attempt("sign-in", () => checks.signIn(input.port));
  for (const step of steps) {
    if (dataClassById(step.class).durability !== "irreplaceable") continue;
    await attempt(`a file in ${step.class}`, () => {
      if (!checks.readOneFile(locateClass(locations, step.class).path)) throw new Error("could not be read");
    });
  }
  if (failures.length > 0) return { moveId, ok: false, failures, proved: [] };
  const proved = markMoveHealthy(locations, moveId);
  updateMovePlan(locations.recordPath, moveId, { state: "proved" });
  return { moveId, ok: true, failures, proved };
}

/** A move that ended without finishing (failed, abandoned, rolled back) goes
 * into Repairs once, on the first normal boot after it. */
export async function reportMoveOutcome(recordPath: string = deps().locations.recordPath): Promise<void> {
  const plan = readMovePlan(recordPath);
  if (!plan || plan.reported || !["failed", "abandoned", "rolled-back"].includes(plan.state)) return;
  await raiseIssue({
    source: "storage",
    key: "move",
    severity: "error",
    title: plan.state === "rolled-back" ? "Your data went back to its old folders" : "Your data move did not finish",
    detail: plan.message ?? "The move did not finish, so nothing changed. Try it again from Settings, System, Storage and backups.",
  });
  updateMovePlan(recordPath, plan.moveId, { reported: true });
}
