// H1 of docs/plans/hub-folder-picker-safety-2026-12-16.md: each person's own projects folder and the safe browse behind it. Rules 2, 4, 5, 6 and 10:
// one root per person, `<coding root>/<person>/projects`, created on first use; a runtime deny list with exactly one exemption (that folder and what is
// inside it); a parser for the stored form `projects/<relative>`; and a realpath walk that refuses a link in any component. The system-root refusal is
// reused from lib/folderBrowse.ts, never copied. No log line here holds a name or a path (rule 6a).
import { chmodSync, existsSync, lstatSync, mkdirSync, readdirSync, realpathSync, type Dirent } from "node:fs";
import { homedir } from "node:os";
import { join, sep } from "node:path";
import { classDir, dataDir, repoRoot } from "@/lib/paths";
import { DATA_CLASSES } from "@/lib/dataClasses";
import { codingWorkspaceRoot } from "@/lib/codingShare";
import { listNasMounts } from "@/lib/nasMounts";
import { refusedReason } from "@/lib/folderBrowse";
import { stackDataDir } from "@/lib/localStackService";

export interface BrowseFolderRow { name: string; has_git: boolean }
export type BrowseTarget = { ok: true; dir: string; relative: string } | { ok: false; status: 400 | 403 | 404; error: string };

/** Where this person's projects folder lives (rule 2). The person id comes from the session, never the request. */
export function projectsRootFor(personId: string): string {
  return join(codingWorkspaceRoot(), personId, "projects");
}

function realpathOrSelf(path: string): string {
  try { return realpathSync(path); } catch { return path; }
}

/** macOS and Windows disks ignore letter case, so a comparison that did not would let "NAS" walk past an entry for "nas". */
const fold = (path: string): string => (process.platform === "darwin" || process.platform === "win32" ? path.toLowerCase() : path);

function samePathOrInside(pathIn: string, rootIn: string): boolean {
  const path = fold(pathIn);
  const root = fold(rootIn);
  return path === root || path.startsWith(root.endsWith(sep) ? root : root + sep);
}

/** A refusal written for the person; any other error's text can carry a host path and is never shown (rule 10). */
class ProjectsRootError extends Error {}

/** Creates the person's projects folder on first use (rule 4), readable and writable by the hub's account only, and returns its realpath. A link in its
 * place is refused (rule 5). */
export function ensureProjectsRoot(personId: string): string {
  const root = projectsRootFor(personId);
  // One level at a time, checked before it is used: a link in either place is refused before anything is created or changed behind it (rule 5).
  mkdirSync(codingWorkspaceRoot(), { recursive: true });
  let dir = codingWorkspaceRoot();
  for (const part of [personId, "projects"]) {
    dir = join(dir, part);
    try { mkdirSync(dir); } catch (error) { if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error; }
    const st = lstatSync(dir);
    if (st.isSymbolicLink()) throw new ProjectsRootError(`The "${part}" folder is a link. Replace it with a real folder, then browse again.`);
    if (!st.isDirectory()) throw new ProjectsRootError(`The "${part}" folder is not a folder. Remove whatever sits in its place, then browse again.`);
  }
  chmodSync(root, 0o700);
  const real = realpathSync(root);
  return real;
}

/** Splits the stored form `projects/<relative>` (rule 17) in one place; anything else is bad input and gets null. */
export function parseStoredRepoPath(stored: unknown): { relative: string } | null {
  if (typeof stored !== "string") return null;
  const slash = stored.indexOf("/");
  if (slash <= 0 || stored.slice(0, slash) !== "projects") return null;
  const relative = stored.slice(slash + 1);
  if (!relative || relative.includes("\0") || relative.includes("\\")) return null;
  if (relative.split("/").includes("..")) return null;
  return { relative };
}

interface DenyEntry { label: string; path: string }

/** The deny list, computed at runtime from the live layout (rule 6). Adding an entry is allowed; removing one needs the architect. */
function denyEntries(): DenyEntry[] {
  const home = homedir();
  return [
    { label: "the Home data directory", path: dataDir },
    ...DATA_CLASSES.map((c) => ({ label: `the ${c.title} folder`, path: classDir(c.id) })),
    { label: "the keystore", path: join(dataDir, "keys") },
    { label: "MaiPai Home's program folder", path: repoRoot },
    { label: "the Stack's data directory", path: stackDataDir() },
    { label: "the coding workspace root", path: codingWorkspaceRoot() },
    ...listNasMounts().map((m) => ({ label: "a NAS mount", path: m.path })),
    { label: "the SSH keys folder", path: join(home, ".ssh") },
    { label: "the AWS credentials folder", path: join(home, ".aws") },
    { label: "the config folder", path: join(home, ".config") },
    { label: "the GnuPG folder", path: join(home, ".gnupg") },
    { label: "the Library folder", path: join(home, "Library") },
  ];
}

/** Why a real absolute path may not be offered around the person's projects folder, or null when it may. Exactly one exemption (rule 6): the signed-in
 * person's projects folder and what is inside it are exempt from the entries that contain it; nothing above it and no sibling is exempt, and a denied
 * path that lies inside it (a NAS mount, say) is still refused. */
export function deniedReason(realPathInput: string, personId: string): string | null {
  const realPath = realpathOrSelf(realPathInput);
  const rootReal = realpathOrSelf(projectsRootFor(personId));
  const insideRoot = samePathOrInside(realPath, rootReal);
  const systemRefusal = refusedReason(realPath);
  if (systemRefusal && !insideRoot) return systemRefusal;
  for (const entry of denyEntries()) {
    const entryReal = realpathOrSelf(entry.path);
    if (!samePathOrInside(realPath, entryReal)) continue;
    if (samePathOrInside(rootReal, entryReal)) {
      // The entry contains the projects root: inside it is exempt, above it is not.
      if (insideRoot) continue;
      return `${entry.label[0]!.toUpperCase()}${entry.label.slice(1)} sits above your projects folder here. Open a folder inside your projects folder instead.`;
    }
    // An entry inside the projects root (a NAS mount, say) is refused even within it.
    return `This spot is ${entry.label}. Pick another folder inside your projects folder.`;
  }
  return null;
}

/** Validates the relative input of rule 10: an absolute path, "..", a NUL, a backslash or a drive letter is refused. Empty means the root. Normalized to NFC. */
function normalizeRelative(requested: string | undefined): string | null {
  const raw = (requested ?? "").normalize("NFC");
  if (raw.includes("\0")) return null;
  if (raw.startsWith("/") || /^[A-Za-z]:/.test(raw)) return null;
  if (raw.includes("\\")) return null;
  const parts = raw.split("/");
  if (parts.includes("..")) return null;
  const cleaned = parts.filter((part) => part.length > 0);
  return cleaned.join("/");
}

/** Resolves the browse target (rule 10): creates the root on first use, walks the relative path component by component and refuses a link in any of them. */
export function resolveBrowseTarget(personId: string, requested: string | undefined): BrowseTarget {
  const relative = normalizeRelative(requested);
  if (relative === null) {
    return { ok: false, status: 400, error: "That path is not valid. Send a relative path such as \"thermostat/firmware\", without an absolute path, \"..\", a NUL or a backslash, and browse again." };
  }
  let rootReal: string;
  try { rootReal = ensureProjectsRoot(personId); }
  catch (error) {
    const why = error instanceof ProjectsRootError ? error.message : "Ask an admin to check the Code workspace folder in Settings, then browse again.";
    return { ok: false, status: 403, error: `Your projects folder is not usable yet. ${why}` };
  }
  let dir = rootReal;
  for (const part of relative.split("/")) {
    if (!part) continue;
    const next = join(dir, part);
    let st;
    try { st = lstatSync(next); }
    catch { return { ok: false, status: 404, error: "That folder is not there any more. Go back to your projects folder and pick another one." }; }
    if (st.isSymbolicLink()) return { ok: false, status: 403, error: "One folder along that path is a link. Replace the link with a real folder, then browse again." };
    if (!st.isDirectory()) return { ok: false, status: 400, error: "That is a file, not a folder. Pick a folder from the list instead." };
    dir = next;
  }
  const refusal = deniedReason(dir, personId);
  if (refusal) return { ok: false, status: 403, error: refusal };
  return { ok: true, dir, relative };
}

/** Subfolders only, dot folders hidden, links skipped, capped at 500, each with `has_git` (rule 10). Never a file name. */
export function listBrowseFolders(dir: string, personId: string): BrowseFolderRow[] {
  let entries: Dirent[];
  try { entries = readdirSync(dir, { withFileTypes: true }); }
  catch { return []; }
  entries.sort((a, b) => a.name.localeCompare(b.name));
  const rows: BrowseFolderRow[] = [];
  for (const entry of entries) {
    if (rows.length >= 500) break;
    if (entry.name.startsWith(".")) continue;
    const full = join(dir, entry.name);
    let st;
    try { st = lstatSync(full); } catch { continue; }
    if (st.isSymbolicLink() || !st.isDirectory()) continue;
    if (deniedReason(full, personId)) continue;
    rows.push({ name: entry.name, has_git: existsSync(join(full, ".git")) });
  }
  return rows;
}