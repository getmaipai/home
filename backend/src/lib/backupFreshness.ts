import { getBackupHealth } from "@/lib/backup";
import { getSmbTarget } from "@/lib/backupTargets";
import { raiseIssue, resolveIssue } from "@/lib/issues";
import { getSetupState } from "@/lib/setupState";

export const BACKUP_STALE_HOURS = 36;
/** The Settings overview card waits this long before it calls the newest off-machine backup overdue. */
export const BACKUP_OVERDUE_DAYS = 7;

/** What the Settings overview card shows: null when nothing is wrong or setup is not finished. */
export function backupCardState(now = new Date()): { state: "none" } | { state: "overdue"; days: number } | null {
  if (!getSetupState().steps.some((step) => step.id === "done" && step.status === "done")) return null;
  const freshness = currentBackupFreshness(now);
  if (freshness.state === "none") return { state: "none" };
  const days = Math.floor((freshness.hoursSince ?? 0) / 24);
  return days >= BACKUP_OVERDUE_DAYS ? { state: "overdue", days } : null;
}

export function backupFreshness(input: {
  targets: Array<{ id: string; lastSuccessAt: string | null }>;
  now: Date;
}): { state: "none" | "stale" | "ok"; newestAt: string | null; hoursSince: number | null } {
  const successes = input.targets
    .filter((target) => target.id !== "local" && target.lastSuccessAt !== null)
    .map((target) => ({ at: target.lastSuccessAt!, time: Date.parse(target.lastSuccessAt!) }))
    .filter((success) => Number.isFinite(success.time));
  if (successes.length === 0) return { state: "none", newestAt: null, hoursSince: null };

  const newest = successes.reduce((latest, success) => success.time > latest.time ? success : latest);
  const hoursSince = Math.floor((input.now.getTime() - newest.time) / (60 * 60 * 1000));
  return { state: hoursSince > BACKUP_STALE_HOURS ? "stale" : "ok", newestAt: newest.at, hoursSince };
}

export function currentBackupFreshness(now = new Date()) {
  const smb = getSmbTarget();
  const targets = smb?.enabled ? [{ id: "smb", lastSuccessAt: getBackupHealth("smb")?.lastSuccessAt ?? null }] : [];
  return backupFreshness({ targets, now });
}

const FRESHNESS_KEY = "freshness";
const BACKUP_NEXT_STEP = "Set up a backup to another computer or drive in Settings, System, Storage and backups.";

/** Keeps one Repairs warning up to date once setup is complete. */
export async function evaluateBackupFreshness(now = new Date()): Promise<void> {
  const state = getSetupState();
  if (!state.steps.some((step) => step.id === "done" && step.status === "done")) return;
  const freshness = currentBackupFreshness(now);
  if (freshness.state === "ok") {
    await resolveIssue("backup", FRESHNESS_KEY);
    return;
  }
  const title = freshness.state === "none"
    ? "Your backups are only on this computer"
    : `Your newest backup on another computer is ${Math.round(freshness.hoursSince ?? 0)} hours old`;
  const detail = freshness.state === "none"
    ? `If this computer is lost, your people, chats and memories are lost too. ${BACKUP_NEXT_STEP}`
    : `Your newest backup is over 36 hours old. ${BACKUP_NEXT_STEP}`;
  await raiseIssue({ source: "backup", key: FRESHNESS_KEY, severity: "warning", title, detail });
}
