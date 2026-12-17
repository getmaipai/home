// The file side of "Apply to folder": the copy a session worked in goes back into the person's own folder. `source` is the person's folder, `workspace` is the
// copy the session edited, and `manifest` is what lib/codingImport.ts recorded at copy time ({relative, sha256, bytes}). Nothing here touches the database or
// HTTP: one plan says what would change, one apply writes it behind a lock and a journal, and recover and undo pick up the pieces when a run stopped early.
import { constants, promises as fs, type Stats } from "node:fs";
import { createHash, randomUUID } from "node:crypto";
import path from "node:path";
import { excludedName, IMPORT_LIMITS, type ManifestEntry } from "@/lib/codingImport";
import { readWorkspaceFile } from "@/lib/workspaceFs";
import { makeDirAsync } from "@/lib/classFolders";

export interface ApplyPlan { added: string[]; modified: string[]; deleted: string[] }

/** A refusal written for the person: what happened and what to do next. `files` names the paths that caused it, so the caller can show them. */
export class ApplyRefusal extends Error {
  constructor(public code: "changed" | "link" | "locked" | "nothing", message: string, public files: string[] = []) { super(message); this.name = "ApplyRefusal"; }
}

interface Journal { state: "prepared" | "writing" | "done"; source: string; plan: ApplyPlan; hashes: Record<string, string> }

const TEMP_PREFIX = ".maipai-apply-";
const LOCK_NAME = "lock";
const JOURNAL_NAME = "journal.json";
const OLD_DIR = "old";
const CHANGED_MESSAGE = "These files changed in your folder since the session copied it, so nothing was written. Start a new session from the folder, or download the patch.";

const sha256 = (body: Buffer): string => createHash("sha256").update(body).digest("hex");
const tempName = (): string => `${TEMP_PREFIX}${randomUUID()}.tmp`;
const isTemp = (name: string): boolean => name.startsWith(TEMP_PREFIX) && name.endsWith(".tmp");
const sorted = (values: string[]): string[] => [...values].sort((a, b) => a.localeCompare(b));
const existsAt = async (at: string): Promise<boolean> => fs.lstat(at).then(() => true, () => false);

/** Writes a file and pushes the bytes to the disk before returning, so a crash never leaves an empty target behind. */
async function writeFsynced(at: string, body: Buffer, mode?: number): Promise<void> {
  const handle = await fs.open(at, constants.O_WRONLY | constants.O_CREAT | constants.O_TRUNC, mode ?? 0o644);
  try { await handle.writeFile(body); await handle.sync(); } finally { await handle.close(); }
}

/** Writes a brand new file with the "wx" flag, so a temp left behind by an earlier run stops this one instead of being silently overwritten. */
async function writeNewFsynced(at: string, body: Buffer, mode?: number): Promise<void> {
  const handle = await fs.open(at, "wx", mode ?? 0o644);
  try { await handle.writeFile(body); await handle.sync(); } finally { await handle.close(); }
}

/** Reads a whole file. A missing file gives null instead of throwing, which keeps the checks below short. */
async function readOrNull(at: string): Promise<Buffer | null> {
  return fs.readFile(at).then((body) => Buffer.from(body), () => null);
}

/** A read of the copy, which the sandbox can still be writing to: never through a link and never outside the copy. */
const readCopy = async (workspace: string, relative: string): Promise<Buffer | null> => {
  const size = (await fs.lstat(path.join(workspace, relative)).catch(() => null))?.size;
  if (size === undefined || size > IMPORT_LIMITS.max_file_bytes) return null;
  return readWorkspaceFile(workspace, relative, size + 1).catch(() => null);
};

/** Walks a folder with lstat only: excluded names, links and anything that is not a regular file are left out. Returns relative paths and their stats. */
async function walkFiles(root: string): Promise<Map<string, { full: string; st: Stats }>> {
  const found = new Map<string, { full: string; st: Stats }>();
  const walk = async (dir: string, relative: string): Promise<void> => {
    let listed;
    try { listed = await fs.readdir(dir); } catch { return; }
    for (const name of sorted(listed)) {
      if (excludedName(name)) continue;
      const full = path.join(dir, name);
      const childRelative = relative ? `${relative}/${name}` : name;
      const st = await fs.lstat(full).catch(() => null);
      if (!st || st.isSymbolicLink()) continue;
      if (st.isDirectory()) { await walk(full, childRelative); continue; }
      if (!st.isFile()) continue; // sockets, devices and pipes
      found.set(childRelative, { full, st });
    }
  };
  await walk(root, "");
  return found;
}

/** Compares the copy against the manifest: what is new, what the session changed and what the person's folder lost. Only manifest paths can be deleted. */
export async function planApply(workspace: string, manifest: ManifestEntry[]): Promise<ApplyPlan> {
  const inWorkspace = await walkFiles(workspace);
  const recorded = new Map(manifest.map((entry) => [entry.relative, entry]));
  const added: string[] = [];
  const modified: string[] = [];
  const deleted: string[] = [];
  for (const [relative, item] of inWorkspace) {
    const entry = recorded.get(relative);
    if (!entry) { added.push(relative); continue; }
    const body = await readCopy(workspace, relative);
    if (body !== null && sha256(body) !== entry.sha256) modified.push(relative);
  }
  // Only a path that is really gone is a delete: a file the session swapped for a link or a folder leaves the person's file alone.
  for (const relative of recorded.keys()) if (!inWorkspace.has(relative) && !(await existsAt(path.join(workspace, relative)))) deleted.push(relative);
  return { added: sorted(added), modified: sorted(modified), deleted: sorted(deleted) };
}

/** Lstats every component of a target under `base`. A link anywhere on the way stops the apply, because a link can point outside the folder. */
async function checkNoLinks(base: string, relative: string): Promise<void> {
  let at = base;
  for (const part of relative.split("/")) {
    at = path.join(at, part);
    const st = await fs.lstat(at).catch(() => null);
    if (st?.isSymbolicLink()) throw new ApplyRefusal("link", `${relative} sits behind a link in your folder, so Home did not write through it. Replace the link with a plain folder or file, then apply again.`);
  }
}

/** Creates parent folders under `source` only, never above it. */
async function ensureParents(source: string, relative: string): Promise<void> {
  const parent = path.dirname(path.join(source, relative));
  if (parent !== source) await makeDirAsync(parent, { recursive: true });
}

/** Takes back only what the apply itself wrote: a file is restored or removed when it still holds exactly the bytes the apply put there (or is
 * still absent after a delete). Anything the person wrote in the meantime is theirs and stays. Used by rollback, recovery and undo. */
async function restoreFromSnapshot(journal: Pick<Journal, "source" | "plan" | "hashes">, journalDir: string): Promise<void> {
  const { source, plan, hashes } = journal;
  const ours = async (relative: string) => { const body = await readOrNull(path.join(source, relative)); return body !== null && sha256(body) === hashes[relative]; };
  for (const relative of [...plan.modified, ...plan.deleted]) {
    const target = path.join(source, relative);
    if (plan.deleted.includes(relative) ? await existsAt(target) : !(await ours(relative))) continue;
    const snapshot = path.join(journalDir, OLD_DIR, relative);
    const body = await readOrNull(snapshot);
    if (body === null) continue;
    const st = await fs.lstat(snapshot).catch(() => null);
    await ensureParents(source, relative);
    await writeFsynced(target, body, st?.mode);
  }
  for (const relative of plan.added) if (await ours(relative)) await fs.rm(path.join(source, relative), { force: true });
}

/** Takes the lock beside the journal. An existing lock means another apply is running, so this one refuses instead of writing over it. */
async function takeLock(journalDir: string): Promise<void> {
  await makeDirAsync(journalDir, { recursive: true });
  const lock = path.join(journalDir, LOCK_NAME);
  const handle = await fs.open(lock, "wx").catch((error: NodeJS.ErrnoException) => {
    if (error.code === "EEXIST") throw new ApplyRefusal("locked", "Another apply is already writing to that folder, so this one waited its turn and gave up. Wait for it to finish, then apply again.");
    throw error;
  });
  await handle.close();
}

/** Writes the journal through a temp file, fsyncs it and renames it into place, so the journal is never half-written. */
async function writeJournal(journalDir: string, journal: Journal): Promise<void> {
  const target = path.join(journalDir, JOURNAL_NAME);
  const temp = path.join(journalDir, tempName());
  await writeNewFsynced(temp, Buffer.from(JSON.stringify(journal, null, 2)));
  await fs.rename(temp, target);
}

/** Removes the stray `.maipai-apply-*.tmp` files a stopped run left beside its targets. */
async function removeStrayTemps(root: string): Promise<void> {
  const dirs = [root];
  while (dirs.length > 0) {
    const dir = dirs.pop()!;
    for (const entry of await fs.readdir(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) { dirs.push(full); continue; }
      if (entry.isFile() && isTemp(entry.name)) await fs.rm(full, { force: true });
    }
  }
}

/** Writes the session's changes into the person's folder, all or nothing, keeping what is needed to take them back. */
export async function applyPlan(source: string, workspace: string, manifest: ManifestEntry[], journalDir: string, hooks?: { beforeRename?: (relative: string) => Promise<void> | void }): Promise<ApplyPlan> {
  const plan = await planApply(workspace, manifest);
  if (plan.added.length + plan.modified.length + plan.deleted.length === 0) {
    throw new ApplyRefusal("nothing", "The session did not change anything in the copy, so there is nothing to apply. Ask for a change first, then apply again.");
  }
  await takeLock(journalDir);
  try {
    const recorded = new Map(manifest.map((entry) => [entry.relative, entry]));
    const fresh = new Map<string, Buffer>();
    const mismatches: string[] = [];
    for (const relative of sorted([...plan.modified, ...plan.deleted, ...plan.added])) {
      await checkNoLinks(source, relative);
      const target = path.join(source, relative);
      const entry = recorded.get(relative);
      if (plan.added.includes(relative)) {
        if (await existsAt(target)) mismatches.push(relative);
      } else {
        const body = await readOrNull(target);
        if (body === null || (entry && sha256(body) !== entry.sha256)) mismatches.push(relative);
      }
      if (plan.deleted.includes(relative)) continue;
      const copy = await readCopy(workspace, relative);
      if (copy === null) throw new ApplyRefusal("changed", "The session's copy changed while Home was reading it, so nothing was written. Wait for the session to stop, then apply again.", [relative]);
      fresh.set(relative, copy);
    }
    if (mismatches.length > 0) throw new ApplyRefusal("changed", CHANGED_MESSAGE, sorted(mismatches));

    // Snapshot: the old bytes and the old mode of everything about to be overwritten or removed.
    for (const relative of [...plan.modified, ...plan.deleted]) {
      const target = path.join(source, relative);
      const body = await readOrNull(target);
      if (body === null) continue;
      const st = await fs.lstat(target);
      const snapshot = path.join(journalDir, OLD_DIR, relative);
      await makeDirAsync(path.dirname(snapshot), { recursive: true });
      await writeFsynced(snapshot, body, st.mode);
    }
    const hashes: Record<string, string> = {};
    for (const [relative, body] of fresh) hashes[relative] = sha256(body);
    await writeJournal(journalDir, { state: "prepared", source, plan, hashes });
    await writeJournal(journalDir, { state: "writing", source, plan, hashes });

    try {
      for (const relative of plan.modified) {
        const target = path.join(source, relative);
        const body = fresh.get(relative);
        if (body === undefined) continue;
        const temp = path.join(path.dirname(target), tempName());
        await ensureParents(source, relative);
        await writeNewFsynced(temp, body, (await fs.stat(path.join(workspace, relative))).mode);
        await hooks?.beforeRename?.(relative);
        const now = await readOrNull(target);
        const entry = recorded.get(relative);
        if (now === null || (entry && sha256(now) !== entry.sha256)) {
          await fs.rm(temp, { force: true });
          await restoreFromSnapshot({ source, plan, hashes }, journalDir);
          throw new ApplyRefusal("changed", `${CHANGED_MESSAGE} ${relative} moved under you while the files were being written, so the earlier writes went back the way they came.`, [relative]);
        }
        await fs.rename(temp, target);
      }
      for (const relative of plan.deleted) {
        const target = path.join(source, relative);
        const entry = recorded.get(relative);
        const now = await readOrNull(target);
        if (now === null || (entry && sha256(now) !== entry.sha256)) {
          await restoreFromSnapshot({ source, plan, hashes }, journalDir);
          throw new ApplyRefusal("changed", `${CHANGED_MESSAGE} ${relative} moved under you while the files were being written, so the earlier writes went back the way they came.`, [relative]);
        }
        await fs.unlink(target);
      }
      for (const relative of plan.added) {
        const target = path.join(source, relative);
        const body = fresh.get(relative);
        if (body === undefined) continue;
        const temp = path.join(path.dirname(target), tempName());
        await ensureParents(source, relative);
        await writeNewFsynced(temp, body, (await fs.stat(path.join(workspace, relative))).mode);
        await hooks?.beforeRename?.(relative);
        if (await existsAt(target)) {
          await fs.rm(temp, { force: true });
          await restoreFromSnapshot({ source, plan, hashes }, journalDir);
          throw new ApplyRefusal("changed", `${CHANGED_MESSAGE} ${relative} appeared in your folder while the files were being written, so the earlier writes went back the way they came.`, [relative]);
        }
        await fs.rename(temp, target);
      }
    } catch (e) {
      // A hook that threw stops the run mid-flight, so the snapshot goes back over whatever already landed.
      await restoreFromSnapshot({ source, plan, hashes }, journalDir);
      await removeStrayTemps(source);
      throw e;
    }
    await writeJournal(journalDir, { state: "done", source, plan, hashes });
    return plan;
  } finally {
    await fs.rm(path.join(journalDir, LOCK_NAME), { force: true });
  }
}

/** Picks up after a run that stopped between the journal and the last write: prepared throws the work away, writing puts the folder back. */
export async function recoverApply(journalDir: string): Promise<"none" | "discarded" | "rolled_back"> {
  await fs.rm(path.join(journalDir, LOCK_NAME), { force: true });
  const journalPath = path.join(journalDir, JOURNAL_NAME);
  const raw = await readOrNull(journalPath);
  if (raw === null) return "none";
  const journal = JSON.parse(raw.toString("utf8")) as Journal;
  const source = journal.source;
  if (journal.state === "prepared") {
    await fs.rm(journalPath, { force: true });
    await fs.rm(path.join(journalDir, OLD_DIR), { recursive: true, force: true });
    return "discarded";
  }
  if (journal.state === "writing") {
    await restoreFromSnapshot(journal, journalDir);
    await removeStrayTemps(source);
    await fs.rm(journalPath, { force: true });
    await fs.rm(path.join(journalDir, OLD_DIR), { recursive: true, force: true });
    return "rolled_back";
  }
  return "none";
}

/** Puts the person's folder back the way it was after a finished apply, using the snapshot the apply kept. */
export async function undoApply(journalDir: string): Promise<void> {
  const journalPath = path.join(journalDir, JOURNAL_NAME);
  const raw = await readOrNull(journalPath);
  if (raw === null) throw new ApplyRefusal("nothing", "That apply left no journal, so there is nothing to undo. Apply again first, then undo.");
  const journal = JSON.parse(raw.toString("utf8")) as Journal;
  if (journal.state !== "done") throw new ApplyRefusal("nothing", "That apply has not finished writing yet, so undo has nothing to put back. Let it finish, then undo.");
  const source = journal.source;
  const mismatches: string[] = [];
  for (const relative of [...journal.plan.added, ...journal.plan.modified]) {
    const body = await readOrNull(path.join(source, relative));
    const want = journal.hashes[relative];
    if (body === null || (want !== undefined && sha256(body) !== want)) mismatches.push(relative);
  }
  for (const relative of journal.plan.deleted) if (await existsAt(path.join(source, relative))) mismatches.push(relative);
  if (mismatches.length > 0) throw new ApplyRefusal("changed", `Your folder changed since the apply wrote it, so undo stopped and wrote nothing. Put these files back the way the apply left them, or start a new session. ${sorted(mismatches).join(", ")}`, sorted(mismatches));
  await restoreFromSnapshot(journal, journalDir);
  await removeStrayTemps(source);
  await fs.rm(journalPath, { force: true });
  await fs.rm(path.join(journalDir, OLD_DIR), { recursive: true, force: true });
}