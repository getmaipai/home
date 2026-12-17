// DATA-LOCATION-01e: the running hub's own watch over its data classes. The
// boot guard only sees the folders once, at boot; a drive unplugged an hour
// later is invisible until the next restart. This re-reads the same list the
// guard reads (lib/holdMode.ts's missingClasses()) on a timer and keeps one
// Repairs row per class under a single source, so a person sees "the models
// folder is gone" once, and sees it clear once the drive is back.
import { HOLD_RESTART_CODE, missingClasses, type MissingClass } from "@/lib/holdMode";
import { DATA_CLASSES } from "@/lib/dataClasses";
import { raiseIssue, resolveIssue } from "@/lib/issues";
import { isMoving } from "@/lib/moveUsers";
import type { BootLocations } from "@/lib/dataRecord";

/** One source for every class this watch reports on: lib/issues.ts keys a
 * row by (source, key), so the class id is the key. */
export const STORAGE_CLASS_ISSUE_SOURCE = "storage.class_missing";

/** The classes whose loss stops real work outright, so they read as an
 * error. Everything else still runs, degraded, and reads as a warning. */
const ERROR_SEVERITY_CLASSES = new Set(["people-files", "cloned-voices", "projects", "packages", "backups"]);

export interface StorageWatchDeps {
  /** Every recorded class whose folder is not the recorded one right now. */
  missing: () => MissingClass[];
  /** The service manager's restart ask, the same one the boot guard uses. */
  exit: (code: number) => void;
}

/** One pass: a holding class asks for the restart, every other missing class
 * gets a Repairs row, and every class that is back has its row cleared. */
export async function checkStorageOnce(deps: StorageWatchDeps): Promise<void> {
  const missing = deps.missing();
  if (missing.some((entry) => entry.holds)) {
    deps.exit(HOLD_RESTART_CODE);
    return;
  }
  // Several classes on one missing disk send one notification.
  const notified = new Set<string>();
  for (const entry of missing) {
    const disk = entry.label ?? entry.path.split(/[\\/]/).slice(0, 3).join("/");
    const isError = ERROR_SEVERITY_CLASSES.has(entry.id);
    const quiet = isError && notified.has(disk);
    if (isError) notified.add(disk);
    const place = entry.label ? `on the drive "${entry.label}"` : `at ${entry.path}`;
    await raiseIssue({
      source: STORAGE_CLASS_ISSUE_SOURCE,
      key: entry.id,
      severity: isError ? "error" : "warning",
      suppressNotification: quiet,
      title: "MaiPai can't find its storage drive",
      detail: `${entry.title} is not there ${place}. Plug the drive in and MaiPai picks the folder up again on its own.`,
    });
  }
  // A routine recheck clears what came back. The notification is suppressed:
  // the raise above already carried the news, and a flapping drive would
  // otherwise notify twice per swing.
  const stillMissing = new Set(missing.map((entry) => entry.id));
  for (const cls of DATA_CLASSES) {
    if (stillMissing.has(cls.id)) continue;
    resolveIssue(STORAGE_CLASS_ISSUE_SOURCE, cls.id, { suppressNotification: true });
  }
}

/** Checks now and then every `intervalMs`. Does nothing at all for a hub with
 * no location record yet (an install still in its wizard has no recorded
 * folders to compare against). */
export function startStorageWatch(locations: BootLocations, intervalMs = 30_000): void {
  if (!locations.record) return;
  // A class an online move has paused is between folders on purpose
  // (DATA-LOCATION-02d): it is not missing.
  const deps: StorageWatchDeps = { missing: () => missingClasses(locations).filter((entry) => !isMoving(entry.id)), exit: (code) => process.exit(code) };
  void checkStorageOnce(deps).catch((err: unknown) => console.warn("could not check the storage folders:", err));
  const timer = setInterval(() => {
    void checkStorageOnce(deps).catch((err: unknown) => console.warn("could not check the storage folders:", err));
  }, intervalMs);
  (timer as { unref?: () => void }).unref?.();
}