// DATA-LOCATION-02b part 1 (docs/dev.md, "DATA-LOCATION" section (c), "The
// steps", and its kill table): the move engine for a stopped hub. One
// mechanism for every data class: preflight, copy into staging, verify against
// the manifest, stamp the staging marker with generation + 1, rename staging
// onto the target, switch the record atomically, retire the old folder. The
// only per-class differences are what the class list declares (`move`,
// `default.subpath`) and the one rule the design record states for `records`:
// it holds the root, so its copy takes only what the records class holds and
// never another class's folder. A same-volume move of any other class is one
// directory rename. Nothing here deletes an old copy except deleteOldCopy(),
// and recovery deletes only this move's own staging folder or a target
// stamped with this move's id while the source is still whole.
import { createHash, randomBytes } from "node:crypto";
import {
  chmodSync,
  closeSync,
  existsSync,
  fsyncSync,
  lstatSync,
  openSync,
  readSync,
  readdirSync,
  renameSync,
  rmSync,
  rmdirSync,
  statSync,
  utimesSync,
  writeSync,
} from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import {
  checkFolderMarker,
  classGeneration,
  readDataLocation,
  readFolderMarker,
  retireFolderMarker,
  writeDataLocation,
  writeFolderMarker,
  type DataFolder,
  type DataLocation,
} from "@maipai/core/src/dataLocation";
import { diskSpace } from "@maipai/core/src/hardware";
import { copyVerified, verifyAgainstManifest } from "@maipai/core/src/copyVerified";
import { toRecordVolume } from "@maipai/core/src/volumeIdentity";
import { makeDir } from "./classFolders";
import { DATA_CLASSES, dataClassById } from "./dataClasses";
import { accessMessage, isAccessError, type AccessSeams } from "./folderAccess";
import { locateClass, type BootLocations } from "./dataRecord";

const GB = 1_000_000_000;
/** Free space a cross-volume move asks of its target volume on top of the
 * bytes it will copy: ten percent for growth, two gigabytes of headroom. */
const HEADROOM_PERCENT = 10;
const HEADROOM_BYTES = 2 * GB;
const ULID_ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
const MARKER_FILE = "maipai-folder.json";
const STAGING_PREFIX = ".maipai-move-";

/** Where a step is. Same words as the record's own enum. */
export type MoveStage = "planned" | "copying" | "verified" | "switched" | "healthy" | "deleting-old";

/** Every point between two writes where a test can simulate a kill:
 * after each record write, after the copy (or the rename), after the staging
 * marker, after staging lands on the target, and after the retire. */
export type MoveFaultPoint = "planned" | "copying" | "copied" | "staged" | "placed" | "verified" | "switched" | "retired";

/** A test hook: throws to simulate a kill at that point of that class. */
export type MoveFault = (point: MoveFaultPoint, classId: string) => void;

/** How one class moves: a directory rename on one filesystem, a verified copy
 * through staging, (an `empty` class) a new empty folder, or (DATA-LOCATION-02d,
 * "download again" for a class whose `refetch` flag is set) a new empty folder
 * the pinned set downloads into after the switch, the old copy kept until the
 * person deletes it. */
export type MoveKind = "rename" | "copy" | "empty" | "refetch";

export interface MoveRequest {
  classId: string;
  /** Absolute folder the class moves to. It must be absent or empty. */
  to: string;
  /** "Download again instead of copying" (only for a class declared `refetch`). */
  refetch?: boolean;
}

export interface PreflightSize {
  classId: string;
  title: string;
  from: string;
  to: string;
  /** Bytes the class holds (records: only its own files; 0 for an empty class). */
  bytes: number;
  /** True when source and target are one filesystem. */
  sameVolume: boolean;
  /** How the move will run for this class. */
  kind: MoveKind;
  /** True when the class may download again instead of copying. */
  refetchable: boolean;
}

export interface PreflightResult {
  ok: boolean;
  /** Each reason the move is refused; empty when `ok`. */
  problems: string[];
  /** Lines the plan shows the person, refusals aside. */
  notes: string[];
  sizes: PreflightSize[];
}

/** Test seams shared by preflight and the move. */
export interface MoveSeams extends AccessSeams {
  /** Whether two folders are one filesystem (default: same device number). */
  sameVolume?: (a: string, b: string) => boolean;
  /** Free bytes on the volume holding `path` (default: statfs). */
  freeBytes?: (path: string) => number;
}

/** The users of each class while the hub is up (DATA-LOCATION-02d). With
 * these, runMove pauses a class's users before touching its folder and
 * resumes them on the folder the record names afterwards: the new one after
 * a switch, the old one when the class's move did not finish. */
export interface OnlineUsers {
  pause: (classId: string) => Promise<void>;
  resume: (classId: string, how: { refetch: boolean }) => Promise<void>;
}

export interface RunMoveOptions extends MoveSeams {
  locations: BootLocations;
  moves: MoveRequest[];
  fault?: MoveFault;
  /** Run the move planned under this id (planMove()). Its planned steps are
   * replaced by the run's own; any other recorded state refuses. */
  moveId?: string;
  /** Test seam for the volume reading a step records. */
  volumeOf?: (path: string) => { id: string; label: string; relativePath: string };
  /** Present for an online move (the hub stays up). Each class's step is
   * `healthy` once its users resumed on the new folder. */
  online?: OnlineUsers;
}

export interface RunMoveResult {
  moveId: string;
  /** What each class did, in the order the classes were processed. */
  steps: Array<{ classId: string; from: string; to: string; mode: MoveKind; stages: MoveStage[] }>;
}

export interface RecoverAction {
  classId: string;
  action: "staging-deleted" | "target-deleted" | "renamed-back" | "step-cleared" | "retire-finished" | "delete-finished" | "nothing-to-do";
  path: string;
}

export interface RecoverResult {
  moveId: string | null;
  actions: RecoverAction[];
}

export interface DeleteOldCopyResult {
  classId: string;
  deleted: string[];
  removedFolder: boolean;
  reason?: string;
}

// ── Small helpers ────────────────────────────────────────────────────────

function newMoveId(): string {
  const bytes = randomBytes(26);
  let out = "";
  for (let i = 0; i < 26; i += 1) out += ULID_ALPHABET[bytes[i]! % ULID_ALPHABET.length];
  return out;
}

function isDirectory(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

/** True when `child` sits strictly inside `parent`. */
function isInside(parent: string, child: string): boolean {
  const rel = relative(resolve(parent), resolve(child));
  return rel !== "" && rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
}

/** True when the two folders are one path or one holds the other. */
function overlaps(a: string, b: string): boolean {
  return resolve(a) === resolve(b) || isInside(a, b) || isInside(b, a);
}

function folderBytes(path: string): number {
  let st;
  try {
    st = lstatSync(path);
  } catch {
    return 0;
  }
  if (!st.isDirectory()) return st.isFile() ? st.size : 0;
  let total = 0;
  for (const name of readdirSync(path)) total += folderBytes(join(path, name));
  return total;
}

/** True when a class marker sits anywhere under `path` (the top included). */
function holdsMarker(path: string): boolean {
  let st;
  try {
    st = lstatSync(path);
  } catch {
    return false;
  }
  if (!st.isDirectory()) return false;
  for (const name of readdirSync(path)) {
    if (name === MARKER_FILE) return true;
    if (holdsMarker(join(path, name))) return true;
  }
  return false;
}

/** The nearest folder that exists at or above `path`: a target that is not
 * made yet lives on the disk of its parent. */
function nearestExisting(path: string): string {
  let current = resolve(path);
  while (!existsSync(current)) {
    const parent = dirname(current);
    if (parent === current) break;
    current = parent;
  }
  return current;
}

function deviceOf(path: string): string {
  try {
    return String(statSync(nearestExisting(path)).dev);
  } catch {
    return nearestExisting(path);
  }
}

function sameFilesystem(a: string, b: string): boolean {
  return deviceOf(a) === deviceOf(b);
}

function volumeOf(path: string, options: RunMoveOptions): { id: string; label: string; relativePath: string } {
  const read = options.volumeOf ?? ((p: string) => toRecordVolume(volumeIdentitySync(p)));
  return read(path);
}

// volumeIdentity() shells out to the OS; a move runs once, offline, so the
// synchronous reading below keeps one code path instead of two.
function volumeIdentitySync(path: string): { id: string; label: string; relativePath: string; mountPoint: string; network: boolean } {
  const existing = nearestExisting(path);
  if (process.platform === "win32") {
    const unc = existing.match(/^[\\/]{2}([^\\/]+)[\\/]+([^\\/]+)(.*)$/);
    if (unc) return { id: `//${unc[1]}/${unc[2]}`, label: unc[2]!, relativePath: unc[3]!.replace(/[\\/]+$/, "").replace(/^[\\/]+/, "").replace(/\\/g, "/"), mountPoint: `\\\\${unc[1]}\\${unc[2]}`, network: true };
    const letter = existing.match(/^([A-Za-z]):[\\/]/)?.[1]?.toUpperCase() ?? "C";
    return { id: `${letter}:`, label: letter, relativePath: existing.slice(2).replace(/\\/g, "/").replace(/^[\\/]+/, ""), mountPoint: `${letter}:\\`, network: false };
  }
  // macOS and Linux both answer through df, which names the mount point.
  const row = parseDfRows(dfOutput(existing))[0];
  if (!row) return { id: existing, label: "", relativePath: "", mountPoint: existing, network: false };
  const mount = row.mountPoint;
  const rest = existing === mount ? "" : existing.slice(mount.length).replace(/^[\\/]+/, "");
  return { id: row.source, label: "", relativePath: rest, mountPoint: mount, network: row.source.startsWith("//") || /^[^:/]+:\//.test(row.source) };
}

function dfOutput(path: string): string {
  try {
    return Bun.spawnSync(["df", "-P", "-k", path]).stdout.toString();
  } catch {
    return "";
  }
}

function parseDfRows(output: string): Array<{ source: string; mountPoint: string }> {
  const rows: Array<{ source: string; mountPoint: string }> = [];
  for (const line of output.split("\n").slice(1)) {
    const match = line.match(/^(.+?)\s+\d+\s+\d+\s+\d+\s+(?:\d+%|-)\s+(\/.*)$/);
    if (match) rows.push({ source: match[1]!, mountPoint: match[2]! });
  }
  return rows;
}

// ── Wording ──────────────────────────────────────────────────────────────

/** Every user-visible line is a descriptor (id plus English default), the
 * shape the catalogs key on. An i18n magic comment marks each literal so
 * `lingui extract` picks it up. */
interface Line {
  id: string;
  message: string;
}

const COPY = {
  envSource: /*i18n*/ { id: "dataMove.envSource", message: "{title} is fixed to {from} by how MaiPai was started (the MAIPAI_DATA_DIR setting), so it cannot be moved from here. Start MaiPai without that setting, then try again." },
  noRecord: /*i18n*/ { id: "dataMove.noRecord", message: "MaiPai has not saved where {title} is kept yet. Restart MaiPai once, then try the move again." },
  missingSource: /*i18n*/ { id: "dataMove.missingSource", message: "There is no folder for {title} at {from}. Reconnect the drive that holds it, then move again." },
  unknownClass: /*i18n*/ { id: "dataMove.unknownClass", message: "{classId} is not a data class MaiPai knows. Pick a class from Settings > Storage." },
  alreadyMoving: /*i18n*/ { id: "dataMove.alreadyMoving", message: "An earlier move of {title} to {to} is not finished or not yet proven by a restart. Restart MaiPai so it finishes that move, then move again." },
  twice: /*i18n*/ { id: "dataMove.twice", message: "{title} is listed twice in this move. Pick each class once." },
  targetHolds: /*i18n*/ { id: "dataMove.targetHolds", message: "The folder for {title} at {to} already holds {names}. Choose an empty folder, or clear it first." },
  targetIsFile: /*i18n*/ { id: "dataMove.targetIsFile", message: "{to} is a file, not a folder, so {title} cannot move there. Choose a folder." },
  selfNesting: /*i18n*/ { id: "dataMove.selfNesting", message: "{title} would land inside its own folder ({from}), or the other way round. Choose a folder outside it." },
  nesting: /*i18n*/ { id: "dataMove.nesting", message: "{title} would land inside {other} ({otherPath}), or {other} inside {title}. Choose folders that do not overlap." },
  caseClash: /*i18n*/ { id: "dataMove.caseClash", message: "{title} would be created at {to}, which differs from {existing} only by case. Rename one of them first." },
  space: /*i18n*/ { id: "dataMove.space", message: "The drive holding {to} has {free} free and the move needs {need} there ({bytes} plus ten percent plus two gigabytes). Free space, or choose another drive." },
  planNote: /*i18n*/ { id: "dataMove.planNote", message: "Until you delete the old copy, both drives hold it." },
  retiredTarget: /*i18n*/ { id: "dataMove.retiredTarget", message: "The folder for {title} at {to} was retired by an earlier move. Choose a folder that is not retired." },
  copyMismatch: /*i18n*/ { id: "dataMove.copyMismatch", message: "The copy of {title} did not match its source ({details}). Nothing changed; restart MaiPai to clear the unfinished copy, then try again." },
  copyRefused: /*i18n*/ { id: "dataMove.copyRefused", message: "{path} in {title} is a link or a special file, which a move cannot copy. Remove or replace it, then move again." },
  refused: /*i18n*/ { id: "dataMove.refused", message: "The move did not start: {problems}" },
  targetNotEmpty: /*i18n*/ { id: "dataMove.targetNotEmpty", message: "The folder at {to} was filled while {title} was copying. Nothing changed; clear that folder or choose another, then move again." },
  noRefetch: /*i18n*/ { id: "dataMove.noRefetch", message: "{title} cannot be downloaded again, so it has to be copied. Turn off \"Download again\" for it." },
  refetchNote: /*i18n*/ { id: "dataMove.refetchNote", message: "{title} starts empty on the new drive and downloads again ({bytes}). The old copy stays until you delete it." },
} satisfies Record<string, Line>;

function text(line: Line, values: Record<string, string | number>): string {
  return line.message.replace(/\{(\w+)\}/g, (whole, name: string) => (name in values ? String(values[name]) : whole));
}

function humanBytes(bytes: number): string {
  if (bytes <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB"];
  const exponent = Math.min(units.length - 1, Math.floor(Math.log(bytes) / Math.log(1024)));
  const value = bytes / 1024 ** exponent;
  return `${Number.isInteger(value) ? value : value.toFixed(1)} ${units[exponent]}`;
}

// ── The record around a move ─────────────────────────────────────────────

function requireRecord(locations: BootLocations): DataLocation {
  if (!locations.record) throw new Error(text(COPY.noRecord, { title: "the household" }));
  return locations.record;
}

/** Writes the record atomically and keeps this process's own copy in step,
 * so the next write starts from what was just written. */
function writeRecord(locations: BootLocations, record: DataLocation): void {
  record.writtenBy = "move";
  record.writtenAt = new Date().toISOString();
  writeDataLocation(locations.recordPath, record, { knownClassIds: DATA_CLASSES.map((cls) => cls.id) });
  locations.record = record;
}

/** Applies `change` to a fresh copy of the current record and writes it.
 * Every write starts from the latest record, never from one read earlier. */
function updateRecord(locations: BootLocations, change: (record: DataLocation) => void): DataLocation {
  const next = structuredClone(requireRecord(locations));
  change(next);
  writeRecord(locations, next);
  return next;
}

function stepFor(record: DataLocation | null, classId: string) {
  return record?.move?.steps.find((step) => step.class === classId);
}

function setStepState(locations: BootLocations, classId: string, state: MoveStage): void {
  updateRecord(locations, (record) => {
    stepFor(record, classId)!.state = state;
  });
}

/** Removes a class's step, and the move itself once no step is left. */
function clearStep(locations: BootLocations, classId: string): void {
  updateRecord(locations, (record) => {
    if (!record.move) return;
    record.move.steps = record.move.steps.filter((step) => step.class !== classId);
    if (record.move.steps.length === 0) record.move = null;
  });
}

function markerOrNull(folder: string): DataFolder | null {
  try {
    return readFolderMarker(folder);
  } catch {
    return null;
  }
}

/** The staging folder beside the target: `.maipai-move-<id>-<class>`. */
function stagingPath(moveId: string, classId: string, to: string): string {
  return join(dirname(resolve(to)), `${STAGING_PREFIX}${moveId}-${classId}`);
}

function titleOf(classId: string): string {
  try {
    return dataClassById(classId).title.toLowerCase();
  } catch {
    return classId;
  }
}

/** Where every class lives now, by the record (or env and default). */
function currentLayout(locations: BootLocations): Map<string, string> {
  const layout = new Map<string, string>();
  for (const cls of DATA_CLASSES) layout.set(cls.id, resolve(locateClass(locations, cls.id).path));
  return layout;
}

// ── What the records class holds ─────────────────────────────────────────

/** The top-level names of the records folder that belong to the records
 * class: everything except the marker, staging and set-aside folders, the
 * default folder of every other class, any folder holding another class's
 * current folder, and any folder that carries a class marker anywhere inside
 * (a retired copy, or a class kept under another name). */
function recordsNames(folder: string, locations: BootLocations): string[] {
  if (!isDirectory(folder)) return [];
  const otherDefaults = new Set(
    DATA_CLASSES.filter((cls) => cls.id !== "records" && cls.default.base === "root")
      .map((cls) => cls.default.subpath.split("/")[0]!)
      .filter(Boolean),
  );
  const others = [...currentLayout(locations)].filter(([id]) => id !== "records").map(([, path]) => path);
  return readdirSync(folder).filter((name) => {
    if (name === MARKER_FILE || name.startsWith(STAGING_PREFIX) || name.includes(".set-aside-")) return false;
    if (otherDefaults.has(name)) return false;
    const full = join(folder, name);
    if (others.some((path) => path === resolve(full) || isInside(full, path))) return false;
    return !holdsMarker(full);
  });
}

// ── Preflight ────────────────────────────────────────────────────────────

function kindFor(classId: string, from: string, to: string, seams: MoveSeams, refetch = false): { kind: MoveKind; sameVolume: boolean } {
  const sameVolume = (seams.sameVolume ?? sameFilesystem)(from, to);
  if (dataClassById(classId).move === "empty") return { kind: "empty", sameVolume };
  if (refetch && dataClassById(classId).refetch) return { kind: "refetch", sameVolume };
  // The records class holds the root, so a rename would take every other
  // class's folder with it: records always copies what it holds.
  if (sameVolume && classId !== "records") return { kind: "rename", sameVolume };
  return { kind: "copy", sameVolume };
}

/** A sibling of `to` whose name differs from it only by case. */
function caseTwin(from: string, to: string, readDir: (path: string) => string[]): string | null {
  if (from !== to && from.toLowerCase() === to.toLowerCase()) return from;
  const parent = dirname(to);
  if (!isDirectory(parent)) return null;
  const name = basename(to);
  const twin = readDir(parent).find((other) => other !== name && other.toLowerCase() === name.toLowerCase());
  return twin ? join(parent, twin) : null;
}

/** Refuses what the design record refuses: an env source, no record, an
 * unfinished or unproven earlier move, a missing source, a target that holds
 * anything, nesting against the layout the move will produce (a class inside
 * its own folder included), a case clash, and too little free space on a
 * target volume. Read-only. */
export function preflightMove(input: { locations: BootLocations; moves: MoveRequest[] } & MoveSeams): PreflightResult {
  const { locations, moves } = input;
  const problems: string[] = [];
  const notes: string[] = [];
  const sizes: PreflightSize[] = [];
  if (moves.length === 0) return { ok: false, problems: [text(COPY.unknownClass, { classId: "(none)" })], notes, sizes };

  const pending = locations.record?.move?.steps.find((step) => step.state !== "healthy");
  if (pending) problems.push(text(COPY.alreadyMoving, { title: titleOf(pending.class), to: pending.to }));
  if (!locations.record) problems.push(text(COPY.noRecord, { title: "the household" }));

  const readDir = input.readDir ?? ((path: string) => readdirSync(path));
  // A refused folder is a reason the move cannot start, never a crash.
  const refused = (err: unknown, path: string): void => {
    if (!isAccessError(err)) throw err;
    const problem = accessMessage(err, path, input);
    if (!problems.includes(problem)) problems.push(problem);
  };

  const seen = new Set<string>();
  const resolved = new Map<string, PreflightSize>();
  for (const move of moves) {
    let decl;
    try {
      decl = dataClassById(move.classId);
    } catch {
      problems.push(text(COPY.unknownClass, { classId: move.classId }));
      continue;
    }
    const title = decl.title.toLowerCase();
    if (seen.has(move.classId)) {
      problems.push(text(COPY.twice, { title }));
      continue;
    }
    seen.add(move.classId);
    const located = locateClass(locations, move.classId);
    const from = resolve(located.path);
    const to = resolve(move.to);
    try {
      // Read the target (or the folder it will be made in) before anything
      // judges it: a refused folder otherwise looks missing or like a file.
      const probe = nearestExisting(to);
      if (isDirectory(probe)) readDir(probe);
      if (located.source === "env") problems.push(text(COPY.envSource, { title, from }));
      if (!isDirectory(from)) problems.push(text(COPY.missingSource, { title, from }));
      if (existsSync(to) && !isDirectory(to)) problems.push(text(COPY.targetIsFile, { title, to }));
      const held = isDirectory(to) ? readDir(to) : [];
      if (held.length > 0) problems.push(text(COPY.targetHolds, { title, to, names: held.join(", ") }));
      if (markerOrNull(to)?.retired) problems.push(text(COPY.retiredTarget, { title, to }));
      if (overlaps(from, to)) problems.push(text(COPY.selfNesting, { title, from }));
      const twin = caseTwin(from, to, readDir);
      if (twin) problems.push(text(COPY.caseClash, { title, to, existing: twin }));
      if (move.refetch && !decl.refetch) problems.push(text(COPY.noRefetch, { title }));
      const { kind, sameVolume } = kindFor(move.classId, from, to, input, move.refetch);
      let bytes = 0;
      if (kind !== "empty" && isDirectory(from)) {
        bytes = move.classId === "records" ? recordsNames(from, locations).reduce((sum, name) => sum + folderBytes(join(from, name)), 0) : folderBytes(from);
      }
      if (kind === "refetch") notes.push(text(COPY.refetchNote, { title: decl.title, bytes: humanBytes(bytes) }));
      const size = { classId: move.classId, title: decl.title, from, to, bytes, sameVolume, kind, refetchable: Boolean(decl.refetch) && decl.move !== "empty" };
      sizes.push(size);
      resolved.set(move.classId, size);
    } catch (err) {
      refused(err, to);
    }
  }

  // Nesting is checked against the resulting layout: where every class will
  // sit after this move, not where it sits now. The records folder is the
  // container of the other default folders, so a class inside it is fine.
  const layout = currentLayout(locations);
  for (const [classId, entry] of resolved) layout.set(classId, entry.to);
  const ids = [...layout.keys()];
  for (let i = 0; i < ids.length; i += 1) {
    for (let j = i + 1; j < ids.length; j += 1) {
      const a = ids[i]!;
      const b = ids[j]!;
      if (!resolved.has(a) && !resolved.has(b)) continue;
      const pa = layout.get(a)!;
      const pb = layout.get(b)!;
      if (pa !== pb && !isInside(pa, pb) && !isInside(pb, pa)) continue;
      const outer = pa === pb ? null : isInside(pa, pb) ? a : b;
      if (outer === "records") continue;
      const inner = outer === a ? b : a;
      problems.push(text(COPY.nesting, { title: titleOf(inner), other: titleOf(outer ?? b), otherPath: layout.get(outer ?? b)! }));
    }
  }

  // Space, summed per target volume: both copies exist during the copy.
  const byVolume = new Map<string, { bytes: number; probe: string }>();
  for (const entry of resolved.values()) {
    if (entry.kind !== "copy") continue;
    const key = deviceOf(entry.to);
    const group = byVolume.get(key);
    byVolume.set(key, { bytes: (group?.bytes ?? 0) + entry.bytes, probe: group?.probe ?? entry.to });
  }
  const freeAt = input.freeBytes ?? ((path: string) => diskSpace(nearestExisting(path)).freeBytes);
  for (const group of byVolume.values()) {
    const need = Math.ceil(group.bytes * (1 + HEADROOM_PERCENT / 100)) + HEADROOM_BYTES;
    try {
      const free = freeAt(group.probe);
      if (free < need) problems.push(text(COPY.space, { to: group.probe, free: humanBytes(free), need: humanBytes(need), bytes: humanBytes(group.bytes) }));
    } catch (err) {
      refused(err, group.probe);
    }
  }
  if (sizes.some((size) => size.kind === "copy")) notes.push(text(COPY.planNote, {}));

  return { ok: problems.length === 0, problems, notes, sizes };
}

// ── The verified copy ────────────────────────────────────────────────────

/** One file: read, write, fsync, then its SHA-256 compared with the copy read
 * back. Mode and mtime kept. For the records class's own top-level files,
 * which copyVerified (a whole-folder copy) cannot take one by one. */
function sha256Of(path: string): string {
  const hash = createHash("sha256");
  const fd = openSync(path, "r");
  try {
    const buffer = Buffer.alloc(1024 * 1024);
    for (;;) {
      const read = readSync(fd, buffer, 0, buffer.length, null);
      if (read === 0) break;
      hash.update(buffer.subarray(0, read));
    }
  } finally {
    closeSync(fd);
  }
  return hash.digest("hex");
}

function copyFileVerified(source: string, target: string): void {
  const st = lstatSync(source);
  const hash = createHash("sha256");
  const input = openSync(source, "r");
  const output = openSync(target, "wx", st.mode & 0o777);
  try {
    const buffer = Buffer.alloc(1024 * 1024);
    for (;;) {
      const read = readSync(input, buffer, 0, buffer.length, null);
      if (read === 0) break;
      hash.update(buffer.subarray(0, read));
      let written = 0;
      while (written < read) written += writeSync(output, buffer, written, read - written);
    }
    fsyncSync(output);
  } finally {
    closeSync(input);
    closeSync(output);
  }
  chmodSync(target, st.mode & 0o7777);
  utimesSync(target, st.atime, st.mtime);
  if (sha256Of(target) !== hash.digest("hex")) throw new Error(`hash of ${basename(source)}`);
}

/** Copies a class into its staging folder and verifies it. Records copies
 * only what the records class holds, name by name. */
async function copyIntoStaging(classId: string, from: string, staging: string, locations: BootLocations): Promise<void> {
  const title = titleOf(classId);
  const check = async (dir: string, manifest: Awaited<ReturnType<typeof copyVerified>>): Promise<void> => {
    const mismatches = await verifyAgainstManifest(dir, manifest);
    if (mismatches.length > 0) throw new Error(text(COPY.copyMismatch, { title, details: mismatches.map((m) => `${m.path} ${m.reason}`).join("; ") }));
  };
  if (classId !== "records") {
    await check(staging, await copyVerified(from, staging));
    return;
  }
  makeDir(staging, { recursive: true });
  for (const name of recordsNames(from, locations)) {
    const source = join(from, name);
    const target = join(staging, name);
    const st = lstatSync(source);
    if (st.isDirectory()) await check(target, await copyVerified(source, target));
    else if (st.isFile()) {
      try {
        copyFileVerified(source, target);
      } catch (err) {
        throw new Error(text(COPY.copyMismatch, { title, details: err instanceof Error ? err.message : String(err) }));
      }
    } else throw new Error(text(COPY.copyRefused, { title, path: source }));
  }
}

/** Puts a folder at `to`, which must be absent or an empty folder. rmdir
 * removes only an empty folder, so nothing at the target can be lost. */
function placeAt(source: string, to: string, title: string): void {
  if (existsSync(to)) {
    if (!isDirectory(to) || readdirSync(to).length > 0) throw new Error(text(COPY.targetNotEmpty, { title, to }));
    rmdirSync(to);
  } else {
    makeDir(dirname(to), { recursive: true });
  }
  renameSync(source, to);
}

// ── The move ─────────────────────────────────────────────────────────────

/** Runs the move, one class after another, writing the record's `move` field
 * before each stage. Refuses anything preflight refuses. A fault hook throws
 * to simulate a kill; the next recoverMove() finishes what that left. The
 * steps stay in the record after the switch: the first boot proves them
 * (`healthy`), and deleteOldCopy() reads the old folder from them. */
export async function runMove(input: RunMoveOptions): Promise<RunMoveResult> {
  const { locations, moves, online } = input;
  // A fault is a simulated kill: nothing after it runs, not even the online
  // path's own clean-up, exactly as after a power cut.
  let killed = false;
  const fault: MoveFault | undefined = input.fault
    ? (point, classId) => {
        try {
          input.fault!(point, classId);
        } catch (err) {
          killed = true;
          throw err;
        }
      }
    : undefined;
  const current = requireRecord(locations);
  if (input.moveId && current.move?.id === input.moveId) {
    // The plan written before the hub stopped: nothing was touched yet, so
    // dropping it and recording each step afresh changes nothing on disk.
    if (current.move.steps.some((step) => step.state !== "planned")) throw new Error(text(COPY.refused, { problems: `move ${input.moveId} has already started.` }));
    updateRecord(locations, (record) => {
      record.move = null;
    });
  }
  const preflight = preflightMove(input);
  if (!preflight.ok) throw new Error(text(COPY.refused, { problems: preflight.problems.join(" ") }));

  const moveId = input.moveId ?? newMoveId();
  const result: RunMoveResult = { moveId, steps: [] };

  const explained = (err: unknown, size: PreflightSize): unknown =>
    !killed && isAccessError(err) ? new Error(accessMessage(err, size.to, input), { cause: err }) : err;

  for (const size of preflight.sizes) {
    if (!online) {
      try {
        result.steps.push(await moveOneClass(size));
      } catch (err) {
        throw explained(err, size);
      }
      continue;
    }
    // Online: only this class's users pause, and they resume whatever
    // happens: on the new folder after the switch, on the old one when the
    // class's move stopped (recovery puts the old folder back first).
    await online.pause(size.classId);
    let step: RunMoveResult["steps"][number];
    try {
      step = await moveOneClass(size);
    } catch (err) {
      if (killed) throw err;
      try {
        recoverMove({ locations });
      } finally {
        await online.resume(size.classId, { refetch: false });
      }
      throw explained(err, size);
    }
    updateRecord(locations, (record) => {
      stepFor(record, size.classId)!.state = "healthy";
    });
    step.stages.push("healthy");
    await online.resume(size.classId, { refetch: step.mode === "refetch" });
    result.steps.push(step);
  }

  return result;

  async function moveOneClass(size: PreflightSize): Promise<RunMoveResult["steps"][number]> {
    const { classId, from, to, kind } = size;
    const decl = dataClassById(classId);
    const title = decl.title.toLowerCase();
    const before = requireRecord(locations);
    const previous = structuredClone(before.classes[classId] ?? { path: null, generation: 1 });
    const generation = classGeneration(before, classId) + 1;
    const staging = kind === "rename" ? null : stagingPath(moveId, classId, to);
    const stages: MoveStage[] = [];
    const stamp = (folder: string) => writeFolderMarker(folder, { product: "home", class: classId, householdFolderId: before.householdFolderId, generation, moveId });

    // planned: accepted, nothing touched.
    // The first step starts this move's record; a finished, proven move
    // before it is replaced.
    updateRecord(locations, (record) => {
      const step = { class: classId, from, to, mode: kind === "refetch" ? ("refetch" as const) : decl.move, staging, state: "planned" as const, previous };
      if (record.move?.id === moveId) record.move.steps.push(step);
      else record.move = { id: moveId, bootAttempts: 0, steps: [step] };
    });
    stages.push("planned");
    fault?.("planned", classId);

    // copying: recorded before the first byte moves.
    setStepState(locations, classId, "copying");
    stages.push("copying");
    fault?.("copying", classId);

    if (kind === "rename") {
      // One directory rename on one filesystem: atomic, the folder is at
      // one path or the other. Its marker gains generation + 1 after.
      placeAt(from, to, title);
      fault?.("copied", classId);
      stamp(to);
      fault?.("staged", classId);
      fault?.("placed", classId);
    } else {
      // empty and refetch: the target starts empty with its marker.
      if (kind === "copy") await copyIntoStaging(classId, from, staging!, locations);
      else makeDir(staging!, { recursive: true });
      fault?.("copied", classId);
      // The staging marker replaces any copied old marker: generation + 1
      // and this move's id, so recovery can tell it from anything else.
      stamp(staging!);
      fault?.("staged", classId);
      placeAt(staging!, to, title);
      fault?.("placed", classId);
    }

    // verified: copy checked and renamed into place.
    setStepState(locations, classId, "verified");
    stages.push("verified");
    fault?.("verified", classId);

    // switched: the record points at the new folder. The commit point.
    let volume: { id: string; label: string; relativePath: string } | undefined;
    try {
      volume = volumeOf(to, input);
    } catch {
      /* a volume the OS will not name is left out, as the shape allows */
    }
    updateRecord(locations, (record) => {
      record.classes[classId] = { path: to, generation, ...(volume ? { volume } : {}) };
      stepFor(record, classId)!.state = "switched";
    });
    stages.push("switched");
    fault?.("switched", classId);

    // Retire the old folder: its marker gains `retired`, nothing else
    // changes. A rename leaves no old folder.
    if (kind !== "rename") retireOld(from, to, classId, moveId, before.householdFolderId);
    fault?.("retired", classId);

    return { classId, from, to, mode: kind, stages };
  }
}

/** Switched steps of classes that move online (`online`, `empty` or
 * `refetch`) become `healthy`: their users start on the new folder with this
 * boot, which is all an online class needs (step 8). Offline classes keep
 * waiting for the first boot's proof. Returns the classes marked. */
export function markOnlineStepsHealthy(locations: BootLocations): string[] {
  const online = unprovenSteps(locations.record).filter((step) => step.mode !== "offline").map((step) => step.class);
  if (online.length === 0) return [];
  updateRecord(locations, (record) => {
    for (const step of record.move!.steps) if (online.includes(step.class) && step.state === "switched") step.state = "healthy";
    if (record.move!.steps.every((step) => step.state !== "switched")) record.move!.bootAttempts = 0;
  });
  return online;
}

/** Retires the old folder when its marker is this class's, for this
 * household, and not retired yet. Returns whether it changed anything. */
function retireOld(from: string, to: string, classId: string, moveId: string, householdFolderId: string): boolean {
  if (!isDirectory(from) || resolve(from) === resolve(to)) return false;
  const marker = markerOrNull(from);
  if (!marker || marker.class !== classId || marker.householdFolderId !== householdFolderId || marker.retired) return false;
  retireFolderMarker(from, { movedTo: to, moveId });
  return true;
}

// ── Recovery at boot ─────────────────────────────────────────────────────

/** Called at boot, before anything opens a database. Before a class's
 * `switched` the step is abandoned: this move's own staging folder goes, a
 * target stamped with this move's id goes only while the source is still
 * whole, and a renamed folder is renamed back. After `switched` the retire is
 * finished. `deleting-old` finishes that delete, checking identity again.
 * Safe to run again after a kill during recovery. */
export function recoverMove(input: { locations: BootLocations }): RecoverResult {
  const { locations } = input;
  const actions: RecoverAction[] = [];
  const start = locations.record?.move;
  if (!start) return { moveId: null, actions };
  const moveId = start.id;
  const household = locations.record!.householdFolderId;

  for (const original of [...start.steps]) {
    const step = stepFor(locations.record, original.class);
    if (!step) continue;
    if (step.state === "switched" || step.state === "healthy") {
      if (retireOld(step.from, step.to, step.class, moveId, household)) actions.push({ classId: step.class, action: "retire-finished", path: step.from });
      else actions.push({ classId: step.class, action: "nothing-to-do", path: step.to });
      continue;
    }
    if (step.state === "deleting-old") {
      const done = removeOldCopy(locations, step.class, moveId);
      actions.push({ classId: step.class, action: done.reason ? "nothing-to-do" : "delete-finished", path: step.from });
      continue;
    }

    // planned, copying or verified: abandon, never resume.
    const expectedStaging = stagingPath(moveId, step.class, step.to);
    if (step.staging && resolve(step.staging) === expectedStaging && existsSync(expectedStaging)) {
      rmSync(expectedStaging, { recursive: true, force: true });
      actions.push({ classId: step.class, action: "staging-deleted", path: expectedStaging });
    }
    const target = markerOrNull(step.to);
    const ours = Boolean(target && target.class === step.class && target.householdFolderId === household && !target.retired);
    const source = markerOrNull(step.from);
    const sourceWhole = Boolean(source && source.class === step.class && source.householdFolderId === household && !source.retired);
    const wasRename = step.staging === null && step.mode !== "empty" && step.mode !== "refetch";
    if (ours && wasRename && !isDirectory(step.from) && isDirectory(dirname(step.from))) {
      // The rename happened: the target is the only copy. Put it back, with
      // the marker the record still expects. Nothing is created where the
      // old folder's parent is gone (an unplugged drive): the copy stays put.
      if (target!.moveId === moveId || target!.generation !== step.previous.generation) {
        writeFolderMarker(step.to, { product: "home", class: step.class, householdFolderId: household, generation: step.previous.generation });
      }
      renameSync(step.to, step.from);
      actions.push({ classId: step.class, action: "renamed-back", path: step.from });
    } else if (ours && target!.moveId === moveId && sourceWhole) {
      rmSync(step.to, { recursive: true, force: true });
      actions.push({ classId: step.class, action: "target-deleted", path: step.to });
    }
    clearStep(locations, step.class);
    actions.push({ classId: step.class, action: "step-cleared", path: step.from });
  }

  return { moveId, actions };
}

// ── Deleting the old copy ────────────────────────────────────────────────

/** Deletes only a folder whose marker is retired by this move for this class,
 * after the first boot proved the move, while the class's live folder is in
 * place, and never a folder that holds any class folder. For `records`, which
 * holds the root, only the records files the new folder also holds go, by
 * name; the folder and its marker stay. Afterwards the step is cleared. */
export function deleteOldCopy(input: { locations: BootLocations; moveId: string; classId: string }): DeleteOldCopyResult {
  const { locations, moveId, classId } = input;
  const record = requireRecord(locations);
  dataClassById(classId);
  const step = stepFor(record, classId);
  const live = resolve(locateClass(locations, classId).path);
  const from = step ? resolve(step.from) : live;
  const refuse = (reason: string): DeleteOldCopyResult => ({ classId, deleted: [], removedFolder: false, reason });

  const marker = markerOrNull(from);
  if (!marker) return refuse(`There is no folder marker at ${from}. Nothing was deleted.`);
  if (!marker.retired) return refuse(`The folder at ${from} is not retired yet. Finish the move first.`);
  if (marker.retired.moveId !== moveId) return refuse(`The folder at ${from} was retired by move ${marker.retired.moveId}, not by ${moveId}. Nothing was deleted.`);
  if (!step || record.move?.id !== moveId) return refuse(`Move ${moveId} is no longer in the record, so its old folder for ${titleOf(classId)} cannot be confirmed. Nothing was deleted.`);
  if (step.state !== "healthy" && step.state !== "deleting-old") {
    return refuse(`MaiPai has not restarted on the new folder for ${titleOf(classId)} yet. Restart it, then delete the old copy.`);
  }
  const problem = deleteProblem(locations, classId, from, live, marker);
  if (problem) return refuse(problem);

  setStepState(locations, classId, "deleting-old");
  return removeOldCopy(locations, classId, moveId);
}

/** Why the old folder may not be deleted, or null. Checked again by
 * recovery before it finishes an interrupted delete. */
function deleteProblem(locations: BootLocations, classId: string, from: string, live: string, marker: DataFolder): string | null {
  const record = requireRecord(locations);
  if (marker.class !== classId || marker.householdFolderId !== record.householdFolderId) return `The folder at ${from} belongs to another class or household. Nothing was deleted.`;
  if (overlaps(from, live)) return `The folder at ${from} is where ${titleOf(classId)} lives now. Nothing was deleted.`;
  const liveCheck = checkFolderMarker(live, { class: classId, householdFolderId: record.householdFolderId, generation: classGeneration(record, classId) });
  if (!liveCheck.ok) return `The new folder for ${titleOf(classId)} at ${live} is not in place (${liveCheck.reason}), so the old copy is kept.`;
  if (classId === "records") return null;
  for (const [otherId, path] of currentLayout(locations)) {
    if (otherId !== classId && (resolve(from) === path || isInside(from, path))) return `The folder at ${from} holds the live folder for ${titleOf(otherId)} (${path}). Nothing was deleted.`;
  }
  if (readdirSync(from).some((name) => name !== MARKER_FILE && holdsMarker(join(from, name)))) {
    return `The folder at ${from} holds another MaiPai data folder. Look at what it holds in Settings > Storage first. Nothing was deleted.`;
  }
  return null;
}

/** The delete itself, used by deleteOldCopy() and by recovery, which checks
 * identity again first. Clears the step when done. */
function removeOldCopy(locations: BootLocations, classId: string, moveId: string): DeleteOldCopyResult {
  const step = stepFor(locations.record, classId)!;
  const from = resolve(step.from);
  const live = resolve(locateClass(locations, classId).path);
  const marker = markerOrNull(from);
  if (!isDirectory(from) || !marker) {
    clearStep(locations, classId);
    return { classId, deleted: [], removedFolder: !isDirectory(from) };
  }
  if (!marker.retired || marker.retired.moveId !== moveId) return { classId, deleted: [], removedFolder: false, reason: `The folder at ${from} is not retired by move ${moveId}. Nothing was deleted.` };
  const problem = deleteProblem(locations, classId, from, live, marker);
  if (problem) return { classId, deleted: [], removedFolder: false, reason: problem };

  const deleted: string[] = [];
  if (classId === "records") {
    // Only the records files the new folder holds too: never another class's
    // folder, never the old root's marker, never the folder itself.
    const copied = new Set(readdirSync(live));
    for (const name of recordsNames(from, locations)) {
      if (!copied.has(name)) continue;
      rmSync(join(from, name), { recursive: true, force: true });
      deleted.push(name);
    }
    clearStep(locations, classId);
    return { classId, deleted, removedFolder: false };
  }

  deleted.push(...readdirSync(from));
  rmSync(from, { recursive: true, force: true });
  clearStep(locations, classId);
  return { classId, deleted, removedFolder: true };
}

// ── Planning, first boots and rollback (steps 3, 8 and 9) ───────────────

/** Records an accepted move as `planned` before the hub stops (step 3): one
 * step per class, nothing touched. Preflight must pass. A killed stop leaves
 * these steps, which recoverMove() abandons. Returns the move id. */
export function planMove(input: { locations: BootLocations; moves: MoveRequest[] } & MoveSeams): string {
  const { locations } = input;
  const preflight = preflightMove(input);
  if (!preflight.ok) throw new Error(text(COPY.refused, { problems: preflight.problems.join(" ") }));
  const moveId = newMoveId();
  updateRecord(locations, (record) => {
    record.move = {
      id: moveId,
      bootAttempts: 0,
      steps: preflight.sizes.map((size) => ({
        class: size.classId,
        from: size.from,
        to: size.to,
        mode: dataClassById(size.classId).move,
        staging: null,
        state: "planned" as const,
        previous: structuredClone(record.classes[size.classId] ?? { path: null, generation: 1 }),
      })),
    };
  });
  return moveId;
}

/** Steps switched to a new folder that no boot has proved yet. */
export function unprovenSteps(record: DataLocation | null): NonNullable<DataLocation["move"]>["steps"] {
  return record?.move?.steps.filter((step) => step.state === "switched") ?? [];
}

/** Counts one boot on switched folders that are not yet proven (step 8).
 * Returns the count after this boot, or 0 when nothing waits for proof. */
export function noteBootAttempt(locations: BootLocations): number {
  if (unprovenSteps(locations.record).length === 0) return 0;
  return updateRecord(locations, (record) => {
    record.move!.bootAttempts += 1;
  }).move!.bootAttempts;
}

/** The first boot proved the move: every switched step becomes `healthy`.
 * Reads the record from disk first, so a stale copy never overwrites it. */
export function markMoveHealthy(locations: BootLocations, moveId: string): string[] {
  const fresh = readDataLocation(locations.recordPath, { knownClassIds: DATA_CLASSES.map((cls) => cls.id) });
  if (fresh) locations.record = fresh;
  if (locations.record?.move?.id !== moveId) return [];
  const proved = unprovenSteps(locations.record).map((step) => step.class);
  if (proved.length === 0) return [];
  updateRecord(locations, (record) => {
    for (const step of record.move!.steps) if (step.state === "switched") step.state = "healthy";
    record.move!.bootAttempts = 0;
  });
  return proved;
}

export interface RollbackResult {
  moveId: string | null;
  /** Classes back on their old folders. */
  rolledBack: string[];
  /** Classes that could not go back, each with the reason; they stay switched. */
  kept: Array<{ classId: string; reason: string }>;
}

/** Step 9: two boots without `healthy`, so every switched step goes back to
 * its old folder. Per class: the old folder is put back first (a rename back,
 * or its marker un-retired at the previous generation), then one record write
 * restores path and generation and drops the step, then the new folder's
 * marker is retired by this failed move. A kill between those writes leaves a
 * record that matches one live folder; running it again finishes. No
 * household write reached a new folder before `healthy`, so this loses
 * nothing. A class whose old folder is gone (its drive away) stays switched. */
export function rollbackMove(input: { locations: BootLocations }): RollbackResult {
  const { locations } = input;
  const record = requireRecord(locations);
  const move = record.move;
  const result: RollbackResult = { moveId: move?.id ?? null, rolledBack: [], kept: [] };
  if (!move) return result;
  const household = record.householdFolderId;
  const retireNew: Array<{ classId: string; from: string; to: string }> = [];

  for (const step of unprovenSteps(record)) {
    const from = resolve(step.from);
    const to = resolve(step.to);
    const wasRename = step.staging === null && step.mode !== "empty" && step.mode !== "refetch";
    const marker = { product: "home" as const, class: step.class, householdFolderId: household, generation: step.previous.generation };
    if (wasRename) {
      if (!isDirectory(from)) {
        if (!isDirectory(to) || !isDirectory(dirname(from))) {
          result.kept.push({ classId: step.class, reason: `neither ${from} nor ${to} can take the folder back` });
          continue;
        }
        renameSync(to, from);
      }
      writeFolderMarker(from, marker);
    } else {
      const old = markerOrNull(from);
      const ours = old && old.class === step.class && old.householdFolderId === household && (!old.retired || old.retired.moveId === move.id);
      if (!isDirectory(from) || !ours) {
        result.kept.push({ classId: step.class, reason: `the old folder at ${from} is not there or is not this household's` });
        continue;
      }
      writeFolderMarker(from, marker);
      retireNew.push({ classId: step.class, from, to });
    }
    result.rolledBack.push(step.class);
  }

  if (result.rolledBack.length > 0) {
    updateRecord(locations, (next) => {
      for (const step of next.move!.steps) {
        if (!result.rolledBack.includes(step.class)) continue;
        const previous = step.previous;
        next.classes[step.class] = { path: previous.path, generation: previous.generation, ...(previous.volume ? { volume: previous.volume } : {}) };
      }
      next.move!.steps = next.move!.steps.filter((step) => !result.rolledBack.includes(step.class));
      if (next.move!.steps.length === 0) next.move = null;
    });
  }
  for (const { classId, from, to } of retireNew) {
    const marker = markerOrNull(to);
    if (marker && marker.class === classId && marker.householdFolderId === household && marker.moveId === move.id && !marker.retired) {
      retireFolderMarker(to, { movedTo: from, moveId: move.id });
    }
  }
  return result;
}

// ── Reading a move back ──────────────────────────────────────────────────

/** The record's move, re-read from disk: what a screen or a test shows after
 * a run or a recovery. Null when no move is recorded. */
export function readMove(locations: BootLocations): DataLocation["move"] {
  try {
    return readDataLocation(locations.recordPath, { knownClassIds: DATA_CLASSES.map((cls) => cls.id) })?.move ?? null;
  } catch {
    return null;
  }
}

/** Whether the folder at `path` is the live folder for its class by the
 * record this process holds. */
export function isLiveFolder(locations: BootLocations, path: string): boolean {
  const record = locations.record;
  const marker = markerOrNull(path);
  if (!record || !marker) return false;
  return checkFolderMarker(path, { class: marker.class, householdFolderId: record.householdFolderId, generation: classGeneration(record, marker.class) }).ok;
}

export { stagingPath };
