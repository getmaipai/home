// CODE-APP-01: what the Code app's Changes and Files tabs read from a session's workspace. Both need Coding access and the session to be the person's own.
// Changes come from a clean copy of the committed branch (lib/gitHost.ts, hooks and filters off); Files go through the link-safe reader (lib/workspaceFs.ts),
// so a link in the workspace never leads outside it. Content is size-capped, a binary file is refused, and credentials are removed from what is shown.
import { changesSinceLastMessage } from "@/lib/codingCheckpoints";
import { computerChanges } from "@/lib/codingComputerHistory";
import { computerOfEnvironment } from "@/lib/codingComputers";
import { readFile } from "node:fs/promises";
import { realpath } from "node:fs/promises";
import { basename, join, relative as relativeTo } from "node:path";
import { codingWorkspace } from "@/lib/codingShare";
import { CodingSessionError, codingSessionRefusal, getSessionRow } from "@/lib/codingSessions";
import { diffBranchAgainstBase, GitHostError, type BranchDiff } from "@/lib/gitHost";
import { listWorkspaceDir, readWorkspaceFile, resolveInsideWorkspace, WorkspacePathError } from "@/lib/workspaceFs";
import { redactCredentials } from "@/lib/codingRedact";
import { replayAgentServing } from "@/lib/codingReplay";
import { replayChangesOf } from "@/lib/codingReplayFixtures";
import type { PersonRow } from "@/types";

export const FILE_VIEW_CAP = 256 * 1024;
export const FILE_DOWNLOAD_CAP = 5 * 1024 * 1024;
const TREE_ENTRY_CAP = 1500;
const TREE_DEPTH_CAP = 8;
export const SEARCH_RESULT_CAP = 200;
const SEARCH_VISIT_CAP = 100_000;
const SEARCH_TIME_CAP_MS = 5_000;

export interface TreeEntry { path: string; name: string; depth: number; kind: "folder" | "file" }

export function ownedSession(person: PersonRow, sessionId: string) {
  const refusal = codingSessionRefusal(person);
  if (refusal) throw new CodingSessionError("not_allowed", refusal);
  const row = getSessionRow(person.id, sessionId);
  if (!row) throw new CodingSessionError("not_found", "That session was not found. It may have been deleted.");
  return row;
}

/** A session the dev seed wrote (provenance `dev-seed`), never a real one. */
export const isDemoSession = (row: { provenance: string }): boolean => row.provenance === "dev-seed";

const plain = (e: unknown): never => {
  if (e instanceof WorkspacePathError || e instanceof GitHostError) throw new CodingSessionError("bad_input", e.message);
  throw e;
};

export async function sessionChanges(person: PersonRow, sessionId: string, since?: "last_message"): Promise<BranchDiff & { available: boolean }> {
  const row = ownedSession(person, sessionId);
  if (since) return changesSinceLastMessage(sessionId);
  // The dev workbench has no workspace to read: the replay agent that plays its turns also answers for what the demo sessions changed.
  if (replayAgentServing() && isDemoSession(row)) return replayChangesOf(sessionId);
  if (computerOfEnvironment(row.environmentId)) return computerChanges(sessionId);
  const repo = row.repo as { base_branch?: string; work_branch?: string };
  if (!repo.base_branch || !repo.work_branch) return { available: false, files: [], diff: "", truncated: false };
  try {
    const result = await diffBranchAgainstBase({ workspace: codingWorkspace(person.id, sessionId), branch: repo.work_branch, baseBranch: repo.base_branch });
    return result ? { available: true, ...result, diff: redactCredentials(result.diff).text } : { available: false, files: [], diff: "", truncated: false };
  } catch (e) { return plain(e); }
}

/** CODE-UI-04: the branch the session's workspace is on, read from its own .git/HEAD; null when the workspace is not a git repository or HEAD is detached. */
export async function workspaceBranch(personId: string, sessionId: string): Promise<string | null> {
  try {
    const head = (await readFile(join(codingWorkspace(personId, sessionId), ".git", "HEAD"), "utf8")).trim();
    const match = /^ref: refs\/heads\/(.+)$/.exec(head);
    return match && match[1] ? match[1].slice(0, 200) : null;
  } catch { return null; }
}

export async function sessionTree(person: PersonRow, sessionId: string): Promise<{ entries: TreeEntry[]; truncated: boolean }> {
  ownedSession(person, sessionId);
  const root = codingWorkspace(person.id, sessionId);
  const entries: TreeEntry[] = []; let truncated = false;
  const walk = async (rel: string, depth: number): Promise<void> => {
    const list = (await listWorkspaceDir(root, rel === "" ? "." : rel)).filter((e) => e.name !== ".git" && (e.kind === "file" || e.kind === "dir"))
      .sort((a, b) => (a.kind === b.kind ? a.name.localeCompare(b.name) : a.kind === "dir" ? -1 : 1));
    for (const e of list) {
      if (entries.length >= TREE_ENTRY_CAP) { truncated = true; return; }
      const at = rel === "" ? e.name : `${rel}/${e.name}`;
      entries.push({ path: at, name: e.name, depth, kind: e.kind === "dir" ? "folder" : "file" });
      if (e.kind === "dir") { if (depth + 1 >= TREE_DEPTH_CAP) truncated = true; else await walk(at, depth + 1); }
    }
  };
  try { await walk("", 0); } catch (e) {
    if (e instanceof WorkspacePathError) return { entries: [], truncated: false };
    return plain(e);
  }
  return { entries, truncated };
}

/** Files whose path holds `query`, from the whole folder (no tree caps): names only, breadth first so the shallow ones come first, node_modules last.
 * `truncated` when a cap stopped it. .git is left out in any case and a link is never followed or listed. */
export async function sessionFileSearch(person: PersonRow, sessionId: string, query: string): Promise<{ entries: TreeEntry[]; truncated: boolean }> {
  ownedSession(person, sessionId);
  const needle = query.trim().toLowerCase();
  const entries: TreeEntry[] = [];
  if (!needle) return { entries, truncated: false };
  const root = codingWorkspace(person.id, sessionId);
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
      const path = dir === "" ? e.name : `${dir}/${e.name}`;
      if (e.kind === "dir") (e.name === "node_modules" ? later : queue).push(path);
      else if (path.toLowerCase().includes(needle)) {
        if (entries.length >= SEARCH_RESULT_CAP) return { entries, truncated: true };
        entries.push({ path, name: e.name, depth: path.split("/").length - 1, kind: "file" });
      }
    }
  }
  return { entries, truncated: false };
}

/** The tree leaves .git out, so the readers do too: it can hold a remote's address with its sign-in. Judged on where the file really is, in any case. */
async function refuseGitRecords(root: string, relative: string): Promise<void> {
  const real = relativeTo(await realpath(root).catch(() => root), await resolveInsideWorkspace(root, relative));
  if (real.split("/").some((part) => part.toLowerCase() === ".git")) throw new CodingSessionError("bad_input", "That file is part of git's own records, so Home does not open it here. Pick a file from the list.");
}

/** The bytes of one file of the session's folder, behind the same gate and folder guard as the text read (the preview reads through this). */
export async function openSessionBytes(person: PersonRow, sessionId: string, relative: string, cap: number): Promise<Buffer> {
  ownedSession(person, sessionId);
  const root = codingWorkspace(person.id, sessionId);
  try { await refuseGitRecords(root, relative); return await readWorkspaceFile(root, relative, cap); } catch (e) { return plain(e); }
}

/** One text file of the session's folder, credentials removed: the one reader behind both the view and the download, so neither can do what the other refuses. */
async function readSessionText(person: PersonRow, sessionId: string, relative: string, cap: number): Promise<{ text: string; root: string }> {
  ownedSession(person, sessionId);
  const root = codingWorkspace(person.id, sessionId);
  await refuseGitRecords(root, relative);
  const buffer = await readWorkspaceFile(root, relative, cap);
  if (buffer.subarray(0, 8000).includes(0)) throw new CodingSessionError("bad_input", "That file is not text, so Home does not show it here.");
  let text: string;
  try { text = new TextDecoder("utf-8", { fatal: true }).decode(buffer); } catch { throw new CodingSessionError("bad_input", "That file is not text, so Home does not show it here."); }
  return { text: redactCredentials(text).text, root };
}

export async function sessionFile(person: PersonRow, sessionId: string, relative: string): Promise<{ path: string; resolved: string; content: string }> {
  try {
    const { text, root } = await readSessionText(person, sessionId, relative, FILE_VIEW_CAP);
    // Where the file really is, inside the folder: a folder link may point the clicked path somewhere else.
    const resolved = relativeTo(await realpath(root), await resolveInsideWorkspace(root, relative));
    return { path: relative, resolved, content: text };
  } catch (e) { return plain(e); }
}

export async function sessionDownload(person: PersonRow, sessionId: string, relative: string): Promise<{ filename: string; content: string }> {
  try {
    const { text } = await readSessionText(person, sessionId, relative, FILE_DOWNLOAD_CAP);
    return { filename: basename(relative), content: text };
  } catch (e) { return plain(e); }
}
