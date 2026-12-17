// DATA-LOCATION-03a: describe before delete (docs/dev.md, "Describe before
// delete"). One function answers "what does this folder hold" for any folder
// that looks like MaiPai data, with or without a marker: every class marker at
// its top or in its subfolders, whether each is retired, sizes, the newest
// file's time, top-level names that are not part of the current layout, and,
// when it holds a hub.db, opened read-only: the counts of people, memories,
// conversations and prints with each table's newest row time.
//
// Read-only by contract: nothing here creates, writes, renames or deletes
// anything, so a describe can run against an old copy right before that copy
// is deleted.
import { existsSync, readdirSync, statSync, type Dirent } from "node:fs";
import { join } from "node:path";
import { Database } from "bun:sqlite";
import { readFolderMarker } from "@maipai/core/src/dataLocation";
import type { DataFolder } from "@maipai/core/src/dataLocation";
import { DATA_CLASSES } from "./dataClasses";

/** How deep below the described folder subfolders are still scanned for
 * markers. Three levels covers every default class layout Home declares
 * (`voice/cloned`, `vision/models`, `packages/<id>/state`). */
const MARKER_DEPTH = 3;

/** Names that sit beside hub.db inside the records folder and belong to no
 * class of their own. Everything else at the top level is checked against the
 * class defaults' first segment. */
const RECORDS_SIDECAR_NAMES = ["hub.lock", "device-id6.txt", "maipai-folder.json", "factory-reset-pending.json"];

/** The marker of one folder, or why it could not be read. A marker that fails
 * to parse is reported here, never thrown: a describe runs against folders
 * another install wrote, and one bad file must not hide the rest. */
export interface MarkerDescription {
  /** Absolute path of the folder the marker was read from. */
  path: string;
  /** Depth below the described folder: 0 is the folder itself. */
  depth: number;
  /** The parsed marker, or null when the folder carries none. */
  marker: DataFolder | null;
  /** Set when reading or parsing the marker failed. */
  error?: string;
}

/** A marked class whose declaration says it holds something sensitive. */
export interface SensitiveClassDescription {
  id: string;
  title: string;
  sensitive: "personal" | "biometric" | "keys";
}

/** One table's live-row count and the newest row's time. A table the database
 * does not have reports a count of 0 and no time. */
export interface TableDescription {
  table: string;
  count: number;
  newestAt: string | null;
}

export interface DatabaseDescription {
  file: string;
  householdName: string | null;
  tables: TableDescription[];
}

export interface FolderDescription {
  path: string;
  markers: MarkerDescription[];
  totalBytes: number;
  fileCount: number;
  /** Epoch milliseconds of the newest file, or null when there are none. */
  newestMtime: number | null;
  sensitive: SensitiveClassDescription[];
  /** Top-level names that are neither a class default's first segment nor one
   * of the records sidecar names. */
  unknown: string[];
  database: DatabaseDescription | { error: string } | null;
}

/** Every regular file under `dir`, links not followed. Kept here on purpose:
 * lib/storage.ts's walker lives beside an import of the household database,
 * and a describe must never open (or create) one. */
function walkFiles(dir: string, onFile: (path: string) => void): void {
  let entries: Dirent[];
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) walkFiles(path, onFile);
    else if (entry.isFile()) onFile(path);
  }
}

/** Every directory at or below `root`, up to `depth` levels down, nearest
 * first. Symlinks are not followed: `readdirSync` with file types reports a
 * symlink as neither directory nor file, so a link into another volume cannot
 * pull a second copy of the tree into one describe. */
function directoriesDownTo(root: string, depth: number): Array<{ path: string; depth: number }> {
  const found: Array<{ path: string; depth: number }> = [];
  const visit = (dir: string, level: number): void => {
    found.push({ path: dir, depth: level });
    if (level >= depth) return;
    let entries: Dirent[];
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      visit(join(dir, entry.name), level + 1);
    }
  };
  visit(root, 0);
  return found;
}

function markerFor(dir: string, depth: number): MarkerDescription {
  try {
    return { path: dir, depth, marker: readFolderMarker(dir) };
  } catch (err) {
    return { path: dir, depth, marker: null, error: err instanceof Error ? err.message : String(err) };
  }
}

/** The first segment of every class default subpath, the names a top-level
 * folder may carry and still be part of the current layout. A class whose
 * subpath is empty lives in the root itself and adds no name. */
function classFirstSegments(): Set<string> {
  const segments = new Set<string>();
  for (const cls of DATA_CLASSES) {
    const first = cls.default.subpath.split("/")[0];
    if (first) segments.add(first);
  }
  return segments;
}

function tableExists(sqlite: Database, table: string): boolean {
  const row = sqlite.query("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?").get(table) as { name?: string } | null;
  return Boolean(row?.name);
}

function columnNames(sqlite: Database, table: string): Set<string> {
  const columns = new Set<string>();
  for (const row of sqlite.query(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>) columns.add(row.name);
  return columns;
}

/** Live rows of one table: `deleted_at IS NULL` where the table has that
 * column, every row where it does not. The newest time comes from
 * `created_at` when the table has it, else `updated_at`. */
function describeTable(sqlite: Database, table: string): TableDescription {
  if (!tableExists(sqlite, table)) return { table, count: 0, newestAt: null };
  const columns = columnNames(sqlite, table);
  const live = columns.has("deleted_at") ? "deleted_at IS NULL" : "1 = 1";
  const stamp = columns.has("created_at") ? "created_at" : columns.has("updated_at") ? "updated_at" : null;
  const counted = sqlite.query(`SELECT COUNT(*) AS n FROM ${table} WHERE ${live}`).get() as { n?: number } | null;
  const newest = stamp
    ? (sqlite.query(`SELECT MAX(${stamp}) AS t FROM ${table} WHERE ${live}`).get() as { t?: string | null } | null)
    : null;
  return { table, count: Number(counted?.n ?? 0), newestAt: newest?.t ?? null };
}

function describeDatabase(file: string): DatabaseDescription | { error: string } {
  let sqlite: Database;
  try {
    sqlite = new Database(file, { readonly: true });
  } catch (err) {
    return { error: err instanceof Error ? err.message : String(err) };
  }
  // A file that opens but is not a database fails on the first query, so the
  // whole read is one guarded block: the failure becomes `error`, never a throw.
  try {
    const tables = ["people", "memory_records", "conversations", "biometric_prints"];
    const descriptions = tables.map((table) => describeTable(sqlite, table));
    let householdName: string | null = null;
    if (tableExists(sqlite, "hub_identity")) {
      const row = sqlite.query("SELECT name FROM hub_identity ORDER BY id LIMIT 1").get() as { name?: string } | null;
      householdName = row?.name ?? null;
    }
    return { file, householdName, tables: descriptions };
  } catch (err) {
    return { error: err instanceof Error ? err.message : String(err) };
  } finally {
    try {
      sqlite.close();
    } catch {
      /* a handle on a corrupt file may already be gone */
    }
  }
}

/** What one folder holds. Never throws for a missing folder, a bad marker or a
 * corrupt database: each of those is reported in the result. */
export function describeFolder(path: string): FolderDescription {
  const exists = existsSync(path);
  const markers = exists ? directoriesDownTo(path, MARKER_DEPTH).map(({ path: dir, depth }) => markerFor(dir, depth)) : [];

  let totalBytes = 0;
  let fileCount = 0;
  let newestMtime: number | null = null;
  if (exists) {
    walkFiles(path, (file) => {
      let size = 0;
      let mtime: number | null = null;
      try {
        const stats = statSync(file);
        size = stats.size;
        mtime = stats.mtimeMs;
      } catch {
        /* a file removed between the walk and the stat counts as zero bytes */
      }
      totalBytes += size;
      fileCount += 1;
      if (mtime !== null && (newestMtime === null || mtime > newestMtime)) newestMtime = mtime;
    });
  }

  const sensitive: SensitiveClassDescription[] = [];
  const seenSensitive = new Set<string>();
  for (const entry of markers) {
    const classId = entry.marker?.class;
    if (!classId || seenSensitive.has(classId)) continue;
    const cls = DATA_CLASSES.find((candidate) => candidate.id === classId);
    if (!cls || cls.sensitive === "none") continue;
    seenSensitive.add(classId);
    sensitive.push({ id: cls.id, title: cls.title, sensitive: cls.sensitive });
  }

  const known = classFirstSegments();
  const unknown: string[] = [];
  if (exists) {
    let names: string[] = [];
    try {
      names = readdirSync(path);
    } catch {
      names = [];
    }
    for (const name of names.sort()) {
      if (known.has(name)) continue;
      if (RECORDS_SIDECAR_NAMES.includes(name)) continue;
      if (name.startsWith("hub.db")) continue;
      unknown.push(name);
    }
  }

  const databaseFile = exists ? join(path, "hub.db") : null;
  const database = databaseFile && existsSync(databaseFile) ? describeDatabase(databaseFile) : null;

  return { path, markers, totalBytes, fileCount, newestMtime, sensitive, unknown, database };
}