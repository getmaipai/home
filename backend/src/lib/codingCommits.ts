// The Code panel's commit list: the last commits of the session's branch and one commit's changes. Read only, from the clean copy lib/gitHost.ts makes
// (hooks and the folder's own config never run); credentials are removed from everything shown, and no address of an author leaves.
import { ownedSession } from "@/lib/codingWorkspaceView";
import { codingWorkspace } from "@/lib/codingShare";
import { CodingSessionError } from "@/lib/codingSessions";
import { branchCommit, branchLog, GitHostError, type BranchCommit } from "@/lib/gitHost";
import { redactCredentials } from "@/lib/codingRedact";
import type { PersonRow } from "@/types";

const NOT_HERE = "That commit is not on this branch. Open the list again and pick one from it.";

function source(person: PersonRow, sessionId: string): { workspace: string; branch: string } | null {
  const row = ownedSession(person, sessionId);
  const repo = row.repo as { work_branch?: string };
  return repo.work_branch ? { workspace: codingWorkspace(person.id, sessionId), branch: repo.work_branch } : null;
}

const plain = (e: unknown): never => { if (e instanceof GitHostError) throw new CodingSessionError("bad_input", e.message); throw e; };

export async function sessionCommits(person: PersonRow, sessionId: string): Promise<{ available: boolean; commits: BranchCommit[] }> {
  const from = source(person, sessionId);
  try {
    const commits = from ? await branchLog(from) : null;
    if (!commits) return { available: false, commits: [] };
    return { available: true, commits: commits.map((c) => ({ ...c, subject: redactCredentials(c.subject).text, author: redactCredentials(c.author).text })) };
  } catch (e) { return plain(e); }
}

export async function sessionCommit(person: PersonRow, sessionId: string, commitId: string): Promise<{ diff: string; truncated: boolean }> {
  const from = source(person, sessionId);
  try {
    const found = from && /^[0-9a-f]{40}$/.test(commitId) ? await branchCommit({ ...from, commit: commitId, clean: (text) => redactCredentials(text).text }) : null;
    if (!found) throw new CodingSessionError("bad_input", NOT_HERE);
    return found;
  } catch (e) { return plain(e); }
}
