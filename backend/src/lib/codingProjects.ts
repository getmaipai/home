// CODE-PROJECT-01 (Phase 2 track 7, decision 13): Home owns projects and worktrees. A Project is a folder or repository in the person's own projects folder on
// this hub (`computer_id` null; another computer is refused until Home can run git there). Each Code session can have its own Worktree: a checkout on its own
// `maipai/...` branch under `<coding root>/<person>/worktrees/`, so the person's own checkout never moves. Home can show the changes, checkpoint and undo,
// commit, push and clean up. Every git call goes through lib/codingProjectGit.ts (lib/gitHost.ts's hardened runner); no path outside the projects folder is ever
// taken from a request, and no log line here holds a name, a path, an address or an id (rule 6a). Push uses the repository's own remote after the same tree and secret
// checks a session push gets.
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { and, eq, ne } from "drizzle-orm";
import { db } from "@/db";
import { codingProjects, codingWorktrees } from "@/db/schema";
import { CodingSessionError, getSessionRow, requireCodingAccess } from "@/lib/codingSessions";
import { recordCodingEvent } from "@/lib/codingEvents";
import { openPullRequestOnHost } from "@/lib/codingPullRequest";
import { pullRequestForWorktree, requirePullRequestAccess, upsertPullRequest } from "@/lib/codingPullRequestStore";
import { ensureProjectsRoot, parseStoredRepoPath, resolveBrowseTarget } from "@/lib/codingImportRoots";
import { activeScanner } from "@/lib/codingShare";
import { gitCredentialFor, listGitConnections, markGitConnectionFailing, type GitCredential } from "@/lib/gitConnections";
import { gitAllowsFileRemotes, GitHostError, runGit, scanTree, userFor } from "@/lib/gitHost";
import { getHubComputerLabel } from "@/lib/hubIdentity";
import { nextHlc } from "@/lib/hlc";
import { holdForRestore } from "@/lib/codingCheckpoints";
import { newCodingCheckpointId, newCodingProjectId, newCodingWorktreeId, randomSuffix } from "@/lib/id";
import { appendLogLine } from "@/lib/log";
import * as pg from "@/lib/codingProjectGit";
import type { PersonRow } from "@/types";

type ProjectRow = typeof codingProjects.$inferSelect;
type WorktreeRow = typeof codingWorktrees.$inferSelect;
const PROVENANCE = "Added in Home";
const NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;
const NETWORK_MS = 300_000;
const MAX_CHECKPOINTS = 50;
const now = (): string => new Date().toISOString();
const identOf = (person: PersonRow): pg.Ident => ({ name: (person.displayName || "MaiPai person").replace(/[<>\n]/g, "").slice(0, 80) || "MaiPai person", email: `${person.id}@home.invalid` });

/** A git failure becomes the person-readable refusal the routes already know how to send. */
async function guard<T>(work: () => Promise<T>): Promise<T> {
  try { return await work(); } catch (e) {
    if (e instanceof pg.ProjectGitError) throw new CodingSessionError(e.kind === "conflict" ? "busy" : e.kind === "not_found" ? "not_found" : "bad_input", e.message);
    if (e instanceof GitHostError) throw new CodingSessionError("bad_input", e.message);
    throw e;
  }
}

export interface ProjectWire { id: string; name: string; kind: "folder" | "repo"; computer_id: string | null; computer_name: string; path: string; remote_url: string | null; default_branch: string; current_branch: string | null; created_at: string }
export interface CheckpointWire { id: string; at: string; label: string; files: number }
export interface WorktreeWire { id: string; project_id: string; session_id: string | null; branch: string; base_branch: string; state: "active" | "finished" | "removed"; exists: boolean; checkpoints: CheckpointWire[]; pushed_at: string | null; created_at: string; finished_at: string | null }

// ---------------------------------------------------------------- lookups

function ownProject(person: PersonRow, id: string): ProjectRow {
  const row = db.select().from(codingProjects).where(and(eq(codingProjects.id, id), eq(codingProjects.personId, person.id))).get();
  if (!row) throw new CodingSessionError("not_found", "That project was not found. It may have been removed.");
  return row;
}
function ownWorktree(person: PersonRow, projectId: string, id: string, allowRemoved = false): { project: ProjectRow; wt: WorktreeRow } {
  const project = ownProject(person, projectId);
  const wt = db.select().from(codingWorktrees).where(and(eq(codingWorktrees.id, id), eq(codingWorktrees.projectId, project.id), eq(codingWorktrees.personId, person.id))).get();
  if (!wt || (!allowRemoved && wt.state === "removed")) throw new CodingSessionError("not_found", "That worktree was not found. It may have been removed.");
  return { project, wt };
}
/** The project's real folder, walked again every time with no link allowed and the deny list applied. */
function projectDir(person: PersonRow, project: ProjectRow): string {
  const stored = parseStoredRepoPath(project.path);
  const target = stored ? resolveBrowseTarget(person.id, stored.relative) : null;
  if (!target || !target.ok) throw new CodingSessionError(target && !target.ok && target.status === 403 ? "not_allowed" : "not_found", target && !target.ok ? target.error : "That project's folder is not usable. Remove the project and add it again.");
  return target.dir;
}
export function worktreeDirFor(person: PersonRow, projectId: string, id: string): string {
  return path.join(path.dirname(ensureProjectsRoot(person.id)), "worktrees", projectId, id);
}
function requireRepo(project: ProjectRow): void {
  if (project.kind !== "repo") throw new CodingSessionError("busy", "This project is a plain folder, so Home cannot make branches or worktrees in it. Start a git repository in it first (add it again with \"start a repository\" chosen), then try again.");
}
function requireHubComputer(computerId: unknown): void {
  if (computerId !== undefined && computerId !== null) throw new CodingSessionError("busy", "Projects on another computer are not available from Home yet. Add a folder from your projects folder on this hub instead.");
}

// ---------------------------------------------------------------- projects

async function projectWire(person: PersonRow, row: ProjectRow, hubName: string): Promise<ProjectWire> {
  let current: string | null = null; let remote = row.remoteUrl; let def = row.defaultBranch;
  if (row.kind === "repo") {
    try { const info = await pg.repoInfo(projectDir(person, row)); current = info.currentBranch; remote = info.remoteUrl; def = info.defaultBranch; } catch { /* the folder moved: the stored values stand */ }
  }
  return { id: row.id, name: row.name, kind: row.kind, computer_id: row.computerId, computer_name: hubName, path: row.path, remote_url: remote, default_branch: def, current_branch: current, created_at: row.createdAt };
}

/** Registers a folder that already sits at `dir` (resolved and checked by the caller) as the person's project. */
async function register(person: PersonRow, dir: string, relative: string, opts: { name?: string | undefined; init?: boolean | undefined }): Promise<ProjectWire> {
  const stored = `projects/${relative}`;
  if (db.select().from(codingProjects).where(and(eq(codingProjects.personId, person.id), eq(codingProjects.path, stored))).get()) throw new CodingSessionError("busy", "That folder is already a project. Open it from your project list.");
  const name = (opts.name ?? relative.split("/").pop() ?? "project").trim().slice(0, 100);
  if (!name) throw new CodingSessionError("bad_input", "Give the project a name, then try again.");
  let repo = await guard(() => pg.isRepoRoot(dir));
  if (!repo && opts.init) { await guard(() => pg.initRepo(dir, identOf(person))); repo = true; }
  const info = repo ? await guard(() => pg.repoInfo(dir)) : { remoteUrl: null, defaultBranch: "main", currentBranch: null };
  const at = now();
  const row = db.insert(codingProjects).values({ id: newCodingProjectId(), personId: person.id, computerId: null, name, kind: repo ? "repo" : "folder", path: stored, remoteUrl: info.remoteUrl, defaultBranch: info.defaultBranch, createdAt: at, provenance: PROVENANCE, hlc: nextHlc(), updatedAt: at }).returning().get();
  appendLogLine(`coding project_added kind=${row.kind}`);
  return projectWire(person, row, getHubComputerLabel());
}

/** Adds a folder or repository from the person's own projects folder. `path` is relative to that folder (the stored `projects/<relative>` form is accepted too). */
export async function addProject(person: PersonRow, input: { path: string; name?: string | undefined; init?: boolean | undefined; computer_id?: string | null | undefined }): Promise<ProjectWire> {
  requireCodingAccess(person); requireHubComputer(input.computer_id);
  const given = parseStoredRepoPath(input.path)?.relative ?? input.path;
  const target = resolveBrowseTarget(person.id, given);
  if (!target.ok) throw new CodingSessionError(target.status === 403 ? "not_allowed" : target.status === 404 ? "not_found" : "bad_input", target.error);
  if (target.relative === "") throw new CodingSessionError("bad_input", "Pick a folder inside your projects folder, not the projects folder itself.");
  return register(person, target.dir, target.relative, input);
}

/** Where a clone may come from: the connected host's own https address, or (tests only) a local path. */
function cloneSource(person: PersonRow, url: string, connectionId?: string): { url: string; credential: GitCredential | null } {
  if (gitAllowsFileRemotes() && path.isAbsolute(url)) return { url, credential: null };
  let u: URL;
  try { u = new URL(url); } catch { throw new CodingSessionError("bad_input", "Home clones over https from a host you connected. Paste the repository's https address (not an ssh address), then try again."); }
  if (u.protocol !== "https:" || u.username || u.password) throw new CodingSessionError("bad_input", "Home clones over https from a host you connected. Paste the repository's https address without a user name or password, then try again.");
  const hit = listGitConnections(person).find((c) => c.status === "active" && (connectionId ? c.id === connectionId : c.host.toLowerCase() === u.hostname.toLowerCase()));
  const credential = hit ? gitCredentialFor(person.id, hit.id) : null;
  if (!credential || credential.host.toLowerCase() !== u.hostname.toLowerCase()) throw new CodingSessionError("bad_input", `Connect ${u.hostname} in Settings, AI and media, Coding, then clone again. Home only clones from hosts you connected.`);
  return { url: u.href, credential };
}

export async function cloneProject(person: PersonRow, input: { url: string; name?: string | undefined; connection_id?: string | undefined }): Promise<ProjectWire> {
  requireCodingAccess(person);
  const source = cloneSource(person, input.url, input.connection_id);
  const base = (input.url.replace(/\/+$/, "").split("/").pop() ?? "").replace(/\.git$/, "");
  const name = input.name ?? base;
  if (!NAME.test(name) || name.endsWith(".lock")) throw new CodingSessionError("bad_input", "Name the folder with letters, numbers, dots, dashes and underscores, then try again.");
  const root = ensureProjectsRoot(person.id);
  const dest = path.join(root, name);
  if (await fs.lstat(dest).then(() => true, () => false)) throw new CodingSessionError("busy", "A folder with that name is already in your projects folder. Choose another name, then try again.");
  const cloned = await runGit(["clone", "--no-tags", "--no-recurse-submodules", "--template=", "--", source.url, dest],
    { ...(source.credential ? { token: source.credential.token, credentialUser: userFor(source.credential), credentialHost: source.credential.host } : {}), allowFile: gitAllowsFileRemotes() && !source.credential, timeoutMs: NETWORK_MS });
  if (cloned.code !== 0) {
    await fs.rm(dest, { recursive: true, force: true });
    if (source.credential && /authentication failed|invalid credentials|401|403|denied|could not read username/i.test(cloned.stderr)) { markGitConnectionFailing(person.id, source.credential.id); throw new CodingSessionError("bad_input", "The host refused the clone. The token may have expired or may not cover this repository: replace the connection in Settings, AI and media, Coding, then try again."); }
    throw new CodingSessionError("bad_input", "The clone did not finish. Check the address and your connection, then try again.");
  }
  try { return await register(person, dest, name, { name }); } catch (e) { await fs.rm(dest, { recursive: true, force: true }); throw e; }
}

export async function listProjects(person: PersonRow): Promise<ProjectWire[]> {
  requireCodingAccess(person);
  const rows = db.select().from(codingProjects).where(eq(codingProjects.personId, person.id)).all().sort((a, b) => a.name.localeCompare(b.name));
  const hub = getHubComputerLabel();
  return Promise.all(rows.map((r) => projectWire(person, r, hub)));
}
export async function getProject(person: PersonRow, id: string): Promise<ProjectWire> {
  requireCodingAccess(person);
  return projectWire(person, ownProject(person, id), getHubComputerLabel());
}

/** Forgets the project. The person's folder and everything in it stay. Refused while a worktree of it is still in use. */
export async function removeProject(person: PersonRow, id: string): Promise<void> {
  requireCodingAccess(person);
  const project = ownProject(person, id);
  if (db.select().from(codingWorktrees).where(and(eq(codingWorktrees.projectId, project.id), ne(codingWorktrees.state, "removed"))).all().length > 0) {
    throw new CodingSessionError("busy", "This project still has worktrees. Remove them (or clean up the finished ones), then remove the project.");
  }
  db.delete(codingWorktrees).where(eq(codingWorktrees.projectId, project.id)).run();
  db.delete(codingProjects).where(eq(codingProjects.id, project.id)).run();
  appendLogLine(`coding project_removed`);
}

export async function projectBranches(person: PersonRow, id: string): Promise<{ name: string; current: boolean; sha: string; ahead: number; behind: number; worktree_id: string | null }[]> {
  requireCodingAccess(person);
  const project = ownProject(person, id); requireRepo(project);
  const dir = projectDir(person, project);
  const info = await guard(() => pg.repoInfo(dir));
  const rows = await guard(() => pg.listBranches(dir, info.defaultBranch));
  const live = db.select().from(codingWorktrees).where(and(eq(codingWorktrees.projectId, project.id), ne(codingWorktrees.state, "removed"))).all();
  return rows.map((b) => ({ ...b, worktree_id: live.find((w) => w.branch === b.name)?.id ?? null }));
}

// ---------------------------------------------------------------- worktrees

async function worktreeWire(person: PersonRow, row: WorktreeRow): Promise<WorktreeWire> {
  const exists = row.state !== "removed" && await fs.lstat(worktreeDirFor(person, row.projectId, row.id)).then((s) => s.isDirectory(), () => false);
  return { id: row.id, project_id: row.projectId, session_id: row.sessionId, branch: row.branch, base_branch: row.baseBranch, state: row.state, exists,
    checkpoints: row.checkpoints.map(({ id, at, label, files }) => ({ id, at, label, files })), pushed_at: row.pushedAt, created_at: row.createdAt, finished_at: row.finishedAt };
}
function touch(id: string, set: Partial<typeof codingWorktrees.$inferInsert>): WorktreeRow {
  return db.update(codingWorktrees).set({ ...set, updatedAt: now(), hlc: nextHlc() }).where(eq(codingWorktrees.id, id)).returning().get()!;
}

export async function listWorktrees(person: PersonRow, projectId: string): Promise<WorktreeWire[]> {
  requireCodingAccess(person);
  const project = ownProject(person, projectId);
  const rows = db.select().from(codingWorktrees).where(and(eq(codingWorktrees.projectId, project.id), ne(codingWorktrees.state, "removed"))).all().sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  return Promise.all(rows.map((r) => worktreeWire(person, r)));
}
export async function getWorktree(person: PersonRow, projectId: string, id: string): Promise<WorktreeWire> {
  requireCodingAccess(person);
  return worktreeWire(person, ownWorktree(person, projectId, id).wt);
}
export async function worktreeForSession(person: PersonRow, projectId: string, sessionId: string): Promise<WorktreeWire | null> {
  requireCodingAccess(person);
  const project = ownProject(person, projectId);
  const row = db.select().from(codingWorktrees).where(and(eq(codingWorktrees.projectId, project.id), eq(codingWorktrees.sessionId, sessionId), eq(codingWorktrees.personId, person.id), ne(codingWorktrees.state, "removed"))).get();
  return row ? worktreeWire(person, row) : null;
}

const slugOf = (text: string): string => text.toLowerCase().replace(/[^a-z0-9._-]+/g, "-").replace(/^[-._]+|[-._]+$/g, "").replace(/\.\.+/g, ".").slice(0, 40) || "work";

/** A new worktree on its own `maipai/<name>` branch started at `base` (default: the project's default branch), optionally for one of the person's sessions. */
export async function createWorktree(person: PersonRow, projectId: string, input: { session_id?: string | undefined; name?: string | undefined; base?: string | undefined }): Promise<WorktreeWire> {
  requireCodingAccess(person);
  const project = ownProject(person, projectId); requireRepo(project);
  let title = input.name;
  if (input.session_id) {
    const session = getSessionRow(person.id, input.session_id);
    if (!session) throw new CodingSessionError("not_found", "That session was not found. It may have been deleted.");
    if (db.select().from(codingWorktrees).where(and(eq(codingWorktrees.sessionId, input.session_id), ne(codingWorktrees.state, "removed"))).get()) throw new CodingSessionError("busy", "That session already has a worktree. Open it instead of making another.");
    title ??= session.title;
  }
  const dir = projectDir(person, project);
  if (!(await guard(() => pg.hasCommits(dir)))) throw new CodingSessionError("busy", "This repository has no commits yet, so there is nothing to branch from. Make a first commit in it, then try again.");
  const base = input.base ?? (await guard(() => pg.repoInfo(dir))).defaultBranch;
  if (!(await pg.branchExists(dir, base))) throw new CodingSessionError("bad_input", "That branch does not exist in this project. Pick one from the branch list, then try again.");
  let branch = `maipai/${slugOf(title ?? "work")}`;
  while (!pg.validBranch(branch) || await pg.branchExists(dir, branch)) branch = `maipai/${slugOf(title ?? "work")}-${randomSuffix(4)}`;
  const id = newCodingWorktreeId();
  const dest = worktreeDirFor(person, project.id, id);
  await guard(() => pg.addWorktree(dir, dest, branch, base));
  const at = now();
  const row = db.insert(codingWorktrees).values({ id, projectId: project.id, personId: person.id, sessionId: input.session_id ?? null, branch, baseBranch: base, state: "active", checkpoints: [], createdAt: at, provenance: PROVENANCE, hlc: nextHlc(), updatedAt: at }).returning().get();
  appendLogLine(`coding worktree_created`);
  return worktreeWire(person, row);
}

/** The worktree's folder, or a refusal when it is gone from the disk. */
async function liveDir(person: PersonRow, project: ProjectRow, wt: WorktreeRow): Promise<string> {
  const dir = worktreeDirFor(person, project.id, wt.id);
  if (!(await fs.lstat(dir).then((s) => s.isDirectory() && !s.isSymbolicLink(), () => false))) throw new CodingSessionError("busy", "This worktree's folder is gone from the disk. Remove the worktree and make a new one.");
  if (!(await pg.worktreeLinkIsOwn(projectDir(person, project), dir))) throw new CodingSessionError("busy", "This worktree's link to its project was changed, so Home will not run git in it. Remove the worktree and make a new one.");
  return dir;
}

export async function worktreeChanges(person: PersonRow, projectId: string, id: string, file?: string): Promise<pg.ChangeSummary | { path: string; diff: string; truncated: boolean }> {
  requireCodingAccess(person);
  const { project, wt } = ownWorktree(person, projectId, id);
  const dir = await liveDir(person, project, wt);
  if (file !== undefined) {
    if (!pg.safeRelative(file)) throw new CodingSessionError("bad_input", "That file path is not valid. Pick a file from the changes list.");
    return { path: file, ...(await guard(() => pg.fileDiff(dir, file))) };
  }
  return guard(() => pg.changesOf(dir));
}

export async function addCheckpoint(person: PersonRow, projectId: string, id: string, label?: string): Promise<CheckpointWire> {
  requireCodingAccess(person);
  const { project, wt } = ownWorktree(person, projectId, id);
  const dir = await liveDir(person, project, wt);
  const cpId = newCodingCheckpointId();
  const text = (label ?? "").trim().slice(0, 120) || "Checkpoint";
  const snap = await guard(() => pg.snapshot(dir, wt.id, cpId, text, identOf(person)));
  const entry = { id: cpId, at: now(), label: text, files: snap.files, head: snap.head, commit: snap.commit };
  await keepCheckpoint(wt, dir, entry);
  return { id: entry.id, at: entry.at, label: entry.label, files: entry.files };
}
export async function listCheckpoints(person: PersonRow, projectId: string, id: string): Promise<CheckpointWire[]> {
  requireCodingAccess(person);
  return ownWorktree(person, projectId, id).wt.checkpoints.map(({ id: cp, at, label, files }) => ({ id: cp, at, label, files }));
}
/** Adds a checkpoint to the worktree's list; the oldest drop off (their refs too), never the one named in `keep`. */
async function keepCheckpoint(wt: WorktreeRow, dir: string, entry: WorktreeRow["checkpoints"][number], keep?: string): Promise<void> {
  const kept = [...wt.checkpoints, entry];
  while (kept.length > MAX_CHECKPOINTS) {
    const [dropped] = kept.splice(kept.findIndex((c) => c.id !== keep), 1);
    await pg.git(dir, ["update-ref", "-d", `${pg.CHECKPOINT_REF_PREFIX}/${wt.id}/${dropped!.id}`]);
  }
  touch(wt.id, { checkpoints: kept });
}

/** The person's own worktree, its folder and the checkpoint asked for. */
async function checkpointIn(person: PersonRow, projectId: string, id: string, checkpointId: string) {
  requireCodingAccess(person);
  const { project, wt } = ownWorktree(person, projectId, id);
  const cp = wt.checkpoints.find((c) => c.id === checkpointId);
  if (!cp) throw new CodingSessionError("not_found", "That checkpoint was not found. Pick one from the list.");
  const dir = await liveDir(person, project, wt);
  // Going back moves whatever branch is checked out, so it must be the worktree's own: never one the person works on.
  if ((await guard(() => pg.headBranch(dir))) !== wt.branch) throw new CodingSessionError("busy", `This worktree is no longer on its own branch, so Home will not go back. Switch it to ${wt.branch}, then try again.`);
  return { wt, cp, dir };
}

export async function previewUndo(person: PersonRow, projectId: string, id: string, checkpointId: string): Promise<{ files: string[]; count: number; commits: number }> {
  const { cp, dir } = await checkpointIn(person, projectId, id, checkpointId);
  return guard(() => pg.previewRestore(dir, cp));
}

/** Refused while the session's turn runs; the current state is saved as "Before going back" first. */
export async function undoToCheckpoint(person: PersonRow, projectId: string, id: string, checkpointId: string): Promise<void> {
  const { wt, cp, dir } = await checkpointIn(person, projectId, id, checkpointId);
  const release = holdForRestore(wt.sessionId ?? wt.id);
  try {
    const beforeId = newCodingCheckpointId();
    const snap = await guard(() => pg.snapshot(dir, wt.id, beforeId, "Before going back", identOf(person)));
    await keepCheckpoint(wt, dir, { id: beforeId, at: now(), label: "Before going back", files: snap.files, head: snap.head, commit: snap.commit }, cp.id);
    await guard(() => pg.restore(dir, cp));
  } finally { release(); }
  appendLogLine(`coding worktree_undone`);
}

export async function commitWorktree(person: PersonRow, projectId: string, id: string, message: string): Promise<{ sha: string }> {
  requireCodingAccess(person);
  const { project, wt } = ownWorktree(person, projectId, id);
  const text = message.trim();
  if (!text || text.length > 2000) throw new CodingSessionError("bad_input", "Write a commit message of 1 to 2000 characters, then try again.");
  const dir = await liveDir(person, project, wt);
  const sha = await guard(() => pg.commitAll(dir, text, identOf(person)));
  if (!sha) throw new CodingSessionError("busy", "There is nothing new to commit in this worktree.");
  appendLogLine(`coding worktree_committed`);
  return { sha };
}

async function pushFailure(personId: string, credential: GitCredential | null, stderr: string): Promise<CodingSessionError> {
  if (credential && /authentication failed|invalid credentials|401|403|denied|permission|could not read username|not authorized/i.test(stderr)) {
    markGitConnectionFailing(personId, credential.id);
    return new CodingSessionError("bad_input", "The host refused the push. The token may have expired or may not cover this repository: replace the connection in Settings, AI and media, Coding, then try again.");
  }
  if (/non-fast-forward|\[rejected\]|fetch first|stale info/i.test(stderr)) return new CodingSessionError("busy", "The remote already has a different version of that branch, so Home did not overwrite it. Pull or rename the branch, then push again.");
  if (/not found|does not exist|repository .* not found/i.test(stderr)) return new CodingSessionError("bad_input", "The host does not have that repository. Check the remote and that your token covers it, then try again.");
  return new CodingSessionError("bad_input", "The push did not finish. Check your connection to the host and try again.");
}

/** The project's remote as a git call needs it: the https address without credentials and the person's connected token for that host (or a file path while tests allow it). `doing` is "push" or "fetch". */
async function resolveRemote(person: PersonRow, repoDir: string, doing: "push" | "fetch"): Promise<{ url: string; credential: GitCredential | null; allowFile: boolean }> {
  const remote = await guard(() => pg.remoteOf(repoDir));
  if (!remote) throw new CodingSessionError("busy", doing === "push"
    ? "This project has no remote to push to. Add one in the project's folder (git remote add origin <https address>), then push again."
    : "This project has no remote to fetch from. Add one in the project's folder (git remote add origin <https address>), then fetch again.");
  let url = remote.url; let credential: GitCredential | null = null; let allowFile = false;
  if (gitAllowsFileRemotes() && path.isAbsolute(url)) allowFile = true;
  else {
    const notHttps = `Home ${doing === "push" ? "pushes" : "fetches"} over https to a host you connected, and this remote is not an https address. Change the remote to its https address, then ${doing} again.`;
    let u: URL;
    try { u = new URL(url); } catch { throw new CodingSessionError("bad_input", notHttps); }
    if (u.protocol !== "https:") throw new CodingSessionError("bad_input", notHttps);
    u.username = ""; u.password = ""; url = u.href;
    const hit = listGitConnections(person).find((c) => c.status === "active" && c.host.toLowerCase() === u.hostname.toLowerCase());
    credential = hit ? gitCredentialFor(person.id, hit.id) : null;
    if (!credential) throw new CodingSessionError("bad_input", `Connect ${u.hostname} in Settings, AI and media, Coding, then ${doing} again. Home only ${doing === "push" ? "pushes" : "fetches"} to hosts you connected.`.replace("fetches to", "fetches from"));
  }
  return { url, credential, allowFile };
}

let pushUrlForTests: string | null = null;
/** Test seam: the push goes to this local bare repository while the remote's own https address (and the connection to its host) is still resolved and checked as in production. */
export function __setWorktreePushUrlForTests(url: string | null): void { pushUrlForTests = url; }

/** The person's click on Push: the worktree's own branch to the repository's own remote, from a clean copy, after the tree and secret checks. Never forced, never the default or base branch. */
export async function pushWorktree(person: PersonRow, projectId: string, id: string, confirm: boolean): Promise<void> {
  requireCodingAccess(person);
  const { project, wt } = ownWorktree(person, projectId, id);
  await pushWorktreeChecked(person, project, wt, confirm);
}

/** The whole push, shared with the worktree pull request: returns the checked remote (its https address without credentials, or the local file path), the connection that pushed, and the worktree's folder. */
async function pushWorktreeChecked(person: PersonRow, project: ProjectRow, wt: WorktreeRow, confirm: boolean): Promise<{ remoteUrl: string; credential: GitCredential | null; dir: string }> {
  if (!confirm) throw new CodingSessionError("bad_input", "Push needs your confirmation. Check the changes, then confirm the push.");
  if (!wt.branch.startsWith("maipai/") || wt.branch === wt.baseBranch || wt.branch === project.defaultBranch) throw new CodingSessionError("bad_input", "Home only pushes a worktree's own maipai/ branch, never the main branch. Open a pull request from that branch instead.");
  const dir = await liveDir(person, project, wt);
  const repoDir = projectDir(person, project);
  if (!(await guard(() => pg.isClean(dir)))) throw new CodingSessionError("busy", "This worktree has changes that are not committed yet. Commit them, then push.");
  if ((await guard(() => pg.commitsAhead(repoDir, wt.baseBranch, wt.branch))) === 0) throw new CodingSessionError("busy", "This branch has no commits of its own yet. Commit your changes, then push.");
  const { url, credential, allowFile } = await resolveRemote(person, repoDir, "push");
  const copy = await fs.mkdtemp(path.join(os.tmpdir(), "maipai-wpush-"));
  try {
    if ((await runGit(["init", "--quiet", "--template=", copy])).code !== 0) throw new CodingSessionError("bad_input", "Home could not prepare the push. Try again.");
    const fetched = await pg.git(copy, ["fetch", "--quiet", "--no-tags", "--no-recurse-submodules", repoDir, `refs/heads/${wt.branch}:refs/heads/${wt.branch}`], { allowFile: true });
    if (fetched.code !== 0) throw new CodingSessionError("bad_input", "Home could not read the branch to push. Commit your changes and try again.");
    await guard(() => scanTree(copy, `refs/heads/${wt.branch}`));
    const found = await activeScanner()({ dir: copy, ref: `refs/heads/${wt.branch}` });
    if (found.length > 0) {
      appendLogLine(`coding secret_blocked findings=${found.length}`);
      const first = found[0]!;
      throw new CodingSessionError("bad_input", `The secret check found ${found.length === 1 ? "a secret" : `${found.length} secrets`} in your commits, first at ${first.path} line ${first.line}. Remove ${found.length === 1 ? "it" : "them"}, commit, and push again.`);
    }
    const target = pushUrlForTests && gitAllowsFileRemotes() ? pushUrlForTests : url;
    const pushed = await runGit(["push", "--porcelain", "--no-verify", target, `refs/heads/${wt.branch}:refs/heads/${wt.branch}`],
      { cwd: copy, ...(credential ? { token: credential.token, credentialUser: userFor(credential), credentialHost: credential.host } : {}), allowFile: allowFile || target !== url, timeoutMs: NETWORK_MS });
    if (pushed.code !== 0) throw await pushFailure(person.id, credential, `${pushed.stderr}\n${pushed.stdout}`);
  } finally { await fs.rm(copy, { recursive: true, force: true }); }
  touch(wt.id, { pushedAt: now() });
  appendLogLine(`coding worktree_pushed`);
  return { remoteUrl: url, credential, dir };
}

/** CODE-PR-04: the person's click on "Open pull request" for a worktree. Same push, secret scan and confirmation as Push, then one POST through the shared host call; stored as the
 *  one pull request of this branch (asking again returns it). Adults only (`requirePullRequestAccess`), the worktree's own `maipai/` branch only, never the default branch. */
export async function createWorktreePullRequest(person: PersonRow, projectId: string, id: string, input: { confirm: boolean; title?: string | undefined; draft?: boolean | undefined }): Promise<{ url: string; number: number; draft: boolean }> {
  requirePullRequestAccess(person);
  const { project, wt } = ownWorktree(person, projectId, id);
  const existing = pullRequestForWorktree(person, wt.id);
  if (existing) return { url: existing.url, number: existing.number, draft: existing.draft }; // one open pull request per branch
  const pushed = await pushWorktreeChecked(person, project, wt, input.confirm);
  const target = pushed.credential ? hostedRepoOf(pushed.remoteUrl) : null;
  if (!pushed.credential || !target) throw new CodingSessionError("bad_input", "Home opens pull requests on GitHub or Gitea through a connection you made. Point this project's remote at its https address on a connected host, then try again; the branch is already pushed.");
  const head = (await guard(() => pg.git(pushed.dir, ["rev-parse", "HEAD"]))).stdout.trim();
  const session = wt.sessionId ? getSessionRow(person.id, wt.sessionId) : null;
  const title = input.title ?? session?.title ?? wt.branch.replace(/^maipai\//, "").replace(/[-_]+/g, " ");
  const pr = await openPullRequestOnHost(person, pushed.credential, { owner: target.owner, name: target.name, title, head: wt.branch, base: wt.baseBranch, draft: input.draft ?? true });
  upsertPullRequest(person, { sessionId: session ? session.id : null, worktreeId: wt.id, connectionId: pushed.credential.id, hostKind: pushed.credential.kind, number: pr.number, url: pr.url, draft: pr.draft, headSha: /^[0-9a-f]{7,64}$/.test(head) ? head : null });
  if (session) recordCodingEvent({ sessionId: session.id, personId: person.id, kind: "pull_request", detail: { url: pr.url } });
  appendLogLine(`coding worktree_pull_request_opened`);
  return pr;
}

/** `owner` and repository name of an https remote such as https://github.com/owner/repo.git, or null. */
function hostedRepoOf(remote: string): { owner: string; name: string } | null {
  try {
    const parts = new URL(remote).pathname.split("/").filter(Boolean);
    const name = (parts[parts.length - 1] ?? "").replace(/\.git$/, "");
    return parts.length >= 2 && parts[0] && name ? { owner: parts[0], name } : null;
  } catch { return null; }
}


export async function finishWorktree(person: PersonRow, projectId: string, id: string): Promise<WorktreeWire> {
  requireCodingAccess(person);
  const { wt } = ownWorktree(person, projectId, id);
  return worktreeWire(person, wt.state === "finished" ? wt : touch(wt.id, { state: "finished", finishedAt: now() }));
}

/** Takes one worktree away: its folder, its git bookkeeping and its checkpoints. The branch goes too only when git says it is merged. */
async function takeAway(person: PersonRow, project: ProjectRow, wt: WorktreeRow): Promise<{ branchKept: boolean }> {
  const repoDir = projectDir(person, project);
  await pg.removeWorktree(repoDir, worktreeDirFor(person, project.id, wt.id));
  await pg.dropCheckpointRefs(repoDir, wt.id);
  const deleted = await pg.deleteBranchIfMerged(repoDir, wt.branch);
  touch(wt.id, { state: "removed", removedAt: now(), checkpoints: [] });
  appendLogLine(`coding worktree_removed`);
  return { branchKept: !deleted };
}

export async function removeWorktreeFor(person: PersonRow, projectId: string, id: string, force: boolean): Promise<{ branch_kept: boolean }> {
  requireCodingAccess(person);
  const { project, wt } = ownWorktree(person, projectId, id);
  const dir = worktreeDirFor(person, project.id, wt.id);
  const there = await fs.lstat(dir).then(() => true, () => false);
  if (there && !force && !(await guard(() => pg.isClean(dir)))) throw new CodingSessionError("busy", "This worktree has changes that are not committed. Commit them or choose to discard them, then remove it.");
  return { branch_kept: (await guard(() => takeAway(person, project, wt))).branchKept };
}

/** Removes every finished worktree of the project that holds nothing uncommitted. The rest are kept, each with the reason. */
export async function cleanupProject(person: PersonRow, projectId: string): Promise<{ removed: string[]; kept: { id: string; reason: string }[]; branches_kept: string[] }> {
  requireCodingAccess(person);
  const project = ownProject(person, projectId);
  const out = { removed: [] as string[], kept: [] as { id: string; reason: string }[], branches_kept: [] as string[] };
  for (const wt of db.select().from(codingWorktrees).where(and(eq(codingWorktrees.projectId, project.id), eq(codingWorktrees.state, "finished"))).all()) {
    const dir = worktreeDirFor(person, project.id, wt.id);
    if (await fs.lstat(dir).then(() => true, () => false) && !(await guard(() => pg.isClean(dir)))) { out.kept.push({ id: wt.id, reason: "It has changes that are not committed." }); continue; }
    const { branchKept } = await guard(() => takeAway(person, project, wt));
    out.removed.push(wt.id);
    if (branchKept) out.branches_kept.push(wt.branch);
  }
  return out;
}

// ---------------------------------------------------------------- pull, sync and merge conflicts (P2-T7-12)

export interface SyncWire {
  base_branch: string; ahead: number; behind: number; has_remote: boolean; fetched: boolean; remote_ahead: number | null; remote_behind: number | null;
  uncommitted: boolean; in_progress: "merge" | "rebase" | null; conflict_files: string[];
}
export interface SyncUpdateWire { result: "updated" | "already_up_to_date" | "conflicts"; strategy: "merge" | "rebase"; source: "base" | "remote"; files: string[]; aborted: boolean; head: string }

/** Reads only the local repository: no network. Ahead and behind are against the worktree's base branch in the project's own folder. */
export async function worktreeSyncStatus(person: PersonRow, projectId: string, id: string): Promise<SyncWire> {
  requireCodingAccess(person);
  const { project, wt } = ownWorktree(person, projectId, id);
  const dir = await liveDir(person, project, wt);
  const repoDir = projectDir(person, project);
  return guard(async () => {
    const local = await pg.aheadBehindRef(dir, pg.localBaseRef(wt.baseBranch));
    const remote = await pg.remoteOf(repoDir);
    const fetched = await pg.refExists(dir, pg.remoteBaseRef(wt.baseBranch));
    const far = fetched ? await pg.aheadBehindRef(dir, pg.remoteBaseRef(wt.baseBranch)) : null;
    const state = await pg.syncInProgress(dir);
    return { base_branch: wt.baseBranch, ahead: local.ahead, behind: local.behind, has_remote: remote !== null, fetched, remote_ahead: far?.ahead ?? null, remote_behind: far?.behind ?? null,
      uncommitted: !(await pg.isClean(dir)), in_progress: state, conflict_files: state ? await pg.conflictFiles(dir) : [] };
  });
}

/** Fetches the base branch from the repository's own remote into a ref of its own (the person's checkout and branches never move). Needs the person's confirmation, like a push. */
export async function fetchWorktreeBase(person: PersonRow, projectId: string, id: string, confirm: boolean): Promise<SyncWire> {
  requireCodingAccess(person);
  const { project, wt } = ownWorktree(person, projectId, id);
  if (!confirm) throw new CodingSessionError("bad_input", "Fetch needs your confirmation because it contacts the project's remote. Confirm the fetch to continue.");
  await liveDir(person, project, wt);
  const repoDir = projectDir(person, project);
  const { url, credential, allowFile } = await resolveRemote(person, repoDir, "fetch");
  const got = await runGit(["fetch", "--quiet", "--no-tags", "--no-recurse-submodules", "--no-write-fetch-head", url, `+refs/heads/${wt.baseBranch}:${pg.remoteBaseRef(wt.baseBranch)}`],
    { cwd: repoDir, ...(credential ? { token: credential.token, credentialUser: userFor(credential), credentialHost: credential.host } : {}), allowFile, timeoutMs: NETWORK_MS });
  if (got.code !== 0) {
    if (credential && /authentication failed|invalid credentials|401|403|denied|permission|could not read username|not authorized/i.test(`${got.stderr}\n${got.stdout}`)) {
      markGitConnectionFailing(person.id, credential.id);
      throw new CodingSessionError("bad_input", "The host refused the fetch. The token may have expired or may not cover this repository: replace the connection in Settings, AI and media, Coding, then try again.");
    }
    if (/couldn't find remote ref|not found|does not exist/i.test(got.stderr)) throw new CodingSessionError("bad_input", `The remote has no branch called ${wt.baseBranch}. Push it from the project's folder or pick another base, then fetch again.`);
    throw new CodingSessionError("bad_input", "The fetch did not finish. Check your connection to the host and try again.");
  }
  appendLogLine(`coding worktree_fetched`);
  return worktreeSyncStatus(person, projectId, id);
}

/** Brings the base branch (this project's own copy, or the fetched remote copy) into the worktree branch. A conflict aborts and lists the files unless `keepConflicts` asks to resolve. */
export async function updateWorktreeFromBase(person: PersonRow, projectId: string, id: string, opts: { strategy?: "merge" | "rebase"; source?: "base" | "remote"; keepConflicts?: boolean }): Promise<SyncUpdateWire> {
  requireCodingAccess(person);
  const { project, wt } = ownWorktree(person, projectId, id);
  const strategy = opts.strategy ?? "merge"; const source = opts.source ?? "base"; const keep = opts.keepConflicts === true;
  if (keep && strategy === "rebase") throw new CodingSessionError("bad_input", "Rebase cannot stop in the middle for you to resolve. Use merge to resolve conflicts yourself, or run the rebase without keeping conflicts.");
  const dir = await liveDir(person, project, wt);
  if (await guard(() => pg.syncInProgress(dir))) throw new CodingSessionError("busy", "A merge or rebase is already waiting in this worktree. Resolve the files and commit, or abort it, then update again.");
  if (!(await guard(() => pg.isClean(dir)))) throw new CodingSessionError("busy", "This worktree has changes that are not committed yet. Commit them, then update from the base branch.");
  const ref = source === "remote" ? pg.remoteBaseRef(wt.baseBranch) : pg.localBaseRef(wt.baseBranch);
  if (!(await guard(() => pg.refExists(dir, ref)))) {
    throw new CodingSessionError("busy", source === "remote" ? "The remote's base branch has not been fetched yet. Fetch it first, then update." : `The base branch ${wt.baseBranch} is gone from this project. Remove the worktree and make a new one.`);
  }
  const out = await guard(() => pg.updateFromRef(dir, ref, strategy, identOf(person), keep));
  appendLogLine(`coding worktree_synced result=${out.result}`);
  return { ...out, strategy, source, head: (await guard(() => pg.git(dir, ["rev-parse", "HEAD"]))).stdout.trim() };
}

/** Puts a worktree back to before a kept merge or a stopped rebase. */
export async function abortWorktreeSync(person: PersonRow, projectId: string, id: string): Promise<SyncWire> {
  requireCodingAccess(person);
  const { project, wt } = ownWorktree(person, projectId, id);
  const dir = await liveDir(person, project, wt);
  if (!(await guard(() => pg.abortInProgress(dir)))) throw new CodingSessionError("busy", "There is no merge or rebase waiting in this worktree, so there is nothing to abort.");
  return worktreeSyncStatus(person, projectId, id);
}
