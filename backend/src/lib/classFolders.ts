// DATA-LOCATION-01d: the one way a folder is made. Inside a data class whose
// folder the location record chose, the class folder itself must already be
// there with its marker: a missing one means its drive is not connected, and
// creating it would start a second, empty copy on the boot disk. Everywhere
// else this is mkdir.
import { existsSync, mkdirSync, type MakeDirectoryOptions } from "node:fs";
import { mkdir } from "node:fs/promises";
import { join, resolve, sep } from "node:path";
import { DATA_CLASSES } from "./dataClasses";
import { classDir, classSource } from "./paths";

export class ClassUnavailableError extends Error {
  readonly code = "class-unavailable";
  constructor(readonly classId: string, readonly folder: string) {
    super(`MaiPai can't find the folder for ${classId} at ${folder}. Reconnect the drive that holds it, then try again.`);
    this.name = "ClassUnavailableError";
  }
}

/** Throws when `path` sits in a recorded class folder that is not there. The
 * deepest class wins, since most class folders sit inside the records one. */
export function assertClassFolder(path: string): void {
  const target = resolve(path);
  let found: { id: string; folder: string } | null = null;
  for (const cls of DATA_CLASSES) {
    const folder = resolve(classDir(cls.id));
    if (target !== folder && !target.startsWith(folder + sep)) continue;
    if (!found || folder.length > found.folder.length) found = { id: cls.id, folder };
  }
  if (!found || classSource(found.id) !== "record") return;
  if (!existsSync(join(found.folder, "maipai-folder.json"))) throw new ClassUnavailableError(found.id, found.folder);
}

export function makeDir(path: string, options?: MakeDirectoryOptions): void {
  assertClassFolder(path);
  mkdirSync(path, options);
}

export async function makeDirAsync(path: string, options?: MakeDirectoryOptions): Promise<void> {
  assertClassFolder(path);
  await mkdir(path, options);
}
