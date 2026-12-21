import { getBackupHealth } from "@/lib/backup";
import { getSmbTarget } from "@/lib/backupTargets";

export const BACKUP_STALE_HOURS = 36;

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
