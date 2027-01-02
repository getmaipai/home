// The read-only walk of a session's folder, shared by the hub (its own workspaces, lib/codingWorkspaceView.ts) and the computer helper (helper/src/history.ts,
// a folder on a paired computer). Only node built-ins and the link-safe reader, so the helper can import it. .git is never listed, searched or read.
import { promises as fs } from "node:fs";
import path from "node:path";
import { listWorkspaceDir, readWorkspaceFile, resolveInsideWorkspace, WorkspacePathError } from "./workspaceFs";

export const TREE_ENTRY_CAP = 1500;
const TREE_DEPTH_CAP = 8;
export const SEARCH_RESULT_CAP = 200;
const SEARCH_VISIT_CAP = 100_000;
const SEARCH_TIME_CAP_MS = 5_000;

export interface TreeEntry { path: string; name: string; depth: number; kind: "folder" | "file" }
export interface Listing { entries: TreeEntry[]; truncated: boolean }

const GIT_RECORDS = "That file is part of git's own records, so Home does not open it here. Pick a file from the list.";
export const inGitRecords = (relative: string): boolean => relative.split(/[\\/]/).some((part) => part.toLowerCase() === ".git");
/** Judged on where the file really is, in any case: the tree leaves .git out, so the readers do too (it can hold a remote's address with its sign-in). */
function refuseGitRecords(real: string): void {
  if (inGitRecords(real)) throw new WorkspacePathError(GIT_RECORDS);
}

export async function folderTree(root: string): Promise<Listing> {
  const entries: TreeEntry[] = []; let truncated = false;
  const walk = async (rel: string, depth: number): Promise<void> => {
    const list = (await listWorkspaceDir(root, rel === "" ? "." : rel)).filter((e) => e.name.toLowerCase() !== ".git" && (e.kind === "file" || e.kind === "dir"))
      .sort((a, b) => (a.kind === b.kind ? a.name.localeCompare(b.name) : a.kind === "dir" ? -1 : 1));
    for (const e of list) {
      if (entries.length >= TREE_ENTRY_CAP) { truncated = true; return; }
      const at = rel === "" ? e.name : `${rel}/${e.name}`;
      entries.push({ path: at, name: e.name, depth, kind: e.kind === "dir" ? "folder" : "file" });
      if (e.kind === "dir") { if (depth + 1 >= TREE_DEPTH_CAP) truncated = true; else await walk(at, depth + 1); }
    }
  };
  await walk("", 0);
  return { entries, truncated };
}

/** Files whose path holds `query`, from the whole folder (no tree caps): names only, breadth first so the shallow ones come first, node_modules last.
 * `truncated` when a cap stopped it. A link is never followed or listed. */
export async function folderSearch(root: string, query: string): Promise<Listing> {
  const needle = query.trim().toLowerCase();
  const entries: TreeEntry[] = [];
  if (!needle) return { entries, truncated: false };
  const queue: string[] = [""]; const later: string[] = [];
  const stopAt = Date.now() + SEARCH_TIME_CAP_MS;
  let seen = 0;
  for (let at = 0; at < queue.length || later.length > 0; at++) {
    if (at >= queue.length) queue.push(...later.splice(0));
    const dir = queue[at]!;
    let list: Awaited<ReturnType<typeof listWorkspaceDir>>;
    // A folder the agent removed or swapped while this ran is skipped, not an error.
    try { list = await listWorkspaceDir(root, dir === "" ? "." : dir); } catch { continue; }
    for (const e of list.sort((a, b) => a.name.localeCompare(b.name))) {
      if (e.name.toLowerCase() === ".git" || (e.kind !== "file" && e.kind !== "dir")) continue;
      if (++seen > SEARCH_VISIT_CAP || Date.now() > stopAt) return { entries, truncated: true };
      const found = dir === "" ? e.name : `${dir}/${e.name}`;
      if (e.kind === "dir") (e.name === "node_modules" ? later : queue).push(found);
      else if (found.toLowerCase().includes(needle)) {
        if (entries.length >= SEARCH_RESULT_CAP) return { entries, truncated: true };
        entries.push({ path: found, name: e.name, depth: found.split("/").length - 1, kind: "file" });
      }
    }
  }
  return { entries, truncated: false };
}

/** One file's bytes, and where it really is inside the folder (a folder link may point the clicked path somewhere else). */
export async function folderRead(root: string, relative: string, cap: number): Promise<{ bytes: Buffer; resolved: string }> {
  const bytes = await readWorkspaceFile(root, relative, cap, refuseGitRecords);
  const resolved = path.relative(await fs.realpath(root), await resolveInsideWorkspace(root, relative));
  return { bytes, resolved };
}
