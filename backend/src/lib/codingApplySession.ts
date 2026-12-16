// The session side of "Apply to folder": a hub folder session's copy goes back into the person's own folder. lib/codingApply.ts holds the file work; this turns
// one session id into the four paths that work needs (source folder, workspace, manifest, journal dir), keeps two applies on the same folder apart with one
// lock per folder, and writes the audit row and the household log line the design asks for. Paths follow seedWorkspaceForSession in lib/codingImport.ts.
import { promises as fs } from "node:fs";
import path from "node:path";
import { applyPlan, ApplyRefusal, planApply, undoApply, type ApplyPlan } from "@/lib/codingApply";
import { codingWorkspace } from "@/lib/codingShare";
import { parseStoredRepoPath, resolveBrowseTarget } from "@/lib/codingImportRoots";
import { recordCodingEvent } from "@/lib/codingEvents";
import { appendLogLine } from "@/lib/log";
import { CodingSessionError, getSessionRow } from "@/lib/codingSessions";
import type { ManifestEntry } from "@/lib/codingImport";

/** What the person sees after a plan: the three lists plus whether a finished apply already sits behind them. */
export interface SessionApplyPlan extends ApplyPlan { applied: boolean }

interface SessionPaths { source: string; workspace: string; sessionDir: string; journalDir: string }

/** One lock per source folder: two sessions taken from the same folder cannot write into it at once. */
const running = new Set<string>();

/** The four paths of one hub folder session. The session must exist, be a hub folder session and not be working right now; the folder must still be there. */
function pathsFor(personId: string, sessionId: string): SessionPaths {
  const row = getSessionRow(personId, sessionId);
  if (!row) throw new CodingSessionError("not_found", "That session was not found. It may have been deleted, so open the session again before applying.");
  const repo = row.repo as { kind?: string; path?: string };
  if (repo.kind !== "hub_folder") throw new CodingSessionError("busy", "This session did not start from one of your folders, so there is nothing to apply into. Start a session from a folder in your projects folder instead.");
  if (row.state === "working") throw new CodingSessionError("busy", "The session is still working, so its copy is not settled yet. Wait for it to finish, then apply again.");
  const workspace = codingWorkspace(personId, sessionId);
  const sessionDir = path.dirname(workspace);
  const stored = parseStoredRepoPath(repo.path);
  const target = stored ? resolveBrowseTarget(personId, stored.relative) : null;
  if (!stored || !target?.ok) throw new CodingSessionError("not_found", target && !target.ok ? target.error : "That folder is not there any more. Pick another folder in your projects folder, then apply again.");
  return { source: target.dir, workspace, sessionDir, journalDir: path.join(sessionDir, "apply") };
}

/** Takes the folder's slot, or refuses with what to do next. Called before any await, so two applies on one folder never overlap. */
function take(source: string): void {
  if (running.has(source)) throw new CodingSessionError("busy", "Another apply is writing to that folder right now, so this one stopped. Wait for it to finish, then try again.");
  running.add(source);
}

/** The manifest lib/codingImport.ts wrote beside the sandbox mount, which is what makes a session a copy of the person's folder. */
async function manifestOf(sessionDir: string): Promise<ManifestEntry[]> {
  const raw = await fs.readFile(path.join(sessionDir, "manifest.json"), "utf8").catch(() => null);
  if (raw === null) throw new CodingSessionError("not_found", "This session has no copy of your folder yet, so there is nothing to apply. Open the session and let it copy the folder first.");
  return (JSON.parse(raw) as { files?: ManifestEntry[] }).files ?? [];
}

/** Records a refusal: one audit row with the reason code and one household log line carrying the code only, never a path or a name. */
function recordRefused(personId: string, sessionId: string, code: string): void {
  recordCodingEvent({ sessionId, personId, kind: "folder_apply_refused", detail: { reason: code } });
  appendLogLine(`coding.folder_apply_refused reason=${code}`);
}

/** Runs one file-side call and turns an ApplyRefusal into a refused row before it is rethrown. */
async function kept<T>(personId: string, sessionId: string, run: () => Promise<T>): Promise<T> {
  return run().catch((e: unknown) => {
    if (e instanceof ApplyRefusal) recordRefused(personId, sessionId, e.code);
    throw e;
  });
}

/** What would change in the person's folder, and whether a finished apply already sits there. */
export async function applyPlanFor(personId: string, sessionId: string): Promise<SessionApplyPlan> {
  const { workspace, sessionDir, journalDir } = pathsFor(personId, sessionId);
  const plan = await planApply(workspace, await manifestOf(sessionDir));
  const journal = JSON.parse(await fs.readFile(path.join(journalDir, "journal.json"), "utf8").catch(() => "null")) as { state?: string } | null;
  return { ...plan, applied: journal?.state === "done" };
}

/** Writes the session's changes into the person's folder and records the counts. An ApplyRefusal leaves a refused row behind and is rethrown. */
export async function applyFor(personId: string, sessionId: string): Promise<SessionApplyPlan> {
  const { source, workspace, sessionDir, journalDir } = pathsFor(personId, sessionId);
  take(source);
  try {
    const manifest = await manifestOf(sessionDir);
    const plan = await kept(personId, sessionId, () => applyPlan(source, workspace, manifest, journalDir));
    recordCodingEvent({ sessionId, personId, kind: "folder_apply", detail: { files: plan.added.length + plan.modified.length + plan.deleted.length, added: plan.added.length, deleted: plan.deleted.length } });
    return { ...plan, applied: true };
  } finally { running.delete(source); }
}

/** Puts the person's folder back the way the last finished apply left it. */
export async function undoFor(personId: string, sessionId: string): Promise<void> {
  const { source, journalDir } = pathsFor(personId, sessionId);
  take(source);
  try { await kept(personId, sessionId, () => undoApply(journalDir)); } finally { running.delete(source); }
}