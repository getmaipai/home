// CODE-APP-01: what the Code app's Changes and Files tabs read from a session's workspace. Both need Coding access and the session to be the person's own.
// Changes come from a clean copy of the committed branch (lib/gitHost.ts, hooks and filters off); Files go through the link-safe reader (lib/workspaceFs.ts),
// so a link in the workspace never leads outside it. Content is size-capped, a binary file is refused, and credentials are removed from what is shown.
import { changesSinceLastMessage } from "@/lib/codingCheckpoints";
import { computerChanges, computerRead, computerSearch, computerTree } from "@/lib/codingComputerHistory";
import { computerOfEnvironment } from "@/lib/codingComputers";
import { readFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { codingWorkspace } from "@/lib/codingShare";
import { CodingSessionError, codingSessionRefusal, getSessionRow } from "@/lib/codingSessions";
import { diffBranchAgainstBase, GitHostError, type BranchDiff } from "@/lib/gitHost";
import { WorkspacePathError } from "@/lib/workspaceFs";
import { folderRead, folderSearch, folderTree, SEARCH_RESULT_CAP, type Listing, type TreeEntry } from "@/lib/codingFolderBrowse";
import { redactCredentials } from "@/lib/codingRedact";
import { replayAgentServing } from "@/lib/codingReplay";
import { replayChangesOf } from "@/lib/codingReplayFixtures";
import type { PersonRow } from "@/types";

export const FILE_VIEW_CAP = 256 * 1024;
export const FILE_DOWNLOAD_CAP = 5 * 1024 * 1024;
export { SEARCH_RESULT_CAP, type TreeEntry };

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

const onComputer = (row: { environmentId: string }): boolean => computerOfEnvironment(row.environmentId) !== null;

export async function sessionTree(person: PersonRow, sessionId: string): Promise<Listing> {
  const row = ownedSession(person, sessionId);
  if (onComputer(row)) return computerTree(sessionId);
  try { return await folderTree(codingWorkspace(person.id, sessionId)); } catch (e) {
    if (e instanceof WorkspacePathError) return { entries: [], truncated: false };
    return plain(e);
  }
}

export async function sessionFileSearch(person: PersonRow, sessionId: string, query: string): Promise<Listing> {
  const row = ownedSession(person, sessionId);
  if (!query.trim()) return { entries: [], truncated: false };
  if (onComputer(row)) return computerSearch(sessionId, query.trim());
  return folderSearch(codingWorkspace(person.id, sessionId), query);
}

/** One file of the session's folder, on the hub or on the person's computer, behind the same owner gate and the same folder guard. */
async function readSessionBytes(person: PersonRow, sessionId: string, relative: string, cap: number): Promise<{ bytes: Buffer; resolved: string }> {
  const row = ownedSession(person, sessionId);
  try { return onComputer(row) ? await computerRead(sessionId, relative, cap) : await folderRead(codingWorkspace(person.id, sessionId), relative, cap); } catch (e) { return plain(e); }
}

/** The bytes of one file (the preview reads through this). */
export const openSessionBytes = async (person: PersonRow, sessionId: string, relative: string, cap: number): Promise<Buffer> => (await readSessionBytes(person, sessionId, relative, cap)).bytes;

/** One text file of the session's folder, credentials removed: the one reader behind both the view and the download, so neither can do what the other refuses. */
async function readSessionText(person: PersonRow, sessionId: string, relative: string, cap: number): Promise<{ text: string; resolved: string }> {
  const { bytes, resolved } = await readSessionBytes(person, sessionId, relative, cap);
  if (bytes.subarray(0, 8000).includes(0)) throw new CodingSessionError("bad_input", "That file is not text, so Home does not show it here.");
  let text: string;
  try { text = new TextDecoder("utf-8", { fatal: true }).decode(bytes); } catch { throw new CodingSessionError("bad_input", "That file is not text, so Home does not show it here."); }
  return { text: redactCredentials(text).text, resolved };
}

export async function sessionFile(person: PersonRow, sessionId: string, relative: string): Promise<{ path: string; resolved: string; content: string }> {
  const { text, resolved } = await readSessionText(person, sessionId, relative, FILE_VIEW_CAP);
  return { path: relative, resolved, content: text };
}

export async function sessionDownload(person: PersonRow, sessionId: string, relative: string): Promise<{ filename: string; content: string }> {
  const { text } = await readSessionText(person, sessionId, relative, FILE_DOWNLOAD_CAP);
  return { filename: basename(relative), content: text };
}
