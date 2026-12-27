import { mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Database } from "bun:sqlite";
import { db } from "@/db";
import { backupHealth, scheduledJobs } from "@/db/schema";
import { eq } from "drizzle-orm";
import { listBackups, restoreBackup } from "@/lib/backup";
import { verifyRestorable } from "@/lib/restoreStaging";
import { raiseIssue, resolveIssue } from "@/lib/issues";
import { withTimeout } from "@maipai/core/src/withTimeout";

// SAFE-03: the weekly restore check. It restores the newest local backup into a throwaway
// folder, opens the database, and looks at the schema chain and the core tables, then deletes
// the folder. It only ever reads backups and writes under the system temp folder; the live data
// directory is never opened for writing and nothing is staged, so it cannot start a restore.
// The full boot-a-second-hub drill stays in scripts/restore-drill.sh (run by hand).

export const RESTORE_CHECK_JOB = "backup.restore_check";
/** The result row in `backup_health` (no new table): lastSuccessAt, lastFailureAt, and a JSON body in lastFailureMessage. */
export const RESTORE_CHECK_ROW = "restore_check";
const ISSUE_KEY = "restore_check";
/** A check that has not passed for this many days is shown to an admin. */
export const RESTORE_CHECK_STALE_DAYS = 14;
const BUDGET_MS = 5 * 60_000;
const CORE_TABLES = ["people", "conversations", "memory_records"] as const;

export interface RestoreCheckResult { at: string; backup: string | null; ok: boolean; reason: string }
export type RestoreCheckInspector = (backupFilename: string, tempDir: string) => Promise<void>;

/** Restores into `tempDir` and throws one plain sentence when anything looks wrong. */
export const inspectNewestBackup: RestoreCheckInspector = async (filename, tempDir) => {
  const path = join(tempDir, "hub.db");
  await restoreBackup(filename, path);
  // Opens it, reads the data version, and refuses a file from a newer build or one with nobody in it.
  verifyRestorable(path);
  const probe = new Database(path, { readonly: true });
  try {
    // quick_check is synchronous and reads the whole file: on a very large database it would freeze the hub for minutes, so it only runs below 1 GiB.
    const quick = statSync(path).size > 1024 ** 3 ? { quick_check: "ok" } : probe.query("PRAGMA quick_check(1)").get() as { quick_check: string } | undefined;
    if (quick?.quick_check !== "ok") throw new Error("The backup opened but the database inside it is damaged.");
    const chain = probe.query("SELECT COUNT(*) AS n FROM __drizzle_migrations").get() as { n: number } | undefined;
    if (!chain || chain.n < 1) throw new Error("The backup has no record of its database upgrades.");
    for (const table of CORE_TABLES) {
      const row = probe.query(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number } | undefined;
      if (!row || !Number.isFinite(row.n)) throw new Error(`The backup is missing its ${table.replace("_", " ")} table.`);
    }
  } finally { probe.close(); }
};

function record(result: RestoreCheckResult): void {
  const body = JSON.stringify({ backup: result.backup, ok: result.ok, reason: result.reason });
  const existing = db.select().from(backupHealth).where(eq(backupHealth.id, RESTORE_CHECK_ROW)).get();
  const failures = result.ok ? 0 : (existing?.consecutiveFailures ?? 0) + 1;
  db.insert(backupHealth)
    .values({ id: RESTORE_CHECK_ROW, consecutiveFailures: failures, lastFailureAt: result.ok ? null : result.at, lastFailureMessage: body, lastSuccessAt: result.ok ? result.at : null })
    .onConflictDoUpdate({ target: backupHealth.id, set: result.ok
      ? { consecutiveFailures: 0, lastFailureAt: null, lastFailureMessage: body, lastSuccessAt: result.at }
      : { consecutiveFailures: failures, lastFailureAt: result.at, lastFailureMessage: body } })
    .run();
}

/** The last result, or null when the check has never run. */
export function getRestoreCheck(): RestoreCheckResult | null {
  const row = db.select().from(backupHealth).where(eq(backupHealth.id, RESTORE_CHECK_ROW)).get();
  if (!row) return null;
  let body: { backup?: unknown; ok?: unknown; reason?: unknown } = {};
  try { body = JSON.parse(row.lastFailureMessage ?? "{}") as typeof body; } catch { /* a damaged note reads as no detail */ }
  const ok = body.ok === true;
  return { at: (ok ? row.lastSuccessAt : row.lastFailureAt) ?? row.lastSuccessAt ?? row.lastFailureAt ?? new Date(0).toISOString(), backup: typeof body.backup === "string" ? body.backup : null, ok, reason: typeof body.reason === "string" ? body.reason : "" };
}

/** What an admin should be told, or null: the last check failed, or none has passed for 14 days while a backup exists. */
export function restoreCheckConcern(now = new Date()): { kind: "failed"; reason: string } | { kind: "stale"; days: number | null } | null {
  const last = getRestoreCheck();
  if (last && !last.ok) return { kind: "failed", reason: last.reason };
  if (listBackups().length === 0) return null;
  if (!last) {
    // Never run: give the first weekly run its full window, counted from when the job was first scheduled.
    const job = db.select({ createdAt: scheduledJobs.createdAt }).from(scheduledJobs).where(eq(scheduledJobs.job, RESTORE_CHECK_JOB)).get();
    const since = job ? Date.parse(job.createdAt) : NaN;
    return Number.isFinite(since) && now.getTime() - since >= RESTORE_CHECK_STALE_DAYS * 86_400_000 ? { kind: "stale", days: null } : null;
  }
  const days = Math.floor((now.getTime() - Date.parse(last.at)) / 86_400_000);
  return days >= RESTORE_CHECK_STALE_DAYS ? { kind: "stale", days } : null;
}

/** Runs one check and records it. Never throws: a broken check is recorded as failed and the hub carries on. */
export async function runRestoreCheck(inspect: RestoreCheckInspector = inspectNewestBackup): Promise<RestoreCheckResult | null> {
  let backup: string | null = null;
  let tempDir: string | null = null;
  let result: RestoreCheckResult;
  try {
    const newest = listBackups()[0];
    if (!newest) return null; // Nothing to check; the "No backups yet" item already says so.
    backup = newest.filename;
    tempDir = mkdtempSync(join(tmpdir(), "maipai-restore-check-"));
    await withTimeout(inspect(backup, tempDir), BUDGET_MS, () => new Error("The check took too long and was stopped."));
    result = { at: new Date().toISOString(), backup, ok: true, reason: "Passed" };
  } catch (error) {
    const raw = error instanceof Error ? error.message : "";
    // One plain sentence for a person: a message with a file path in it becomes a generic one.
    const reason = raw && !/[\\/]/.test(raw) ? raw : "The newest backup could not be read back.";
    console.error(`[restore-check] failed: ${reason}`);
    result = { at: new Date().toISOString(), backup, ok: false, reason };
  } finally {
    if (tempDir) { try { rmSync(tempDir, { recursive: true, force: true }); } catch { /* a leftover temp folder is the system's to clean */ } }
  }
  try {
    record(result);
    if (result.ok) resolveIssue("backup", ISSUE_KEY);
    else await raiseIssue({ source: "backup", key: ISSUE_KEY, severity: "warning", title: "The last restore check failed", detail: `${result.reason} Run a backup now, then check again from Settings, System, Storage and backups.` });
  } catch (error) { console.error(`[restore-check] could not record the result: ${error instanceof Error ? error.message : String(error)}`); }
  return result;
}
