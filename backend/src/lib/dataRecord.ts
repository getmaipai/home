// DATA-LOCATION-01a (docs/dev.md "DATA-LOCATION" section (a)): where each
// data class is at boot. MAIPAI_DATA_DIR, then the location record when this
// checkout owns it, then <repoRoot>/data. Also the boot's marker check and
// the one-time adoption of an existing household. This file imports nothing
// from lib/paths.ts: paths.ts imports this.
import { Database } from "bun:sqlite";
import { existsSync, lstatSync, mkdirSync, statSync } from "node:fs";
import { isAbsolute, join, relative, resolve } from "node:path";
import {
  checkFolderMarker,
  classGeneration,
  dataDirFromEnv,
  dataLocationPath,
  isRecordOwnedBy,
  readDataLocation,
  readFolderMarker,
  resolveClassLocation,
  writeDataLocation,
  writeFolderMarker,
  type ClassPathSource,
  type DataFolder,
  type DataLocation,
} from "@maipai/core/src/dataLocation";
import { DATA_CLASSES, dataClassById } from "./dataClasses";

const LIBRARY_KEY = "reference.library_dir";

export interface BootLocations {
  env: Record<string, string | undefined>;
  repoRoot: string;
  defaultRoot: string;
  envDataDir?: string;
  recordPath: string;
  /** The record, only when this checkout owns it. */
  record: DataLocation | null;
  /** Another install's root, when the record on this account is theirs. */
  foreignRoot?: string;
  /** The old library setting's folder while its drive is away (adoption waits). */
  pendingLibrary?: string;
  /** Why the record could not be used; the boot guard refuses to start. */
  error?: string;
}

/** Reads only: creates and writes nothing. */
export function resolveLocations(input: { env: Record<string, string | undefined>; repoRoot: string }): BootLocations {
  const { env, repoRoot } = input;
  const envValue = dataDirFromEnv(env);
  const locations: BootLocations = {
    env,
    repoRoot,
    defaultRoot: join(repoRoot, "data"),
    envDataDir: envValue ? resolve(envValue) : undefined,
    recordPath: dataLocationPath("home", { env }),
    record: null,
  };
  if (locations.envDataDir) return locations;
  try {
    const record = readDataLocation(locations.recordPath);
    if (record && isRecordOwnedBy(record, repoRoot)) locations.record = record;
    else if (record) locations.foreignRoot = record.productRoot;
  } catch (err) {
    locations.error = err instanceof Error ? err.message : String(err);
  }
  return locations;
}

export function locateClass(locations: BootLocations, id: string): { path: string; source: ClassPathSource } {
  const decl = dataClassById(id);
  const backupOverride = locations.env.MAIPAI_BACKUP_DIR;
  if (id === "backups" && backupOverride !== undefined) return { path: backupOverride, source: "env" };
  // With no record, received-backups stays the sibling of wherever backups is.
  if (id === "received-backups" && !locations.record) {
    const backups = locateClass(locations, "backups");
    return { path: resolve(backups.path, "..", ...decl.default.subpath.split("/")), source: backups.source };
  }
  if (id === "reference" && locations.pendingLibrary) return { path: locations.pendingLibrary, source: "record" };
  return resolveClassLocation(decl, locations);
}

const unavailable = new Map<string, string>();

/** Classes this boot's check refused, with the reason. */
export function unavailableClasses(): ReadonlyMap<string, string> {
  return unavailable;
}

function isDirectory(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

function markerOrNull(folder: string): DataFolder | null {
  try {
    return readFolderMarker(folder);
  } catch {
    return null;
  }
}

/** The reason this folder may not be used, or null. A class found through the
 * record must exist and carry its own marker; any other only must not be
 * retired. */
function folderRefusal(locations: BootLocations, id: string, path: string, source: ClassPathSource): string | null {
  if (source === "record" && locations.record) {
    const check = checkFolderMarker(path, {
      class: id,
      householdFolderId: locations.record.householdFolderId,
      generation: classGeneration(locations.record, id),
    });
    return check.ok ? null : check.reason;
  }
  try {
    return readFolderMarker(path)?.retired ? "retired" : null;
  } catch {
    return "unreadable";
  }
}

/** Checks every class. Returns a plain message when the hub must not start
 * (`records` or `keys`); other refused classes are remembered and logged.
 * Creates nothing. */
export function checkClasses(locations: BootLocations): string | null {
  unavailable.clear();
  for (const cls of DATA_CLASSES) {
    const { path, source } = locateClass(locations, cls.id);
    const reason = folderRefusal(locations, cls.id, path, source);
    if (!reason) continue;
    if (cls.whenMissing === "hold") {
      return (
        `Refusing to start: the folder for ${cls.title.toLowerCase()} at ${path} cannot be used (${reason}). ` +
        `Nothing was created or changed. Reconnect the drive that holds it, or put the folder back, then start MaiPai again.`
      );
    }
    unavailable.set(cls.id, reason);
    console.warn(`[warn] data class ${cls.id} is unavailable: ${path} (${reason}). The folder was not created.`);
  }
  return null;
}

// A ULID: the record and the markers require that shape.
function newHouseholdId(): string {
  const alphabet = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
  let time = Date.now();
  let head = "";
  for (let i = 0; i < 10; i++) {
    head = alphabet[time % 32] + head;
    time = Math.floor(time / 32);
  }
  return head + Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => alphabet[b % 32]).join("");
}

function mark(folder: string, id: string, householdFolderId: string): boolean {
  try {
    writeFolderMarker(folder, { product: "home", class: id, householdFolderId, generation: 1 });
    return true;
  } catch (err) {
    console.warn(`[warn] could not write the folder marker for ${id} in ${folder}: ${err instanceof Error ? err.message : String(err)}`);
    return false;
  }
}

/** Sets up a class's default folder, only where nothing is there at all (a
 * link to an unplugged drive is left alone), and marks it. */
function initFolder(folder: string, id: string, householdFolderId: string): boolean {
  if (!lstatSync(folder, { throwIfNoEntry: false })) {
    try {
      mkdirSync(folder, { recursive: true, mode: id === "keys" ? 0o700 : undefined });
    } catch (err) {
      console.warn(`[warn] could not create the folder for ${id} at ${folder}: ${err instanceof Error ? err.message : String(err)}`);
      return false;
    }
  }
  if (!isDirectory(folder) || markerOrNull(folder)?.retired) return false;
  return mark(folder, id, householdFolderId);
}

/** A class the record has never listed is new in this release, not a missing
 * drive: set up its default folder once and list it. */
export function initNewClasses(locations: BootLocations): void {
  const record = locations.record;
  if (!record) return;
  // Only while the records folder itself is the right one.
  if (folderRefusal(locations, "records", locateClass(locations, "records").path, "record")) return;
  let changed = false;
  for (const cls of DATA_CLASSES) {
    if (record.classes[cls.id]) continue;
    if (!initFolder(locateClass(locations, cls.id).path, cls.id, record.householdFolderId)) continue;
    record.classes[cls.id] = { path: null, generation: 1 };
    changed = true;
  }
  if (changed) writeDataLocation(locations.recordPath, record, { knownClassIds: DATA_CLASSES.map((cls) => cls.id) });
}

/** Under MAIPAI_DATA_DIR: folders that exist and have no marker get one. The
 * record is neither read nor written. */
export function markEnvFolders(locations: BootLocations): void {
  if (!locations.envDataDir) return;
  const householdFolderId = markerOrNull(locateClass(locations, "records").path)?.householdFolderId ?? newHouseholdId();
  for (const cls of DATA_CLASSES) {
    const { path } = locateClass(locations, cls.id);
    if (!isDirectory(path) || existsSync(join(path, "maipai-folder.json"))) continue;
    mark(path, cls.id, householdFolderId);
  }
}

function withDatabase<T>(dbPath: string, run: (db: Database) => T): T | null {
  let db: Database | undefined;
  try {
    db = new Database(dbPath, { readwrite: true, create: false });
    return run(db);
  } catch (err) {
    console.warn(`[warn] could not read the old reference library setting: ${err instanceof Error ? err.message : String(err)}`);
    return null;
  } finally {
    db?.close();
  }
}

const isInside = (parent: string, child: string): boolean => {
  const rel = relative(parent, child);
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
};

/** The old `reference.library_dir` folder, when it can become the override. */
function adoptableLibrary(locations: BootLocations, dbPath: string): string | null {
  const stored = withDatabase(dbPath, (db) => {
    const row = db.query("SELECT value FROM settings_values WHERE scope = 'household' AND key = ?").get(LIBRARY_KEY) as { value: string } | null;
    return row ? (JSON.parse(row.value) as unknown) : null;
  });
  const value = typeof stored === "string" ? stored.trim() : "";
  if (!value) return null;
  const path = resolve(value);
  if (isAbsolute(value) && !existsSync(path)) {
    // The drive may only be unplugged: keep pointing at it, create nothing.
    locations.pendingLibrary = path;
    unavailable.set("reference", "missing");
    console.warn(`[warn] the reference library at ${value} is not there. Reconnect its drive, then restart MaiPai.`);
    return null;
  }
  const marker = isDirectory(path) ? markerOrNull(path) : null;
  const clashes = DATA_CLASSES.some((cls) => {
    if (cls.id === "reference") return false;
    const other = resolve(locateClass(locations, cls.id).path);
    if (other === path) return true;
    if (cls.id === "records") return isInside(path, other);
    return (cls.id === "backups" || cls.id === "received-backups") && isInside(other, path);
  });
  if (!isAbsolute(value) || !isDirectory(path) || clashes || (marker && (marker.class !== "reference" || marker.retired))) {
    console.warn(`[warn] the old reference library location ${value} was not adopted: it is missing or cannot be used. Home uses its own reference folder.`);
    return null;
  }
  return path;
}

/** Once, for a hub with `hub.db` on the default location and no record on
 * this account: markers, explicit backup overrides, then the record. */
export function adoptHousehold(locations: BootLocations): void {
  if (locations.envDataDir || locations.record || locations.foreignRoot !== undefined || locations.error) return;
  const records = locateClass(locations, "records").path;
  const dbPath = join(records, "hub.db");
  if (!existsSync(dbPath)) return;
  const householdFolderId = markerOrNull(records)?.householdFolderId ?? newHouseholdId();
  const classes: DataLocation["classes"] = {
    backups: { path: resolve(locateClass(locations, "backups").path), generation: 1 },
    "received-backups": { path: resolve(locateClass(locations, "received-backups").path), generation: 1 },
  };
  const library = adoptableLibrary(locations, dbPath);
  if (locations.pendingLibrary) return;
  if (library && library !== resolve(locateClass(locations, "reference").path)) classes.reference = { path: library, generation: 1 };
  // There is no record yet, so no disk can be missing: every class not used
  // yet gets its default folder now, or it would read as missing later.
  for (const cls of DATA_CLASSES) {
    const folder = classes[cls.id]?.path ?? locateClass(locations, cls.id).path;
    const ready = initFolder(folder, cls.id, householdFolderId);
    // Without these two marked, a record would hold every later boot.
    if (!ready && cls.whenMissing === "hold") return;
    classes[cls.id] ??= { path: null, generation: 1 };
  }
  const record: DataLocation = {
    schema: 2,
    productRoot: locations.repoRoot,
    householdFolderId,
    root: { path: locations.defaultRoot },
    classes,
    writtenAt: new Date().toISOString(),
    writtenBy: "adopt",
    move: null,
  };
  try {
    writeDataLocation(locations.recordPath, record, { knownClassIds: DATA_CLASSES.map((cls) => cls.id) });
  } catch (err) {
    console.warn(`[warn] could not write the data location record: ${err instanceof Error ? err.message : String(err)}`);
    return;
  }
  locations.record = record;
  if (library) {
    withDatabase(dbPath, (db) => db.query("DELETE FROM settings_values WHERE scope = 'household' AND key = ?").run(LIBRARY_KEY));
  }
}
