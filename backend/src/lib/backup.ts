// Backup engine for the household database and its hot data classes.
//
// runBackupAndMirror() is the one entry point (the daily job and the manual
// "run now" route call it): runBackup(), then pruneBackups(), then the mirror
// to the `smb` target when one is enabled. A `local` failure is thrown; an
// `smb` failure never is.
//
// runBackup() takes a consistent SQLite snapshot (VACUUM INTO, run in a
// Worker), encrypts it to a `.db.enc` file in the local backups folder, and
// copies every class declared `hot` in lib/dataClasses.ts into an encrypted
// object store beside it. It seals a manifest of what the backup holds:
// lib/backupClasses.ts. listBackups() lists the `local` target, newest first.
// cleanupStaleSnapshots() deletes plaintext snapshots a crash left behind
// (run before every backup and once at boot). backupInProgress() is true
// while a backup is being written.
//
// pruneBackups() keeps seven daily, four weekly, and three monthly
// backups in non-overlapping windows, then trims oldest first if the set
// passes `backup.max_total_gb`. The newest backup holding each class whole
// is never pruned.
//
// Health is tracked per target (`local` and `smb`) and read with
// getBackupHealth(): a failure raises a Repairs item, two in a row notify
// admins. When an `smb` target is configured, mirrorToSmbTarget() copies
// kept backups onto it and removes ones local retention dropped.
//
// restoreBackup() decrypts one backup into a scratch SQLite file and never
// touches the live database. The swap lives in lib/restoreStaging.ts
// (stageRestore(), pendingRestore(), cancelPendingRestore() and
// applyPendingRestore()), which is re-exported here so callers find the whole
// backup story in one place.
import { existsSync, unlinkSync, readdirSync, copyFileSync, statSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { Worker } from "node:worker_threads";
import { eq } from "drizzle-orm";
import { backupDir, ensureDataDir } from "@/lib/paths";
import { randomSuffix } from "@/lib/id";
import { getHouseholdSettingValue } from "@/lib/settings";
import { db, sqlite, dbPath } from "@/db";
import { backupHealth } from "@/db/schema";
import { encryptFile, decryptFile } from "@/lib/backupCrypto";
import { raiseIssue, resolveIssue } from "@/lib/issues";
import { trigger } from "@/lib/notifications";
import { getSmbTarget } from "@/lib/backupTargets";
import { evaluateBackupFreshness } from "@/lib/backupFreshness";
import { isMoving } from "@/lib/moveUsers";
import { backupClassFiles, classIntact, cleanupTempFiles, collectUnusedObjects, incompleteClasses, manifestNameFor, manifestsNewestFirst, mirrorClassFiles, objectPath, ownBytes, readManifest, writeManifest, type BackupManifest } from "@/lib/backupClasses";

const FILE_SUFFIX = ".db.enc";
/** The Repairs item for a backup that could not copy every class whole. */
const INCOMPLETE_ISSUE_KEY = "local-incomplete";
/** Backups being written right now (a backups move and the object sweep wait for them). */
let backupsRunning = 0;
const SNAPSHOT_PREFIX = ".snapshot-";

// A snapshot is an UNENCRYPTED copy of the whole household database
// (people, memories, conversations), a real plaintext-on-disk exposure
// for the seconds it exists between VACUUM INTO and encryptFile(). A
// review (2026-09-04) pointed out runBackup()'s `finally`-block cleanup
// only runs if the process is alive to run it: a crash, OOM kill, or
// power loss in that window leaves the plaintext file behind
// indefinitely, invisible to listBackups() (it only matches
// `.db.enc`) and to any admin looking at GET /api/backups, a direct
// violation of CLAUDE.md > Credentials and secrets's "a copied database
// must be useless without the key" for exactly the data this feature
// exists to protect. A leftover snapshot is always safe to delete (the
// real data is still in the live hub.db; a snapshot is never the only
// copy of anything): swept here, called both before every backup attempt
// and once at boot (index.ts), so a crash's leftover is cleaned up
// within seconds of the next backup rather than sitting until someone
// happens to look.
export function cleanupStaleSnapshots(): number {
  // Runs at boot: a missing backups drive must not stop the hub (DATA-LOCATION-01e).
  if (classFolderMissing(backupDir)) return 0;
  makeDir(backupDir, { recursive: true, mode: 0o700 });
  let removed = 0;
  if (backupsRunning === 0) cleanupTempFiles(backupDir);
  for (const f of readdirSync(backupDir)) {
    if (f.startsWith(SNAPSHOT_PREFIX)) {
      unlinkSync(join(backupDir, f));
      removed++;
    }
  }
  return removed;
}

/** A safe, consistent snapshot of the live database (2.5: "hot copies
 * live"): SQLite's own `VACUUM INTO`, not a raw file copy of `hub.db`
 * (which could catch a WAL-mode database mid-checkpoint and copy an
 * inconsistent set of pages). A concurrent write mid-backup can never
 * produce a half-written snapshot this way.
 *
 * Run in a Worker: a household database is routinely several hundred MB,
 * and VACUUM INTO rewrites the entire file, so running it synchronously
 * on the main connection blocked the event loop for the whole snapshot's
 * duration. The Worker opens its own read-only connection to the same
 * file and runs VACUUM INTO there, returning the snapshot path. */
async function snapshotToTempFile(): Promise<string> {
  makeDir(backupDir, { recursive: true, mode: 0o700 });
  const tmpPath = join(backupDir, `${SNAPSHOT_PREFIX}${Date.now()}-${randomSuffix(8)}.db`);
  const workerPath = join(dirname(fileURLToPath(import.meta.url)), "snapshotWorker.ts");
  const worker = new Worker(workerPath);
  const resultPromise = new Promise<{ ok: boolean; error?: string }>((resolve, reject) => {
    worker.once("message", (msg: { ok: boolean; error?: string }) => resolve(msg));
    worker.once("error", (err) => reject(err));
  });
  try {
    worker.postMessage({ src: dbPath, dst: tmpPath });
    const result = await resultPromise;
    if (!result.ok) throw new Error(result.error ?? "snapshot failed");
    return tmpPath;
  } finally {
    worker.terminate();
  }
}

// Defined in @/wire (alias-free) so a frontend client can import the real
// shape through the @maipai/home-backend workspace dependency, the same
// pattern Roster/TurnValue/ConversationTurnRow/ResolvedSetting already
// use; re-exported here since this is where callers already look for it.
import type { BackupInfo } from "@/wire";
import { ClassUnavailableError, classFolderMissing, makeDir } from "@/lib/classFolders";
export type { BackupInfo } from "@/wire";

// A random suffix, not just the timestamp: two backups started within the
// same millisecond (a manual "run now" right after a scheduled one, or a
// fast test loop) would otherwise collide on filename and silently
// overwrite each other, quietly losing one backup with no error anywhere.
function backupFilename(now: Date): string {
  return `backup-${now.toISOString().replace(/[:.]/g, "-")}-${randomSuffix(8)}${FILE_SUFFIX}`;
}

function toInfo(filename: string): BackupInfo {
  // The file date, as before: listing must not decrypt every manifest. The
  // delete gate reads the time sealed inside the manifest instead.
  const created = Bun.file(join(backupDir, filename)).lastModified;
  return { filename, createdAt: new Date(created).toISOString(), bytes: ownBytes(backupDir, filename) };
}

/** Every backup on the `local` target, newest first. */
export function listBackups(): BackupInfo[] {
  makeDir(backupDir, { recursive: true, mode: 0o700 });
  return readdirSync(backupDir)
    .filter((f) => f.endsWith(FILE_SUFFIX))
    .map(toInfo)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

/** Runs one real backup: snapshot, encrypt, write to the local target.
 * Async: the snapshot (VACUUM INTO) runs in a Worker and the encryption
 * streams, so neither blocks the event loop for the archive's duration. */
export async function runBackup(): Promise<BackupInfo> {
  cleanupStaleSnapshots();
  backupsRunning += 1;
  try {
    // The start time goes into the manifest: a backup that started after a
    // move read the new folders.
    const createdAt = new Date();
    const filename = backupFilename(createdAt);
    const previous = manifestsNewestFirst(backupDir)[0] ?? null;
    // Database first, then the files: a file added meanwhile is extra, never
    // a row pointing at a file the backup lacks.
    const tmpPath = await snapshotToTempFile();
    const dbOut = join(backupDir, filename);
    try {
      const classes = await backupClassFiles(backupDir, previous);
      await encryptFile(tmpPath, dbOut);
      // The manifest is written last: a backup without one holds the database only.
      writeManifest(backupDir, { format: 2, backup: filename, createdAt: createdAt.toISOString(), classes });
      // A backup that could not copy a class whole still keeps the database
      // and the rest, but it says so: on the result and as a Repairs item
      // until a later backup holds everything again.
      const incomplete = incompleteClasses({ classes });
      if (incomplete.length > 0) {
        await raiseIssue({
          source: "backup",
          key: INCOMPLETE_ISSUE_KEY,
          severity: "warning",
          title: "The last backup is missing some files",
          detail: `${incomplete.map((c) => c.reason).join(" ")} The database and everything else were backed up, and MaiPai keeps the last backup that holds these files.`,
        });
        return { ...toInfo(filename), incomplete };
      }
      resolveIssue("backup", INCOMPLETE_ISSUE_KEY);
      return toInfo(filename);
    } catch (err) {
      try { unlinkSync(dbOut); } catch {}
      throw err;
    } finally {
      try { unlinkSync(tmpPath); } catch {}
    }
  } finally {
    backupsRunning -= 1;
  }
}

/** Decrypts one backup into a fresh, valid SQLite file at `intoPath`.
 * Never touches the live `data/hub.db`: that swap belongs to
 * stageRestore/applyPendingRestore below, which are the only callers
 * allowed near it. This is the primitive underneath both, proven by
 * actually opening the restored file and querying it (see
 * tests/backup.test.ts). */
export async function restoreBackup(filename: string, intoPath: string): Promise<void> {
  const inPath = join(backupDir, filename);
  if (!existsSync(inPath)) throw new Error(`no such backup: ${filename}`);
  await decryptFile(inPath, intoPath);
}

const DAILY_KEEP = 7;
const WEEKLY_KEEP = 4;
const MONTHLY_KEEP = 3;
const DAY_MS = 86_400_000;

function dayKey(d: Date): string {
  return d.toISOString().slice(0, 10); // YYYY-MM-DD
}
function weekKey(d: Date): string {
  // A simple rolling 7-day bucket index from the Unix epoch, not a
  // calendar ISO week: good enough to deduplicate "one backup per
  // 7-day slot," which is all retention needs here, without pulling in
  // a calendar library for ISO week numbers.
  return String(Math.floor(d.getTime() / (7 * DAY_MS)));
}
function monthKey(d: Date): string {
  return d.toISOString().slice(0, 7); // YYYY-MM
}

// 2.5: "retention seven daily, four weekly, three monthly, oldest pruned
// first." A grandfather-father-son scheme, bounded by real, non-
// overlapping time windows, not just bucket counts or a fallback between
// tiers: the daily tier owns only the last 7 days, the weekly tier only
// the 4 weeks immediately after that, the monthly tier only the 3
// (30-day) months after that. A backup's age places it in exactly one
// tier's window (or none, if it's older than all three combined); within
// that tier it's kept only if its own bucket (day/week/month) isn't
// already spent by a newer backup. Two backups taken the same day are
// deliberately NOT allowed to spill the extra one into the weekly tier
// just because that tier's window happens to also cover "today" (an
// earlier version of this function did exactly that with a same-tier-or-
// coarser fallback, caught by tests/backup.test.ts's same-day case): a
// tier represents a distinct time granularity, not an overflow queue for
// same-day duplicates, which get pruned like anything else that loses its
// bucket to a newer backup.
//
// A size cap per target (2.5's own "with a size cap per target"),
// `backup.max_total_gb` (backupKeys.ts, 0 = no extra limit) enforced
// AFTER the tiered scheme above, not instead of it: the tiers decide
// WHICH backups are worth keeping at all (a spread across time, not just
// "the N most recent"); the cap then trims that already-sensible set
// further, oldest first, if it's still too much disk. Binary GB (1024^3),
// matching formatBytes.ts's own reasoning ("matching what du/ls -h/every
// OS file browser already shows").
const GB = 1024 * 1024 * 1024;
const DAILY_WINDOW_MS = DAILY_KEEP * DAY_MS;
const WEEKLY_WINDOW_MS = DAILY_WINDOW_MS + WEEKLY_KEEP * 7 * DAY_MS;
const MONTHLY_WINDOW_MS = WEEKLY_WINDOW_MS + MONTHLY_KEEP * 30 * DAY_MS;

export function pruneBackups(): { deleted: number } {
  const all = listBackups();
  const kept = new Set<string>();
  const usedDaily = new Set<string>();
  const usedWeekly = new Set<string>();
  const usedMonthly = new Set<string>();
  const now = Date.now();

  for (const b of all) {
    const created = new Date(b.createdAt);
    const age = now - created.getTime();
    let placed = false;

    if (age < DAILY_WINDOW_MS) {
      const dk = dayKey(created);
      if (!usedDaily.has(dk) && usedDaily.size < DAILY_KEEP) {
        usedDaily.add(dk);
        placed = true;
      }
    } else if (age < WEEKLY_WINDOW_MS) {
      const wk = weekKey(created);
      if (!usedWeekly.has(wk) && usedWeekly.size < WEEKLY_KEEP) {
        usedWeekly.add(wk);
        placed = true;
      }
    } else if (age < MONTHLY_WINDOW_MS) {
      const mk = monthKey(created);
      if (!usedMonthly.has(mk) && usedMonthly.size < MONTHLY_KEEP) {
        usedMonthly.add(mk);
        placed = true;
      }
    }
    if (placed) kept.add(b.filename);
  }

  // The newest backup that holds each class whole is never pruned, by the
  // tiers or the cap: a newer backup that missed a class (its drive away, a
  // file unreadable) must not push out the last complete copy of it.
  const manifests = new Map<string, BackupManifest | null>();
  for (const b of all) {
    try {
      manifests.set(b.filename, readManifest(backupDir, b.filename));
    } catch {
      manifests.set(b.filename, null);
    }
  }
  const lastComplete = new Set<string>();
  const covered = new Set<string>();
  for (const b of all) {
    for (const cls of manifests.get(b.filename)?.classes ?? []) {
      if (covered.has(cls.id) || cls.files === undefined || !classIntact(backupDir, cls)) continue;
      covered.add(cls.id);
      lastComplete.add(b.filename);
    }
  }
  for (const f of lastComplete) kept.add(f);

  const maxBytes = (getHouseholdSettingValue("backup.max_total_gb") as number) * GB;
  if (maxBytes > 0) {
    const keptOldestFirst = all
      .filter((b) => kept.has(b.filename))
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    // Shared stored files count once, toward every backup that needs them:
    // pruning a backup frees only the files no other kept backup names.
    const objectsOf = (filename: string): Set<string> => {
      const ids = new Set<string>();
      for (const cls of manifests.get(filename)?.classes ?? []) for (const f of cls.files ?? []) ids.add(f.o);
      return ids;
    };
    const objectSize = new Map<string, number>();
    const users = new Map<string, number>();
    for (const b of keptOldestFirst) {
      for (const o of objectsOf(b.filename)) {
        users.set(o, (users.get(o) ?? 0) + 1);
        if (!objectSize.has(o)) objectSize.set(o, statSync(objectPath(backupDir, o), { throwIfNoEntry: false })?.size ?? 0);
      }
    }
    let total = keptOldestFirst.reduce((sum, b) => sum + b.bytes, 0) + [...objectSize.values()].reduce((sum, n) => sum + n, 0);
    for (const b of keptOldestFirst) {
      if (total <= maxBytes) break;
      if (lastComplete.has(b.filename)) continue;
      // A code review (2026-09-04) found no floor here: a cap smaller
      // than even the single newest backup (a typo'd GB-for-MB value, or
      // just a number smaller than the current snapshot) would evict
      // every kept backup, including that newest one, leaving the
      // household with zero restorable backups - defeating the whole
      // feature's point, and staying that way on every future scheduled
      // run too. The cap is a real limit, but never at the cost of the
      // household having NO backup at all; a household that wants that
      // trade-off can just disable backups outright, a different control.
      if (kept.size <= 1) break;
      kept.delete(b.filename);
      total -= b.bytes;
      for (const o of objectsOf(b.filename)) {
        const left = (users.get(o) ?? 1) - 1;
        users.set(o, left);
        if (left === 0) total -= objectSize.get(o) ?? 0;
      }
    }
  }

  let deleted = 0;
  for (const b of all) {
    if (!kept.has(b.filename)) {
      unlinkSync(join(backupDir, b.filename));
      const manifest = join(backupDir, manifestNameFor(b.filename));
      if (existsSync(manifest)) unlinkSync(manifest);
      deleted++;
    }
  }
  // Stored files no kept backup needs go too, but never while a backup is
  // being written (its files are not in any manifest yet).
  if (backupsRunning === 0) collectUnusedObjects(backupDir);
  return { deleted };
}

// Step 8: "a failure raises a Repairs item and two in a row notify
// admins" (2.5), tracked per target (`local`/`smb`) so one failing
// target's streak is never masked by, or masks, the other's. A single
// failure is raised at severity "warning" - per Issue's own schema
// comment, only "error" auto-fires the repairs.new notification, and a
// lone miss shouldn't page anyone. raiseIssue()'s own "new open error"
// gate does not fire on a severity change to an already-open row (it
// checks whether the row was previously absent or resolved, not whether
// its severity just changed), so the explicit escalation on the second
// consecutive failure is triggered by hand here, not left to raiseIssue.
export interface BackupTargetHealth {
  consecutiveFailures: number;
  lastFailureAt: string | null;
  lastFailureMessage: string | null;
  lastSuccessAt: string | null;
}

/** Null for a target that has never run yet - "healthy, just untried"
 * and "healthy, proven" are different things a Storage/Backups page
 * should be able to tell apart. */
export function getBackupHealth(target: string): BackupTargetHealth | null {
  const row = db.select().from(backupHealth).where(eq(backupHealth.id, target)).get();
  if (!row) return null;
  return {
    consecutiveFailures: row.consecutiveFailures,
    lastFailureAt: row.lastFailureAt,
    lastFailureMessage: row.lastFailureMessage,
    lastSuccessAt: row.lastSuccessAt,
  };
}

function recordBackupSuccess(target: string): void {
  const now = new Date().toISOString();
  db.insert(backupHealth)
    .values({ id: target, consecutiveFailures: 0, lastFailureAt: null, lastFailureMessage: null, lastSuccessAt: now })
    .onConflictDoUpdate({ target: backupHealth.id, set: { consecutiveFailures: 0, lastSuccessAt: now } })
    .run();
  resolveIssue("backup", target);
}

async function recordBackupFailure(target: string, message: string): Promise<void> {
  const now = new Date().toISOString();
  const existing = db.select().from(backupHealth).where(eq(backupHealth.id, target)).get();
  const consecutiveFailures = (existing?.consecutiveFailures ?? 0) + 1;
  db.insert(backupHealth)
    .values({ id: target, consecutiveFailures, lastFailureAt: now, lastFailureMessage: message, lastSuccessAt: existing?.lastSuccessAt ?? null })
    .onConflictDoUpdate({ target: backupHealth.id, set: { consecutiveFailures, lastFailureAt: now, lastFailureMessage: message } })
    .run();
  await raiseIssue({
    source: "backup",
    key: target,
    severity: consecutiveFailures >= 2 ? "error" : "warning",
    title: `Backups to ${target} are failing`,
    detail: message,
  });
  if (consecutiveFailures >= 2) {
    await trigger("backups.target_failing", { target, count: String(consecutiveFailures), message });
  }
}

/** Mirrors newly-kept backups onto the configured `smb` target and
 * removes copies there that local retention no longer keeps - the
 * target that decides WHAT survives is always `local` (this hub is
 * never an SMB client and cannot run its own retention math against a
 * share it can only read/write as a plain directory); `smb` just
 * mirrors that decision. A mirror failure never throws past this
 * function: a missing/unmounted share is exactly the kind of thing
 * recordBackupFailure()'s Repairs item and (after a second miss)
 * notification exist to surface, not something that should also fail
 * the local backup that already succeeded. */
function mirrorToSmbTarget(): void {
  const target = getSmbTarget();
  if (!target || !target.enabled) return;
  try {
    const kept = new Set(listBackups().map((b) => b.filename));
    for (const filename of kept) {
      const destPath = join(target.path, filename);
      if (!existsSync(destPath)) copyFileSync(join(backupDir, filename), destPath);
    }
    for (const f of readdirSync(target.path)) {
      if (f.endsWith(FILE_SUFFIX) && !kept.has(f)) unlinkSync(join(target.path, f));
    }
    mirrorClassFiles(backupDir, target.path, kept);
    recordBackupSuccess("smb");
  } catch (err) {
    void recordBackupFailure("smb", err instanceof Error ? err.message : String(err));
  }
}

/** The one entry point both the scheduled daily job and the manual "run
 * now" route call: a real local backup, retention, and (if configured) a
 * best-effort mirror to the `smb` target, with health tracking on both.
 * A `local` failure is fatal (thrown, same as runBackup() alone always
 * was) since there is no backup at all to mirror or retain in that case;
 * an `smb` failure never is, per mirrorToSmbTarget()'s own reasoning.
 *
 * `prune: false` is for the "before every update and restore" extra
 * backup point (routes/backups.ts's restoreRoute): pruneBackups()'s own
 * retention math is about THIS backup's own age relative to the ones
 * already kept, with no idea that one of those existing files is the
 * very backup an admin is about to restore FROM - a fresh backup taken
 * in the same tick as an older one already occupying that day's/week's/
 * month's retention slot can otherwise evict the older one before
 * stageRestore() ever gets to read it (caught by a test doing exactly
 * that). Skipping prune here only defers it, since the next real
 * scheduled run still catches up normally. */
export async function runBackupAndMirror(opts: { prune?: boolean } = {}): Promise<BackupInfo> {
  // DATA-LOCATION-02d: while the backups folder moves, no backup starts (and
  // none is recorded as failed): it runs on the new folder next time.
  if (isMoving("backups")) throw new ClassUnavailableError("backups", backupDir, true);
  const prune = opts.prune ?? true;
  let info: BackupInfo;
  try {
    info = await runBackup();
  } catch (err) {
    await recordBackupFailure("local", err instanceof Error ? err.message : String(err));
    await evaluateBackupFreshness();
    throw err;
  }
  recordBackupSuccess("local");
  if (prune) pruneBackups();
  mirrorToSmbTarget();
  await evaluateBackupFreshness();
  return info;
}

/** True while a backup is being written (a backups move waits for it). */
export function backupInProgress(): boolean {
  return backupsRunning > 0;
}

// Restore lives in lib/restoreStaging.ts (it must not import the live
// database handle; see that file's header). Re-exported here so callers
// still find the whole backup story in one place.
export {
  stageRestore,
  pendingRestore,
  cancelPendingRestore,
  applyPendingRestore,
  type PendingRestore,
} from "@/lib/restoreStaging";
