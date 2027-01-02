// H2 of docs/plans/hub-folder-picker-safety-2026-12-16.md: getting a person's own folder into a Code session. One walker and one name filter serve both the
// upload route and the copy in front of a session start (rules 7, 8, 11, 12, 14), the scans follow the copy (rule 13), then the copy gets its own git baseline
// and a manifest that sits outside the sandbox mount (rule 15). Every limit names itself in the sentence it throws, and a refusal removes the partial result so
// nothing half-copied is ever left behind. Household logs carry ids and counts only (rule 6a).
import { constants, promises as fs } from "node:fs";
import { createHash, randomUUID } from "node:crypto";
import path from "node:path";
import * as tar from "tar";
import { db } from "@/db";
import { eq } from "drizzle-orm";
import { codingSessions } from "@/db/schema";
import { FILES_ALWAYS_EXCLUDED } from "@/lib/household/familyFiles";
import { codingWorkspace, codingWorkspaceRoot, type SecretFinding, type SecretScanner } from "@/lib/codingShare";
import { createGitleaksScanner, secretCheckTrouble } from "@/lib/codingGitleaks";
import { ensureProjectsRoot, parseStoredRepoPath, resolveBrowseTarget } from "@/lib/codingImportRoots";
import { appendCodingMessage } from "@/lib/codingTranscript";
import { redactCredentials } from "@/lib/codingRedact";
import { FOLDER_IMPORT_KINDS, recordCodingEvent } from "@/lib/codingEvents";
import { appendLogLine } from "@/lib/log";
import { DEFAULT_MAX_REPO_BYTES, GitHostError, gitChildConfig, gitChildEnv, scanTree, SUBMODULE_REFUSAL } from "@/lib/gitHost";
import { openZip } from "@/lib/media/parsers/zip";
import { getSessionRow } from "@/lib/codingSessions";
import { sessionOutputBytes } from "@/lib/codingOutputStore";
import { makeDirAsync } from "@/lib/classFolders";

/** Rule 12: the limits every import runs under. A limit passed in replaces the default for that one import. */
export const IMPORT_LIMITS = { max_files: 20_000, max_bytes: DEFAULT_MAX_REPO_BYTES, max_file_bytes: 50 * 1024 * 1024, max_depth: 20, timeout_ms: 60_000 };
export interface ImportLimits { max_files?: number; max_bytes?: number; max_file_bytes?: number; max_depth?: number; timeout_ms?: number }

export interface ManifestEntry { relative: string; sha256: string; bytes: number }
export interface CopyCounts { files: number; skipped: number; excluded: number; bytes: number; manifest: ManifestEntry[] }
export interface UploadResult extends CopyCounts { path: string; scan: string }

/** A refusal written for the person: what went wrong and what to do next. The reason code goes to the household log and the audit row. */
export class ImportRefusal extends Error {
  constructor(readonly reason: string, message: string) { super(message); this.name = "ImportRefusal"; }
}

let hooks: { afterLstat?: (at: string) => void | Promise<void> } = {};
/** Tests only: runs code where an attacker's race would land, after a path component was inspected and before it was opened. */
export function __setImportHooksForTests(next: typeof hooks | null): void { hooks = next ?? {}; }

let scanner: SecretScanner | null = null;
const activeScanner = (): SecretScanner => scanner ?? createGitleaksScanner();
/** The secret check for an import. Null returns to gitleaks (lib/codingGitleaks.ts). */
export function setImportScanner(next: SecretScanner | null): void { scanner = next; }

// The per-person storage cap (rule 12). The design record's key has no registry entry yet, so the household setting is read when it exists and the design's
// own 20 GB default stands until then. The value is stored in gigabytes.
const STORAGE_KEY = "coding.storage_gb_per_person";
let storageCapOverride: number | null = null;
/** Sets the storage cap for imports, in bytes. Null or 0 returns to the stored setting, whose default is 20 GB. */
export function setStorageCapBytes(bytes: number | null): void { storageCapOverride = bytes !== null && bytes > 0 ? Math.round(bytes) : null; }
function storageCap(): number {
  if (storageCapOverride !== null) return storageCapOverride;
  let stored: unknown;
  try { stored = require("@/lib/settings").getHouseholdSettingValue(STORAGE_KEY); } catch { stored = undefined; }
  return (typeof stored === "number" && stored > 0 ? stored : 20) * 1024 * 1024 * 1024;
}

/** Bytes already held by this person's other session workspaces (`<root>/<person>/<session>/work`). Links are not followed and a missing folder counts zero. */
export async function heldBytes(personId: string, exceptWorkspace: string): Promise<number> {
  const base = path.dirname(path.dirname(codingWorkspace(personId, "_"))); // the person's folder, wherever the workspace root points
  const sessions = await fs.readdir(base, { withFileTypes: true }).catch(() => []);
  // PREP-31: kept command output counts too, by the record, since a session may hold some without a workspace folder here.
  let total = db.select({ id: codingSessions.id }).from(codingSessions).where(eq(codingSessions.personId, personId)).all().reduce((sum, row) => sum + sessionOutputBytes(row.id), 0);
  const walk = async (dir: string): Promise<void> => {
    for (const entry of await fs.readdir(dir, { withFileTypes: true }).catch(() => [])) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) await walk(full);
      else if (entry.isFile()) total += (await fs.lstat(full).catch(() => null))?.size ?? 0;
    }
  };
  for (const s of sessions) {
    if (!s.isDirectory() || s.name.startsWith(".")) continue;
    const work = path.join(base, s.name, "work");
    if (work !== exceptWorkspace) await walk(work);
  }
  return total;
}

/** CODE-09 usage ring: what this person's session workspaces hold now and the cap they are held to, in bytes. */
export async function personStorageUse(personId: string): Promise<{ held_bytes: number; cap_bytes: number }> {
  return { held_bytes: await heldBytes(personId, ""), cap_bytes: storageCap() };
}

const kb = (bytes: number): string => (bytes >= 1024 * 1024 ? `${Math.round((bytes / 1024 / 1024) * 10) / 10} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`);

/** The one refusal text for the per-person storage cap, shared by the folder copy and a single upload. Null when `held + needs` fits under the cap. */
export function capRefusalText(held: number, needs: number, noun: "copy" | "file"): string | null {
  if (held + needs <= storageCap()) return null;
  return `Your coding sessions already hold ${kb(held)} and this ${noun} needs ${kb(needs)}, which is over your storage cap of ${kb(storageCap())}. Delete a session you no longer need, or raise the cap under Settings, System, Storage and backups, then try again.`;
}

// Rule 11: the names never copied. Whole names and extensions only, never substrings, so tokenizer.py survives while .env and cert.pem do not.
const ALWAYS_NAMES = [".git", ".ssh", ".aws", ".npmrc", ".netrc", ".ds_store", "node_modules", ".venv", "venv", "target", "__pycache__", ".gradle"];
const EXTENSIONS = [...FILES_ALWAYS_EXCLUDED.filter((w) => w.startsWith(".")), ".p12", ".pfx"];
const WORDS = FILES_ALWAYS_EXCLUDED.filter((w) => !w.startsWith(".") && w !== "id_rsa");

export function excludedName(name: string): boolean {
  const lower = name.toLowerCase();
  if (ALWAYS_NAMES.includes(lower)) return true;
  if (WORDS.some((word) => lower === word || lower.startsWith(`${word}_`) || lower.endsWith(`_${word}`))) return true;
  if (lower.startsWith("id_")) return true; // id_rsa, id_ed25519 and friends
  if (EXTENSIONS.some((ext) => lower.endsWith(ext))) return true;
  if (lower === ".env" || lower.startsWith(".env.")) return true;
  return false;
}

const isTextish = (name: string): boolean => !/\.(png|jpe?g|gif|webp|pdf|zip|gz|tar|bz2|xz|7z|mp3|mp4|wav|ogg|ico|woff2?|ttf|otf|pyc|so|dylib|dll|bin)$/i.test(name);

interface Statged { st: { isSymbolicLink: () => boolean; isDirectory: () => boolean; isFile: () => boolean; nlink: number; dev: number; ino: number; size: number }; full: string; name: string }
async function statEntry(dir: string, name: string): Promise<Statged> {
  const full = path.join(dir, name);
  const st = await fs.lstat(full);
  await hooks.afterLstat?.(full);
  return { st, full, name };
}

const insideOf = (at: string, root: string): boolean => at === root || at.startsWith(root + path.sep);
const CHANGED = "That folder changed while Home was reading it, so the copy stopped. Try the import again.";

/** Opens one file without following a link, then checks that the real path is still inside the source and is the file that was opened (the
 * lib/workspaceFs.ts pattern, rule 14). A file or parent folder swapped for a link after the walk inspected it stops the copy. */
async function readFileNoFollow(at: string, realSource: string): Promise<Buffer> {
  const handle = await fs.open(at, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK).catch(() => { throw new ImportRefusal("changed_while_opening", CHANGED); });
  try {
    const info = await handle.stat();
    const real = await fs.realpath(at).catch(() => { throw new ImportRefusal("changed_while_opening", CHANGED); });
    const now = await fs.stat(real).catch(() => { throw new ImportRefusal("changed_while_opening", CHANGED); });
    if (!info.isFile() || !insideOf(real, realSource) || now.ino !== info.ino || now.dev !== info.dev) throw new ImportRefusal("changed_while_opening", CHANGED);
    const buffer = Buffer.alloc(info.size + 1); let filled = 0;
    while (filled < buffer.length) {
      const { bytesRead } = await handle.read(buffer, filled, buffer.length - filled, filled);
      if (bytesRead === 0) break;
      filled += bytesRead;
    }
    return Buffer.from(buffer.subarray(0, filled));
  } finally { await handle.close(); }
}

/** Copies `source` into `destination`, keeping its shape. Links, sockets, devices and anything on another device are counted and left out; the rule 11 names
 * are filtered; the rule 12 limits stop the copy and remove the partial result. Returns what landed and the manifest entries. */
export async function copyFolder(source: string, destination: string, limits: ImportLimits = {}): Promise<CopyCounts> {
  const maxFiles = limits.max_files ?? IMPORT_LIMITS.max_files;
  const maxBytes = limits.max_bytes ?? IMPORT_LIMITS.max_bytes;
  const maxFileBytes = limits.max_file_bytes ?? IMPORT_LIMITS.max_file_bytes;
  const maxDepth = limits.max_depth ?? IMPORT_LIMITS.max_depth;
  const cap = storageCap();
  const rootStat = await fs.lstat(source).catch(() => null);
  if (!rootStat) throw new ImportRefusal("not_there", "That folder is not there any more. Pick another folder, then try again.");
  const realSource = await fs.realpath(source);
  await makeDirAsync(destination, { recursive: true });
  const counts: CopyCounts = { files: 0, skipped: 0, excluded: 0, bytes: 0, manifest: [] };
  const started = Date.now();
  try {
    await walk(source, "", 1, rootStat.dev);
    if (counts.bytes > cap) throw new ImportRefusal("storage_cap", `The copy needs ${kb(counts.bytes)} and your storage cap is ${kb(cap)}. Delete something you no longer need, or raise the cap under Settings, System, Storage and backups, then try again.`);
    return counts;
  } catch (e) {
    await fs.rm(destination, { recursive: true, force: true });
    throw e;
  }

  async function walk(dir: string, relative: string, depth: number, sourceDev: number): Promise<void> {
    if (depth > maxDepth) throw new ImportRefusal("too_deep", `Home reads ${maxDepth} levels of folders. Move the deep folders up one level, then try again.`);
    if (Date.now() - started > (limits.timeout_ms ?? IMPORT_LIMITS.timeout_ms)) throw new ImportRefusal("took_too_long", "The copy took longer than a minute. Pick a smaller folder, then try again.");
    const realDir = await fs.realpath(dir).catch(() => null);
    if (realDir === null || !insideOf(realDir, realSource)) throw new ImportRefusal("changed_while_opening", CHANGED);
    const listed = await fs.readdir(dir, { withFileTypes: true });
    listed.sort((a, b) => a.name.localeCompare(b.name));
    const inspected: Statged[] = [];
    for (const entry of listed) inspected.push(await statEntry(dir, entry.name));
    for (const item of inspected) {
      const childRelative = relative ? `${relative}/${item.name}` : item.name;
      if (excludedName(item.name)) { counts.excluded++; continue; }
      if (item.st.isSymbolicLink()) { counts.skipped++; continue; }
      if (item.st.isDirectory()) { await walk(item.full, childRelative, depth + 1, sourceDev); continue; }
      if (!item.st.isFile()) { counts.skipped++; continue; } // sockets, devices and pipes
      if (item.st.dev !== sourceDev) { counts.skipped++; continue; } // another disk mounted inside the folder
      if (item.st.nlink > 1) { counts.skipped++; continue; } // a hard link can name a file outside the folder (rule 14)
      if (item.name.toLowerCase() === ".gitmodules") throw new ImportRefusal("submodules", SUBMODULE_REFUSAL);
      if (item.st.size > maxFileBytes) throw new ImportRefusal("file_too_large", `${childRelative} is ${kb(item.st.size)}, over the ${kb(maxFileBytes)} a single file may hold. Split it or leave it out, then try again.`);
      if (counts.files + 1 > maxFiles) throw new ImportRefusal("too_many_files", `That folder holds more than ${maxFiles} files. Leave some out, then try again.`);
      const body = await readFileNoFollow(item.full, realSource);
      if (body.byteLength > maxFileBytes) throw new ImportRefusal("file_too_large", `${childRelative} is ${kb(body.byteLength)}, over the ${kb(maxFileBytes)} a single file may hold. Split it or leave it out, then try again.`);
      if (counts.bytes + body.byteLength > maxBytes) throw new ImportRefusal("too_big", `The copy needs more than ${kb(maxBytes)} in all. Leave some files out, then try again.`);
      const target = path.join(destination, childRelative);
      await makeDirAsync(path.dirname(target), { recursive: true });
      await fs.writeFile(target, body);
      counts.files++; counts.bytes += body.byteLength;
      counts.manifest.push({ relative: childRelative, sha256: createHash("sha256").update(body).digest("hex"), bytes: body.byteLength });
    }
  }
}

/** Runs one git child with the fixed protections of lib/gitHost.ts (hooks off, no file monitor, no filters) and returns its stdout. */
async function git(cwd: string, args: string[]): Promise<string> {
  const env = gitChildEnv(cwd, gitChildConfig({}));
  const proc = Bun.spawn(["git", ...args], { cwd, env, stdout: "pipe", stderr: "pipe" });
  const [out, err] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
  if (proc.exitCode !== 0) throw new ImportRefusal("git_failed", `Git could not finish (${args[0] ?? "git"}): ${(err.trim() || out.trim() || "no detail").slice(0, 300)}. Check that git is installed, then try again.`);
  return out;
}

/** Gives the copy its own history: one baseline commit on the base branch, then the session branch, with hooks off (rule 15). Original history is not carried. */
export async function initBaseline(work: string, options: { baseBranch: string; workBranch: string }): Promise<{ base_branch: string }> {
  const { baseBranch, workBranch } = options;
  await git(work, ["init", "-q", "--initial-branch", baseBranch]);
  // Written into the repository itself, so every later git run in this workspace inherits it whatever environment it starts from.
  await git(work, ["config", "core.hooksPath", "/dev/null"]);
  await git(work, ["config", "core.fsmonitor", "false"]);
  await git(work, ["add", "-A", "--"]);
  await git(work, ["-c", "user.name=MaiPai Home", "-c", "user.email=home@localhost", "commit", "-q", "--allow-empty", "-m", "Baseline copied from the person's folder", "--no-verify"]);
  await git(work, ["checkout", "-q", "-b", workBranch]);
  await scanTree(work, "HEAD");
  return { base_branch: baseBranch };
}

/** Writes the manifest beside the sandbox mount, never inside it (rule 15), and returns where it went. */
export async function writeManifest(sessionDir: string, manifest: ManifestEntry[]): Promise<string> {
  const target = path.join(sessionDir, "manifest.json");
  await makeDirAsync(sessionDir, { recursive: true });
  await fs.writeFile(target, JSON.stringify({ files: manifest }, null, 2));
  return target;
}

/** The credential check of lib/codingUpload.ts, run per text file (rule 13). Returns the findings with their line numbers. */
function credentialsIn(relative: string, body: Buffer): SecretFinding[] {
  if (!isTextish(relative)) return [];
  const text = body.toString("utf8");
  if (redactCredentials(text).found === 0) return [];
  const line = text.split("\n").findIndex((l) => redactCredentials(l).found > 0) + 1;
  return [{ path: relative, line: line > 0 ? line : 1 }];
}

/** Copies a folder into a session's workspace, gives it its baseline and writes the manifest outside the mount. Throws with the offending path and line when
 * the secret check finds something (rule 13), and removes the partial workspace when a limit stops the copy (rule 12). */
export async function seedWorkspace(input: { personId: string; sessionId: string; source: string; relative?: string; baseBranch?: string; workBranch?: string }): Promise<{ scan: string; files: number; bytes: number; skipped: number; relative: string }> {
  const baseBranch = input.baseBranch ?? "main";
  const workBranch = input.workBranch ?? "code/main";
  const relative = input.relative ?? path.basename(input.source);
  const workspace = codingWorkspace(input.personId, input.sessionId);
  const counts = await copyFolder(input.source, workspace);
  try {
  // The cap is the person's total across sessions, not one copy (rule 12).
  const held = await heldBytes(input.personId, workspace);
  const over = capRefusalText(held, counts.bytes, "copy"); if (over) throw new ImportRefusal("storage_cap", over);
  const findings: SecretFinding[] = [];
  for (const entry of counts.manifest) findings.push(...credentialsIn(entry.relative, await fs.readFile(path.join(workspace, entry.relative))));
  await initBaseline(workspace, { baseBranch, workBranch });
  const scanned = await activeScanner()({ dir: workspace, ref: `refs/heads/${workBranch}` });
  const all = [...findings, ...scanned];
  if (all.length > 0) {
    await fs.rm(workspace, { recursive: true, force: true });
    const first = all[0]!;
    throw new ImportRefusal("secret_found", `The secret check found ${all.length === 1 ? "a secret" : `${all.length} secrets`} in the copied folder, first at ${first.path} line ${first.line}. Remove ${all.length === 1 ? "it" : "them"}, then start the session again.`);
  }
  await writeManifest(path.dirname(workspace), counts.manifest);
  recordCodingEvent({ sessionId: input.sessionId, personId: input.personId, kind: FOLDER_IMPORT_KINDS.imported, detail: { relative, files: counts.files, bytes: counts.bytes, skipped: counts.skipped, scan: "clean" } });
  appendLogLine(`coding.folder_imported session=${input.sessionId} person=${input.personId} files=${counts.files} bytes=${counts.bytes} skipped=${counts.skipped} scan=clean`);
  return { scan: "clean", files: counts.files, bytes: counts.bytes, skipped: counts.skipped, relative };
  } catch (e) {
    // A half-made workspace is never left behind: the next message would take it for the person's files.
    await fs.rm(workspace, { recursive: true, force: true });
    if (e instanceof GitHostError) throw new ImportRefusal("unsupported_repo", e.message);
    throw e;
  }
}

const GONE = "That folder is not there any more, so the session starts empty. Pick another folder in your projects folder.";

/** Seeds the workspace of a session whose repository is a hub folder, before the sandbox starts (rules 15, 16). It happens once: the manifest beside the
 * workspace marks a seeded session, so a restarted sandbox never copies the folder over the agent's work. A repository session seeds nothing. */
export async function seedWorkspaceForSession(personId: string, sessionId: string): Promise<{ ok: boolean; seeded?: boolean; message?: string }> {
  const row = getSessionRow(personId, sessionId);
  if (!row) return { ok: false, message: "That session was not found. It may have been deleted, so start it again." };
  const repo = row.repo as { kind?: string; path?: string; base_branch?: string; work_branch?: string };
  if (repo.kind !== "hub_folder") return { ok: true, seeded: false };
  if (await fs.lstat(path.join(path.dirname(codingWorkspace(personId, sessionId)), "manifest.json")).then(() => true, () => false)) return { ok: true, seeded: false };
  const stored = parseStoredRepoPath(repo.path);
  // The same walk and deny list as browsing, with the person's access as it is now (rules 5, 10).
  const target = stored ? resolveBrowseTarget(personId, stored.relative) : null;
  if (!stored || !target?.ok) {
    const message = target && !target.ok && target.status !== 404 ? target.error : GONE;
    recordRefusedImport(personId, sessionId, "not_there");
    appendCodingMessage({ sessionId, personId, role: "system", parts: [{ type: "notice", text: message }] });
    return { ok: false, message };
  }
  try {
    await seedWorkspace({ personId, sessionId, source: target.dir, relative: stored.relative, baseBranch: repo.base_branch, workBranch: repo.work_branch });
  } catch (e) {
    if (e instanceof ImportRefusal) {
      recordRefusedImport(personId, sessionId, e.reason);
      appendCodingMessage({ sessionId, personId, role: "system", parts: [{ type: "notice", text: e.message }] });
    } else if (secretCheckTrouble(e)) {
      // The secret check could not run (not installed, or it gave no answer): the person reads the same plain sentence the upload gives, in the session.
      recordRefusedImport(personId, sessionId, `secret_check_${secretCheckTrouble(e)!.secretCheck}`);
      appendCodingMessage({ sessionId, personId, role: "system", parts: [{ type: "notice", text: e instanceof Error ? e.message : String(e) }] });
    }
    throw e;
  }
  return { ok: true, seeded: true };
}

/** Records a refused import: one audit row with the reason code and one household log line carrying ids and the code only (rules 6a, 23). */
export function recordRefusedImport(personId: string, sessionId: string, reason: string): void {
  recordCodingEvent({ sessionId, personId, kind: FOLDER_IMPORT_KINDS.refused, detail: { reason } });
  appendLogLine(`coding.folder_refused session=${sessionId} person=${personId} reason=${reason}`);
}

interface Budget { entries: number; bytes: number; maxEntries: number; maxBytes: number; maxFileBytes: number }
function charge(budget: Budget, name: string, size: number): void {
  if (size > budget.maxFileBytes) throw new ImportRefusal("file_too_large", `${name} is ${kb(size)}, over the ${kb(budget.maxFileBytes)} a single file may hold. Leave it out, then upload again.`);
  budget.entries += 1; budget.bytes += size;
  if (budget.entries > budget.maxEntries) throw new ImportRefusal("too_many_files", `That upload holds more than ${budget.maxEntries} files. Leave some out, then upload again.`);
  if (budget.bytes > budget.maxBytes) throw new ImportRefusal("too_big", `The upload unpacks to more than ${kb(budget.maxBytes)}. Leave some files out, then upload again.`);
}
const unsafeName = (name: string): boolean => name.startsWith("/") || name.includes("\\") || name.includes("\0") || /^[A-Za-z]:/.test(name) || name.split("/").includes("..");
const ESCAPES = (name: string): ImportRefusal => new ImportRefusal("escapes", `${name} points outside the upload folder, so Home did not unpack it. Repack the archive with plain relative paths, then upload again.`);

/** Unpacks one archive into `into`: a .zip through the EPUB reader's zip parser, anything else through tar. Every entry is checked, and the size and count
 * limits are applied, before anything is written (rules 7, 12). */
async function unpackArchive(file: string, filename: string, into: string, budget: Budget): Promise<void> {
  if (filename.toLowerCase().endsWith(".zip")) {
    const zip = await openZip(file);
    if (!zip) throw new ImportRefusal("bad_archive", "That ZIP file could not be read. Choose another archive, then try again.");
    for (const name of zip.names()) {
      if (unsafeName(name)) throw ESCAPES(name);
      if (name.endsWith("/")) continue;
      const body = await zip.read(name, budget.maxFileBytes);
      if (body === null) throw new ImportRefusal("file_too_large", `${name} could not be unpacked within the ${kb(budget.maxFileBytes)} a single file may hold. Leave it out, then upload again.`);
      charge(budget, name, body.length);
      const target = path.join(into, cleanEntry(name));
      await makeDirAsync(path.dirname(target), { recursive: true });
      await fs.writeFile(target, body);
    }
    return;
  }
  let refused: ImportRefusal | null = null;
  await tar.list({ file, onReadEntry: (entry) => {
    if (refused) return;
    try {
      if (unsafeName(entry.path)) throw ESCAPES(entry.path);
      if (entry.type !== "File" && entry.type !== "Directory" && entry.type !== "OldFile") throw new ImportRefusal("link_entry", `${entry.path} is a link or a special file, so Home did not take the archive. Replace it with a plain file, then upload again.`);
      if (entry.type !== "Directory") charge(budget, entry.path, entry.size);
    } catch (e) { refused = e as ImportRefusal; }
  } });
  if (refused) throw refused;
  await tar.extract({ file, cwd: into });
}

/** An archive entry name: an absolute path, a NUL and a backslash are cleaned and a leading "./" simply drops away. A ".." component refuses the upload (rule 7). */
function cleanEntry(name: string): string {
  const cleaned = name.replace(/\\/g, "/").replace(/\0/g, "");
  const parts = cleaned.split("/").filter((part) => part !== "" && part !== ".");
  if (parts.length === 0) return "file";
  if (parts.includes("..")) throw new ImportRefusal("escapes", `${name} climbs out of the upload folder, so Home did not unpack it. Repack the archive without ".." in the path, then upload again.`);
  return parts.join("/");
}

/** Puts an uploaded folder or archive into a new subfolder of the person's projects folder (rules 7, 8). An existing folder is never replaced. */
export async function uploadIntoProjects(personId: string, input: { folder: string; files?: { name: string; bytes: Uint8Array }[]; archive?: { filename: string; bytes: Uint8Array }; limits?: ImportLimits }): Promise<UploadResult> {
  const folder = input.folder.normalize("NFC").trim();
  if (!folder || folder === "." || folder === ".." || /[\0\\/]/.test(folder) || /^[A-Za-z]:/.test(folder)) {
    throw new ImportRefusal("bad_folder_name", "That folder name is not valid. Use a plain name such as \"thermostat\", without slashes, then try again.");
  }
  const root = ensureProjectsRoot(personId);
  const target = path.join(root, folder);
  const taken = (): Promise<boolean> => fs.lstat(target).then(() => true, () => false);
  const exists = new ImportRefusal("already_exists", `A folder named ${folder} is already in your projects folder. Rename it or pick another name, then upload again.`);
  if (await taken()) throw exists;
  const limits = { ...IMPORT_LIMITS, ...input.limits };
  const budget: Budget = { entries: 0, bytes: 0, maxEntries: limits.max_files, maxBytes: limits.max_bytes, maxFileBytes: limits.max_file_bytes };
  // Staging sits beside the projects folder: the archive, what it unpacks to, and the filtered copy that is scanned before it moves into place (rule 8).
  const staging = path.join(codingWorkspaceRoot(), personId, `.import-staging-${randomUUID()}`);
  const unpacked = path.join(staging, "unpacked");
  const clean = path.join(staging, "clean");
  await makeDirAsync(unpacked, { recursive: true });
  try {
    if (input.archive) {
      const file = path.join(staging, "archive.bin");
      await fs.writeFile(file, input.archive.bytes);
      await unpackArchive(file, input.archive.filename, unpacked, budget);
    }
    for (const file of input.files ?? []) {
      if (unsafeName(file.name)) throw ESCAPES(file.name);
      charge(budget, file.name, file.bytes.byteLength);
      const out = path.join(unpacked, cleanEntry(file.name));
      await makeDirAsync(path.dirname(out), { recursive: true });
      await fs.writeFile(out, file.bytes);
    }
    if ((await fs.readdir(unpacked)).length === 0) throw new ImportRefusal("empty_upload", "Nothing came with that upload. Choose a folder or one archive, then try again.");
    const counts = await copyFolder(unpacked, clean, input.limits);
    const findings: SecretFinding[] = [];
    for (const entry of counts.manifest) findings.push(...credentialsIn(entry.relative, await fs.readFile(path.join(clean, entry.relative))));
    // gitleaks reads history, so the filtered copy gets a throwaway baseline that is removed before the folder moves into place.
    await initBaseline(clean, { baseBranch: "main", workBranch: "upload-check" });
    findings.push(...await activeScanner()({ dir: clean, ref: "refs/heads/upload-check" }));
    if (findings.length > 0) {
      const first = findings[0]!;
      throw new ImportRefusal("secret_found", `The secret check found ${findings.length === 1 ? "a secret" : `${findings.length} secrets`} in the upload, first at ${first.path} line ${first.line}. Remove ${findings.length === 1 ? "it" : "them"}, then upload again.`);
    }
    await fs.rm(path.join(clean, ".git"), { recursive: true, force: true });
    if (await taken()) throw exists;
    await fs.rename(clean, target);
    return { ...counts, path: folder, scan: "clean" };
  } catch (e) {
    if (e instanceof GitHostError) throw new ImportRefusal("unsupported_repo", e.message);
    throw e;
  } finally {
    await fs.rm(staging, { recursive: true, force: true });
  }
}
