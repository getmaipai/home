// DATA-LOCATION-06: the backup's file set comes from the class list
// (lib/dataClasses.ts), per BACKUPS.md "Built from declarations".
//
// One backup is three things in the backups folder:
//   backup-<stamp>.db.enc        the database snapshot, the same format as
//                                every older backup (so old ones still restore
//                                and the restore drill reads it unchanged);
//   backup-<stamp>.manifest.enc  what this backup holds, per class, sealed
//                                with the household backup key;
//   objects/<ab>/<id>.enc        each class file, encrypted on its own with
//                                the backup key and shared between backups
//                                that hold the same content.
//
// Per class, by its declared `backup` mode:
//   hot, cold   every file is copied (cold is copied every time until a
//               slower cadence exists; no Home class declares it today);
//   library     every file is listed (path and size), not copied;
//   kit         never in the archive. `keys` holds the backup key itself and
//               the keys that open secrets and prints: putting them inside
//               would make the archive open itself. They belong in the
//               emergency kit;
//   exclude, none  left out.
// `records` is the database snapshot. `packages` waits for per-package
// backup modes (PKG-BACKUP-DECL-01): a package's state is often a live SQLite
// file that a plain copy can catch half-written.
//
// Shared objects keep nightly backups of a large people folder small: a file
// already stored under the same content is never written again. An object's
// name is a keyed hash, so the name alone never confirms that a known file
// is in the archive; the real paths are only inside the sealed manifest.
import { existsSync, lstatSync, readFileSync, readdirSync, renameSync, rmSync, statSync, unlinkSync, writeFileSync, copyFileSync } from "node:fs";
import { lstat, readdir } from "node:fs/promises";
import { dirname, join, relative, resolve, sep } from "node:path";
import { gunzipSync, gzipSync } from "node:zlib";
import { randomSuffix } from "@/lib/id";
import { DATA_CLASSES } from "@/lib/dataClasses";
import { classDir } from "@/lib/paths";
import { classFolderMissing, makeDir } from "@/lib/classFolders";
import { ARCHIVE_OVERHEAD, decryptBytes, encryptBytes, encryptFileHashed, objectIdFor } from "@/lib/backupCrypto";

export const DB_SUFFIX = ".db.enc";
export const MANIFEST_SUFFIX = ".manifest.enc";
export const OBJECTS_DIR = "objects";
const TMP_PREFIX = ".tmp-";
const MARKER_FILE = "maipai-folder.json";
/** Names MaiPai writes inside a class folder for its own bookkeeping (moves, restores): never backed up. */
const OWN_PREFIX = ".maipai-";
/** Classes whose `hot` declaration is not yet a plain folder copy, with why. */
const DEFERRED: Record<string, string> = {
  records: "",
  packages: "Package data waits for each package to declare its own backup mode.",
};

export interface ManifestFile {
  /** Path inside the class folder, "/"-separated. */
  p: string;
  /** Size in bytes. */
  n: number;
  /** Modified time, ms: lets the next backup skip hashing an unchanged file. */
  t: number;
  /** SHA-256 of the content. */
  h: string;
  /** The stored object's id. */
  o: string;
}

/** `incomplete`: copied, but some files could not be read (`skipped`). */
export type ClassState = "included" | "incomplete" | "missing" | "listed" | "kit" | "deferred";

export interface ManifestClass {
  id: string;
  mode: string;
  state: ClassState;
  /** The folder the backup read, or null when it read none. */
  path: string | null;
  bytes: number;
  files?: ManifestFile[];
  listed?: Array<{ p: string; n: number }>;
  /** Files that could not be read, with why. */
  skipped?: Array<{ p: string; reason: string }>;
  reason?: string;
}

export interface BackupManifest {
  format: 2;
  /** The database file this manifest belongs to. */
  backup: string;
  createdAt: string;
  classes: ManifestClass[];
}

/** Classes declared to be copied but never yet backed up, with why. */
export function neverBackedUpReason(classId: string): string | null {
  return classId !== "records" && classId in DEFERRED ? DEFERRED[classId]! : null;
}

/** Classes this backup meant to copy but could not copy whole. */
export function incompleteClasses(m: Pick<BackupManifest, "classes">): Array<{ classId: string; reason: string }> {
  return m.classes
    .filter((c) => c.state === "missing" || c.state === "incomplete")
    .map((c) => ({ classId: c.id, reason: c.reason ?? "Some files could not be read." }));
}

/** True when the stored object is there and has the size its plaintext needs.
 * Catches a truncated or partly copied object without reading it. */
export function objectIntact(dir: string, id: string, plainBytes: number): boolean {
  const st = statSync(objectPath(dir, id), { throwIfNoEntry: false });
  return st !== undefined && st.isFile() && st.size === plainBytes + ARCHIVE_OVERHEAD;
}

/** True when this backup holds the class whole and every stored file it names is intact. */
export function classIntact(dir: string, cls: ManifestClass): boolean {
  if (cls.state !== "included") return false;
  return (cls.files ?? []).every((f) => objectIntact(dir, f.o, f.n));
}

export function manifestNameFor(dbFilename: string): string {
  return dbFilename.slice(0, -DB_SUFFIX.length) + MANIFEST_SUFFIX;
}

export function objectPath(dir: string, id: string): string {
  return join(dir, OBJECTS_DIR, id.slice(0, 2), `${id}.enc`);
}

// ── Reading and writing the manifest ─────────────────────────────────────

export function writeManifest(dir: string, manifest: BackupManifest): void {
  const sealed = encryptBytes(gzipSync(Buffer.from(JSON.stringify(manifest))));
  const path = join(dir, manifestNameFor(manifest.backup));
  const tmp = join(dir, `${TMP_PREFIX}${randomSuffix(8)}`);
  writeFileSync(tmp, sealed, { mode: 0o600 });
  renameSync(tmp, path);
}

/** The manifest of one backup. Null for a backup made before manifests
 * existed (it holds the database only). Throws when the manifest exists but
 * is damaged, sealed with another key, or belongs to another backup. */
export function readManifest(dir: string, dbFilename: string): BackupManifest | null {
  const path = join(dir, manifestNameFor(dbFilename));
  if (!existsSync(path)) return null;
  const parsed = JSON.parse(gunzipSync(decryptBytes(readFileSync(path))).toString("utf8")) as BackupManifest;
  if (parsed.format !== 2 || parsed.backup !== dbFilename) throw new Error(`the manifest beside ${dbFilename} belongs to another backup`);
  return parsed;
}

function dbFilenames(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir).filter((f) => f.endsWith(DB_SUFFIX));
}

/** Readable manifests, newest first by the time recorded inside them. */
export function manifestsNewestFirst(dir: string): BackupManifest[] {
  const out: BackupManifest[] = [];
  for (const f of dbFilenames(dir)) {
    try {
      const m = readManifest(dir, f);
      if (m) out.push(m);
    } catch {
      // A damaged manifest proves nothing; it is skipped, never trusted.
    }
  }
  return out.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

/** The newest backup whose own manifest says it copied `classId` from
 * `folder` and was started after `afterIso`; null when there is none. Reads
 * the sealed manifest, never a file date. */
export function backupHolding(dir: string, classId: string, afterIso: string, folder: string): string | null {
  const after = Date.parse(afterIso);
  for (const m of manifestsNewestFirst(dir)) {
    if (Date.parse(m.createdAt) <= after) break;
    const entry = m.classes.find((c) => c.id === classId);
    // The name alone proves nothing: every stored file must be there whole.
    if (entry && entry.path !== null && resolve(entry.path) === resolve(folder) && classIntact(dir, entry)) return m.backup;
  }
  return null;
}

// ── Copying the class folders ────────────────────────────────────────────

type Cache = Map<string, { h: string; o: string }>;

function cacheFrom(previous: BackupManifest | null): Cache {
  const cache: Cache = new Map();
  for (const cls of previous?.classes ?? []) {
    for (const f of cls.files ?? []) cache.set(`${cls.id}\0${f.p}\0${f.n}\0${f.t}`, { h: f.h, o: f.o });
  }
  return cache;
}

function otherClassFolders(classId: string): Set<string> {
  return new Set(DATA_CLASSES.filter((c) => c.id !== classId).map((c) => resolve(classDir(c.id))));
}

/** Every regular file under `root`, depth first and sorted. Skips links,
 * MaiPai's own bookkeeping, the folder marker and any other class's folder
 * nested inside. A file that vanishes during the walk is skipped. */
type Walked = { path: string; rel: string; size: number; mtimeMs: number; unreadable?: string };

async function* walk(root: string, skipDirs: Set<string>, dir = root): AsyncGenerator<Walked> {
  let names: string[];
  try {
    names = (await readdir(dir)).sort();
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return;
    // A folder that cannot be read is reported, never the end of the backup.
    yield { path: dir, rel: relative(root, dir).split(sep).join("/") || ".", size: 0, mtimeMs: 0, unreadable: (err as Error).message };
    return;
  }
  for (const name of names) {
    if (name.startsWith(OWN_PREFIX)) continue;
    if (dir === root && name === MARKER_FILE) continue;
    const path = join(dir, name);
    let st;
    try {
      st = await lstat(path);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") continue;
      yield { path, rel: relative(root, path).split(sep).join("/"), size: 0, mtimeMs: 0, unreadable: (err as Error).message };
      continue;
    }
    if (st.isDirectory()) {
      if (skipDirs.has(resolve(path))) continue;
      yield* walk(root, skipDirs, path);
    } else if (st.isFile()) {
      yield { path, rel: relative(root, path).split(sep).join("/"), size: st.size, mtimeMs: Math.trunc(st.mtimeMs) };
    }
  }
}

async function storeObject(dir: string, file: string, cachedSize: number, cached: { h: string; o: string } | undefined): Promise<{ h: string; o: string; n: number }> {
  // Reused by name only when the stored object is still whole; a truncated
  // or missing one is written again below.
  if (cached && objectIntact(dir, cached.o, cachedSize)) return { ...cached, n: cachedSize };
  const tmpDir = join(dir, OBJECTS_DIR);
  makeDir(tmpDir, { recursive: true, mode: 0o700 });
  const tmp = join(tmpDir, `${TMP_PREFIX}${randomSuffix(12)}`);
  // One pass: the hash is of the bytes actually encrypted, so a file that
  // changes while it is read is still recorded truthfully.
  const { sha256: h, bytes: n } = await encryptFileHashed(file, tmp);
  const o = objectIdFor(h);
  const dest = objectPath(dir, o);
  if (objectIntact(dir, o, n)) {
    unlinkSync(tmp);
  } else {
    // Missing, or damaged (wrong size): the fresh copy replaces it in one rename.
    makeDir(dirname(dest), { recursive: true, mode: 0o700 });
    renameSync(tmp, dest);
  }
  return { h, o, n };
}

/** Reads each class by its declared mode into `dir`'s object store and
 * returns the manifest's class entries. */
export async function backupClassFiles(dir: string, previous: BackupManifest | null): Promise<ManifestClass[]> {
  const cache = cacheFrom(previous);
  const out: ManifestClass[] = [];
  for (const cls of DATA_CLASSES) {
    const mode = cls.backup;
    if (mode === "exclude" || mode === "none") continue;
    if (mode === "kit") {
      out.push({ id: cls.id, mode, state: "kit", path: null, bytes: 0, reason: "Only in the emergency kit, never in the archive." });
      continue;
    }
    const folder = classDir(cls.id);
    if (cls.id in DEFERRED) {
      // records: the database snapshot is this class's copy.
      if (cls.id === "records") out.push({ id: cls.id, mode, state: "included", path: folder, bytes: 0 });
      else out.push({ id: cls.id, mode, state: "deferred", path: null, bytes: 0, reason: DEFERRED[cls.id] });
      continue;
    }
    if (classFolderMissing(folder)) {
      out.push({ id: cls.id, mode, state: "missing", path: null, bytes: 0, reason: `The folder ${folder} was not connected.` });
      continue;
    }
    const skip = otherClassFolders(cls.id);
    if (mode === "library") {
      const listed: Array<{ p: string; n: number }> = [];
      for await (const f of walk(folder, skip)) if (!f.unreadable && !isMailIndexPath(f.path)) listed.push({ p: f.rel, n: f.size });
      out.push({ id: cls.id, mode, state: "listed", path: folder, bytes: listed.reduce((s, f) => s + f.n, 0), listed });
      continue;
    }
    const files: ManifestFile[] = [];
    const skipped: Array<{ p: string; reason: string }> = [];
    for await (const f of walk(folder, skip)) {
      if (isMailIndexPath(f.path)) continue;
      if (f.unreadable) {
        skipped.push({ p: f.rel, reason: f.unreadable });
        continue;
      }
      let stored;
      try {
        stored = await storeObject(dir, f.path, f.size, cache.get(`${cls.id}\0${f.rel}\0${f.size}\0${f.mtimeMs}`));
      } catch (err) {
        if (!existsSync(f.path)) continue; // deleted while the backup ran
        // One unreadable file never fails the whole backup: the class is
        // recorded as incomplete and the rest (and the database) are kept.
        skipped.push({ p: f.rel, reason: err instanceof Error ? err.message : String(err) });
        continue;
      }
      files.push({ p: f.rel, n: stored.n, t: f.mtimeMs, h: stored.h, o: stored.o });
    }
    const bytes = files.reduce((s, f) => s + f.n, 0);
    if (skipped.length > 0) {
      const what = skipped.length === 1 ? `${skipped[0]!.p} could not be read` : `${skipped.length} files could not be read`;
      out.push({ id: cls.id, mode, state: "incomplete", path: folder, bytes, files, skipped, reason: `In ${cls.title.toLowerCase()}, ${what}. Check that MaiPai may read them.` });
    } else {
      out.push({ id: cls.id, mode, state: "included", path: folder, bytes, files });
    }
  }
  return out;
}

function isMailIndexPath(path: string): boolean { return /(^|[\\/])mail-index([\\/]|$)/.test(path); }

// ── Removing what no backup needs ────────────────────────────────────────

/** Deletes stored objects no remaining backup refers to, and leftover
 * temporary files. Deletes nothing when any manifest cannot be read, since
 * then it cannot know what that backup needs. Call only when no backup is
 * being written. */
export function collectUnusedObjects(dir: string): { deleted: number; skipped: string | null } {
  const root = join(dir, OBJECTS_DIR);
  if (!existsSync(root)) return { deleted: 0, skipped: null };
  const used = new Set<string>();
  for (const f of dbFilenames(dir)) {
    let m: BackupManifest | null;
    try {
      m = readManifest(dir, f);
    } catch {
      return { deleted: 0, skipped: `the manifest of ${f} could not be read` };
    }
    for (const cls of m?.classes ?? []) for (const file of cls.files ?? []) used.add(file.o);
  }
  let deleted = 0;
  for (const name of readdirSync(root)) {
    const sub = join(root, name);
    if (name.startsWith(TMP_PREFIX)) {
      rmSync(sub, { force: true });
      continue;
    }
    if (!statSync(sub).isDirectory()) continue;
    for (const obj of readdirSync(sub)) {
      if (used.has(obj.replace(/\.enc$/, ""))) continue;
      unlinkSync(join(sub, obj));
      deleted++;
    }
  }
  return { deleted, skipped: null };
}

/** Removes a leftover temporary manifest from a crashed backup. */
export function cleanupTempFiles(dir: string): void {
  if (!existsSync(dir)) return;
  for (const f of readdirSync(dir)) if (f.startsWith(TMP_PREFIX)) rmSync(join(dir, f), { force: true });
}

/** Copies every manifest and object `kept` needs onto another target, and
 * removes the target's manifests and objects the local folder no longer has. */
export function mirrorClassFiles(dir: string, target: string, kept: Set<string>): void {
  const manifests = new Set([...kept].map(manifestNameFor));
  for (const name of manifests) {
    const src = join(dir, name);
    if (existsSync(src) && !existsSync(join(target, name))) copyFileSync(src, join(target, name));
  }
  for (const f of readdirSync(target)) if (f.endsWith(MANIFEST_SUFFIX) && !manifests.has(f)) unlinkSync(join(target, f));
  const root = join(dir, OBJECTS_DIR);
  const local = new Set<string>();
  if (existsSync(root)) {
    for (const sub of readdirSync(root)) {
      if (sub.startsWith(TMP_PREFIX) || !statSync(join(root, sub)).isDirectory()) continue;
      for (const obj of readdirSync(join(root, sub))) {
        local.add(`${sub}/${obj}`);
        const dest = join(target, OBJECTS_DIR, sub, obj);
        // A copy there of another size is a broken copy: it is copied again.
        const there = statSync(dest, { throwIfNoEntry: false });
        if (there && there.size === statSync(join(root, sub, obj)).size) continue;
        makeDir(dirname(dest), { recursive: true });
        copyFileSync(join(root, sub, obj), dest);
      }
    }
  }
  const remote = join(target, OBJECTS_DIR);
  if (!existsSync(remote)) return;
  for (const sub of readdirSync(remote)) {
    if (!statSync(join(remote, sub)).isDirectory()) continue;
    for (const obj of readdirSync(join(remote, sub))) if (!local.has(`${sub}/${obj}`)) unlinkSync(join(remote, sub, obj));
  }
}

/** Bytes of a backup's own files (database and manifest); shared objects are not counted. */
export function ownBytes(dir: string, dbFilename: string): number {
  const m = join(dir, manifestNameFor(dbFilename));
  return statSync(join(dir, dbFilename)).size + (existsSync(m) ? statSync(m).size : 0);
}

// ── Restore: staging inside each class folder, then the swap at boot ─────

/** Staged files wait here, inside the class folder (one filesystem, so the
 * swap is renames only). */
export const RESTORE_STAGE = ".maipai-restore-pending";
const SWAPPING = ".maipai-restore-swapping";

/** Refuses a path that could leave its folder. */
export function safeRelative(p: string): boolean {
  if (p === "" || p.startsWith("/") || p.includes("\\") || p.includes("\0")) return false;
  return p.split("/").every((part) => part !== "" && part !== "." && part !== "..");
}

/** Swaps one staged class folder into place: what is there now moves into
 * `.maipai-pre-restore-<stamp>` beside it (kept, never deleted), then the
 * staged files move in. Safe to run again after a crash at any point. */
export function swapClassFolder(folder: string, stamp: string): void {
  const staged = join(folder, RESTORE_STAGE);
  const swapping = join(folder, SWAPPING);
  // The marker names its own restore: one left by an earlier restore that
  // crashed after its files were in proves nothing about this one.
  const marked = existsSync(swapping) && readFileSync(swapping, "utf8") === stamp;
  if (!existsSync(staged)) {
    rmSync(swapping, { force: true });
    return;
  }
  const aside = join(folder, `${OWN_PREFIX}pre-restore-${stamp}`);
  if (!marked) {
    makeDir(aside, { recursive: true, mode: 0o700 });
    for (const name of readdirSync(folder)) {
      if (name === MARKER_FILE || name.startsWith(OWN_PREFIX)) continue;
      renameSync(join(folder, name), freeName(aside, name));
    }
    writeFileSync(swapping, stamp);
  }
  for (const name of readdirSync(staged)) {
    const dest = join(folder, name);
    // Never overwrite: anything already in the way is set aside too.
    if (lstatSync(dest, { throwIfNoEntry: false })) {
      makeDir(aside, { recursive: true, mode: 0o700 });
      renameSync(dest, freeName(aside, name));
    }
    renameSync(join(staged, name), dest);
  }
  rmSync(staged, { recursive: true, force: true });
  rmSync(swapping, { force: true });
}

/** A path for `name` in `dir` that holds nothing yet. */
function freeName(dir: string, name: string): string {
  let path = join(dir, name);
  for (let i = 1; lstatSync(path, { throwIfNoEntry: false }); i++) path = join(dir, `${name}.${i}`);
  return path;
}
