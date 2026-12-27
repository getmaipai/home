// CODE-PROJECT-01: the git side of Projects and Worktrees on the hub's own computer. Every call runs through lib/gitHost.ts's runGit, so each git child gets the
// fixed protections (hooks off, no file monitor, no filters, no system or global config, a scrubbed environment, no credential on a command line): the repository
// being a person's own does not make its config or hooks safe to run. Pure git: no database, no HTTP. Callers pass a repository or worktree directory they have
// already resolved through lib/codingImportRoots.ts.
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { runGit, type GitRun, type RunOptions } from "@/lib/gitHost";
import { makeDirAsync } from "@/lib/classFolders";

/** A failure written for the person: what went wrong and what to do. */
export class ProjectGitError extends Error {
  constructor(public readonly kind: "conflict" | "bad_input" | "not_found", message: string) { super(message); this.name = "ProjectGitError"; }
}
export interface Ident { name: string; email: string }
export interface GitOpts { ident?: Ident; extraEnv?: Record<string, string>; timeoutMs?: number; allowFile?: boolean }

const BRANCH = /^[A-Za-z0-9][A-Za-z0-9._\/-]{0,127}$/;
/** A branch name safe to hand to git as an argument and as a ref: no option look-alike, no `..`, no `.lock` ending, no trailing dot or slash. */
export function validBranch(name: unknown): name is string {
  return typeof name === "string" && BRANCH.test(name) && !name.includes("..") && !name.includes("//") && !name.endsWith(".lock") && !name.endsWith(".") && !name.endsWith("/") && !name.includes("@{");
}
const EMPTY_TREE = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";
export const CHECKPOINT_REF_PREFIX = "refs/maipai/checkpoints";
const DIFF_CAP = 200 * 1024;
const FILE_COUNT_CAP = 1_048_576;

export async function git(cwd: string, args: string[], opts: GitOpts = {}): Promise<GitRun> {
  await requireModernGit();
  const extraConfig: [string, string][] = [["core.quotepath", "false"], ["safe.directory", "*"], ["commit.gpgsign", "false"], ["tag.gpgsign", "false"], ["gc.auto", "0"], ["advice.detachedHead", "false"]];
  if (opts.ident) extraConfig.push(["user.name", opts.ident.name], ["user.email", opts.ident.email]);
  // A person's repository can define a filter or textconv driver in its own config and select it in .gitattributes (or .git/info/attributes): `git add` would then
  // run that command. Reading attributes from the empty tree leaves no driver selected, so none is ever run. Line-ending rules in .gitattributes are not applied by Home's commits.
  const extraEnv = { GIT_ATTR_SOURCE: EMPTY_TREE, ...(opts.extraEnv ?? {}) };
  const run: RunOptions = { cwd, extraConfig, extraEnv, ...(opts.timeoutMs ? { timeoutMs: opts.timeoutMs } : {}), ...(opts.allowFile ? { allowFile: true } : {}) };
  return runGit(args, run);
}
/** stdout of a git call that must succeed; otherwise a person-readable error naming what was being done. */
async function must(cwd: string, args: string[], doing: string, opts: GitOpts = {}): Promise<string> {
  const r = await git(cwd, args, opts);
  if (r.code !== 0) throw new ProjectGitError("conflict", `Git could not ${doing}. ${firstLine(r.stderr || r.stdout)} Check the folder, then try again.`);
  return r.stdout;
}
const firstLine = (text: string): string => { const l = text.trim().split("\n")[0] ?? ""; return l ? `${l.slice(0, 200).replace(/\/[^\s]*/g, "…")}.` : ""; };

/** The directory is the top of a git working tree (a plain subfolder of a repository is not a project of its own). */
export async function isRepoRoot(dir: string): Promise<boolean> {
  const r = await git(dir, ["rev-parse", "--show-toplevel"]);
  if (r.code !== 0) return false;
  const [top, here] = await Promise.all([fs.realpath(r.stdout.trim()).catch(() => ""), fs.realpath(dir).catch(() => "")]);
  return top !== "" && top === here;
}

export async function hasCommits(dir: string): Promise<boolean> { return (await git(dir, ["rev-parse", "--verify", "--quiet", "HEAD"])).code === 0; }

/** Starts a repository in a folder: branch `main`, one empty first commit, so a worktree can be made from it. */
export async function initRepo(dir: string, ident: Ident): Promise<void> {
  await must(dir, ["init", "-q", "-b", "main", "--template="], "start a repository here");
  await must(dir, ["commit", "-q", "--allow-empty", "--no-verify", "-m", "Start project"], "make the first commit", { ident });
}

/** An address with any user name and password taken out. Anything that is not a URL (a local path) is null: a host path never goes to a client. */
export function cleanRemote(raw: string): string | null {
  try { const u = new URL(raw.trim()); u.username = ""; u.password = ""; return u.href; } catch { return null; }
}

let versionChecked: Promise<void> | null = null;
/** GIT_ATTR_SOURCE (which keeps a repo's filter drivers from running) needs git 2.40; on an older git it is silently ignored, so older git is refused. */
function requireModernGit(): Promise<void> {
  versionChecked ??= runGit(["--version"]).then((r) => {
    const m = /git version (\d+)\.(\d+)/.exec(r.stdout);
    if (!m || Number(m[1]) < 2 || (Number(m[1]) === 2 && Number(m[2]) < 40)) { versionChecked = null; throw new ProjectGitError("conflict", "Home needs git 2.40 or newer on this computer to work in your projects safely. Update git, then try again."); }
  });
  return versionChecked;
}

/** True when a worktree's `.git` file still points into the repository's own `.git/worktrees`; the agent can rewrite that file to a gitdir (and config) of its own choosing. */
export async function worktreeLinkIsOwn(repoDir: string, wtDir: string): Promise<boolean> {
  const text = await fs.readFile(path.join(wtDir, ".git"), "utf8").catch(() => "");
  const m = /^gitdir: (.+)\n?$/.exec(text);
  if (!m) return false;
  const [target, home] = await Promise.all([fs.realpath(m[1]!.trim()).catch(() => ""), fs.realpath(path.join(repoDir, ".git", "worktrees")).catch(() => "")]);
  return target !== "" && home !== "" && target.startsWith(home + path.sep);
}

export async function repoInfo(dir: string): Promise<{ remoteUrl: string | null; defaultBranch: string; currentBranch: string | null }> {
  const remote = await remoteOf(dir);
  const remoteHead = await git(dir, ["symbolic-ref", "--short", "refs/remotes/origin/HEAD"]);
  const head = await git(dir, ["symbolic-ref", "--short", "-q", "HEAD"]);
  const current = head.code === 0 ? head.stdout.trim() : null;
  const fromRemote = remoteHead.code === 0 ? remoteHead.stdout.trim().replace(/^origin\//, "") : "";
  return { remoteUrl: remote ? cleanRemote(remote.url) : null, defaultBranch: fromRemote || current || "main", currentBranch: current };
}

/** The repository's push address: `origin`, or its only remote. The raw address, credentials and all (it never leaves the hub). */
export async function remoteOf(dir: string): Promise<{ name: string; url: string } | null> {
  const names = (await git(dir, ["remote"])).stdout.split("\n").map((n) => n.trim()).filter(Boolean);
  const name = names.includes("origin") ? "origin" : names.length === 1 ? names[0]! : null;
  if (!name) return null;
  const url = await git(dir, ["remote", "get-url", "--push", name]);
  return url.code === 0 && url.stdout.trim() ? { name, url: url.stdout.trim() } : null;
}

export interface BranchRow { name: string; current: boolean; sha: string; ahead: number; behind: number }
/** Local branches with how far each is from the default branch. */
export async function listBranches(dir: string, defaultBranch: string): Promise<BranchRow[]> {
  const out = await must(dir, ["for-each-ref", "--format=%(refname:short)%09%(objectname)%09%(HEAD)", "refs/heads"], "list the branches");
  const rows: BranchRow[] = [];
  const haveDefault = (await git(dir, ["rev-parse", "--verify", "--quiet", `refs/heads/${defaultBranch}`])).code === 0;
  for (const line of out.split("\n")) {
    const [name, sha, head] = line.split("\t");
    if (!name || !sha) continue;
    let ahead = 0, behind = 0;
    if (haveDefault && name !== defaultBranch) {
      const counts = await git(dir, ["rev-list", "--left-right", "--count", `refs/heads/${defaultBranch}...refs/heads/${name}`]);
      const [b, a] = counts.stdout.trim().split(/\s+/).map(Number);
      behind = b || 0; ahead = a || 0;
    }
    rows.push({ name, current: head === "*", sha, ahead, behind });
  }
  return rows.sort((a, b) => a.name.localeCompare(b.name));
}

export async function branchExists(dir: string, name: string): Promise<boolean> {
  return validBranch(name) && (await git(dir, ["rev-parse", "--verify", "--quiet", `refs/heads/${name}`])).code === 0;
}

/** Makes `dest` a worktree of the repository on a new branch `branch` started at `base`. */
export async function addWorktree(repoDir: string, dest: string, branch: string, base: string): Promise<void> {
  if (!validBranch(branch) || !validBranch(base)) throw new ProjectGitError("bad_input", "That branch name is not valid. Use letters, numbers, dots, dashes and slashes, then try again.");
  await makeDirAsync(path.dirname(dest), { recursive: true });
  await must(repoDir, ["worktree", "add", "-q", "-b", branch, dest, `refs/heads/${base}`], "make a worktree");
}

export interface ChangeFile { path: string; status: "added" | "modified" | "deleted"; additions: number; deletions: number; binary: boolean }
export interface ChangeSummary { files: ChangeFile[]; additions: number; deletions: number }
async function countLines(file: string): Promise<{ lines: number; binary: boolean }> {
  const st = await fs.lstat(file).catch(() => null);
  if (!st || !st.isFile() || st.size > FILE_COUNT_CAP) return { lines: 0, binary: false };
  const body = await fs.readFile(file).catch(() => null);
  if (!body) return { lines: 0, binary: false };
  if (body.includes(0)) return { lines: 0, binary: true };
  const text = body.toString("utf8");
  return { lines: text === "" ? 0 : text.split("\n").length - (text.endsWith("\n") ? 1 : 0), binary: false };
}

/** What the worktree holds that HEAD does not: edits, deletions and new files (ignored files are not changes). At most 500 files. */
export async function changesOf(dir: string): Promise<ChangeSummary> {
  const [num, names, untracked] = await Promise.all([
    must(dir, ["diff", "--numstat", "--no-renames", "--no-ext-diff", "--no-textconv", "HEAD"], "read the changes"),
    must(dir, ["diff", "--name-status", "--no-renames", "--no-ext-diff", "HEAD"], "read the changes"),
    must(dir, ["ls-files", "-o", "--exclude-standard", "-z"], "read the changes"),
  ]);
  const status = new Map<string, ChangeFile["status"]>();
  for (const line of names.split("\n")) { const [s, ...rest] = line.split("\t"); const p = rest.join("\t"); if (s && p) status.set(p, s === "A" ? "added" : s === "D" ? "deleted" : "modified"); }
  const files: ChangeFile[] = [];
  for (const line of num.split("\n")) {
    const m = /^(\d+|-)\t(\d+|-)\t(.+)$/.exec(line); if (!m) continue;
    files.push({ path: m[3]!, status: status.get(m[3]!) ?? "modified", additions: m[1] === "-" ? 0 : Number(m[1]), deletions: m[2] === "-" ? 0 : Number(m[2]), binary: m[1] === "-" });
  }
  for (const rel of untracked.split("\0")) {
    if (!rel || files.length >= 500) continue;
    const { lines, binary } = await countLines(path.join(dir, rel));
    files.push({ path: rel, status: "added", additions: lines, deletions: 0, binary });
  }
  files.sort((a, b) => a.path.localeCompare(b.path));
  return { files: files.slice(0, 500), additions: files.reduce((n, f) => n + f.additions, 0), deletions: files.reduce((n, f) => n + f.deletions, 0) };
}

/** A path inside the worktree as git takes it: relative, no `..`, no NUL, no backslash. */
export function safeRelative(p: unknown): p is string {
  return typeof p === "string" && p.length > 0 && p.length < 1024 && !p.startsWith("/") && !/[\0\\]/.test(p) && !p.split("/").includes("..") && !/^[A-Za-z]:/.test(p);
}

/** One file's diff against HEAD, a new file shown as all added. Capped; `truncated` says so. */
export async function fileDiff(dir: string, rel: string): Promise<{ diff: string; truncated: boolean }> {
  const tracked = await git(dir, ["ls-files", "--error-unmatch", "--", rel]);
  const r = tracked.code === 0
    ? await git(dir, ["diff", "--no-ext-diff", "--no-textconv", "--no-color", "HEAD", "--", rel])
    : await git(dir, ["diff", "--no-index", "--no-ext-diff", "--no-textconv", "--no-color", "--", "/dev/null", rel]); // exit 1 means "differs"
  if (r.code > 1) throw new ProjectGitError("not_found", "That file is not in this worktree. Pick a file from the changes list.");
  return { diff: r.stdout.slice(0, DIFF_CAP), truncated: r.stdout.length > DIFF_CAP };
}

/** True when the worktree has nothing uncommitted (ignored files do not count). */
export async function isClean(dir: string): Promise<boolean> {
  return (await must(dir, ["status", "--porcelain", "--untracked-files=all"], "read the status")).trim() === "";
}

/** One commit of everything in the worktree. Returns its sha, or null when there was nothing to commit. Hooks are off. */
export async function commitAll(dir: string, message: string, ident: Ident): Promise<string | null> {
  await must(dir, ["add", "-A", "--", "."], "stage the changes");
  if ((await git(dir, ["diff", "--cached", "--quiet"])).code === 0) return null;
  await must(dir, ["commit", "-q", "--no-verify", "-m", message], "make the commit", { ident });
  return (await must(dir, ["rev-parse", "HEAD"], "read the commit")).trim();
}

/** Snapshots the whole worktree (untracked files too) as a commit kept under a ref in the repository. The branch, the index and the files are untouched. */
/** The worktree's files as they are now, as a tree on a private index (the branch and the staging area are untouched). */
async function currentTree(dir: string): Promise<string> {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "maipai-cp-"));
  try {
    const env = { GIT_INDEX_FILE: path.join(tmp, "index") };
    await must(dir, ["read-tree", "HEAD"], "snapshot the worktree", { extraEnv: env });
    await must(dir, ["add", "-A", "--", "."], "snapshot the worktree", { extraEnv: env });
    return (await must(dir, ["write-tree"], "snapshot the worktree", { extraEnv: env })).trim();
  } finally { await fs.rm(tmp, { recursive: true, force: true }); }
}

export async function snapshot(dir: string, wtreeId: string, cpId: string, label: string, ident: Ident): Promise<{ head: string; commit: string; files: number }> {
  const head = (await must(dir, ["rev-parse", "HEAD"], "read the branch")).trim();
  const tree = await currentTree(dir);
  const commit = (await must(dir, ["commit-tree", tree, "-p", head, "-m", `checkpoint: ${label}`.slice(0, 200)], "snapshot the worktree", { ident })).trim();
  await must(dir, ["update-ref", `${CHECKPOINT_REF_PREFIX}/${wtreeId}/${cpId}`, commit], "keep the snapshot");
  const files = (await must(dir, ["diff", "--name-only", "--no-renames", head, commit], "count the snapshot's files")).split("\n").filter(Boolean).length;
  return { head, commit, files };
}

/** The branch the worktree is on, or null when it is on none. */
export async function headBranch(dir: string): Promise<string | null> {
  const r = await git(dir, ["symbolic-ref", "--quiet", "--short", "HEAD"]);
  return r.code === 0 ? r.stdout.trim() : null;
}

async function haveCheckpoint(dir: string, cp: { head: string; commit: string }): Promise<void> {
  if (!/^[0-9a-f]{40}$/.test(cp.head) || !/^[0-9a-f]{40}$/.test(cp.commit)) throw new ProjectGitError("bad_input", "That checkpoint is not valid.");
  const have = await git(dir, ["cat-file", "-e", `${cp.commit}^{commit}`]);
  if (have.code !== 0) throw new ProjectGitError("not_found", "That checkpoint is no longer in the repository, so it cannot be restored. Pick a newer one.");
}

/** What a restore would change: the files (at most 200 named) and the commits it would undo. Nothing is touched. */
export async function previewRestore(dir: string, cp: { head: string; commit: string }): Promise<{ files: string[]; count: number; commits: number }> {
  await haveCheckpoint(dir, cp);
  const tree = await currentTree(dir);
  const files = (await must(dir, ["diff-tree", "-r", "--no-renames", "--name-only", tree, `${cp.commit}^{tree}`], "compare with the checkpoint")).split("\n").filter(Boolean);
  const commits = Number((await must(dir, ["rev-list", "--count", `${cp.head}..HEAD`], "count the later commits")).trim()) || 0;
  return { files: files.slice(0, 200), count: files.length, commits };
}

/** Puts the worktree back exactly as a snapshot held it: files, deletions, new files, and the branch at the commit it was on. Work made after it is gone. */
export async function restore(dir: string, cp: { head: string; commit: string }): Promise<void> {
  await haveCheckpoint(dir, cp);
  await must(dir, ["clean", "-fdq"], "clear the new files");
  await must(dir, ["reset", "--hard", "-q", cp.head], "move the branch back");
  await must(dir, ["read-tree", "--reset", "-u", cp.commit], "restore the files");
  await must(dir, ["reset", "-q", cp.head], "tidy the staging area");
}

export async function dropCheckpointRefs(repoDir: string, wtreeId: string): Promise<void> {
  const refs = await git(repoDir, ["for-each-ref", "--format=%(refname)", `${CHECKPOINT_REF_PREFIX}/${wtreeId}/`]);
  for (const ref of refs.stdout.split("\n").filter(Boolean)) await git(repoDir, ["update-ref", "-d", ref]);
}

/** Removes the worktree's folder and its git bookkeeping. */
export async function removeWorktree(repoDir: string, dir: string): Promise<void> {
  const r = await git(repoDir, ["worktree", "remove", "--force", dir]);
  if (r.code !== 0) {
    await fs.rm(dir, { recursive: true, force: true });
    await git(repoDir, ["worktree", "prune"]);
  }
}

/** Deletes a branch only when git agrees it is merged (`-d`). False when it was kept. */
export async function deleteBranchIfMerged(repoDir: string, branch: string): Promise<boolean> {
  if (!validBranch(branch)) return false;
  return (await git(repoDir, ["branch", "-d", "--", branch])).code === 0;
}

export async function commitsAhead(dir: string, base: string, branch: string): Promise<number> {
  const r = await git(dir, ["rev-list", "--count", `refs/heads/${base}..refs/heads/${branch}`]);
  return r.code === 0 ? Number(r.stdout.trim()) || 0 : 0;
}

// ---------------------------------------------------------------- pull, sync and merge conflicts (P2-T7-12)

/** Where a fetched copy of the remote's base branch is kept: inside the repository, never in a branch the person works on. */
export const REMOTE_BASE_PREFIX = "refs/maipai/remote";
export type SyncStrategy = "merge" | "rebase";
export type SyncState = "merge" | "rebase" | null;

async function gitPathExists(dir: string, name: string): Promise<boolean> {
  const r = await git(dir, ["rev-parse", "--git-path", name]);
  if (r.code !== 0) return false;
  return fs.lstat(path.resolve(dir, r.stdout.trim())).then(() => true, () => false);
}
/** A merge or rebase left half done in this worktree, or null. */
export async function syncInProgress(dir: string): Promise<SyncState> {
  if (await gitPathExists(dir, "MERGE_HEAD")) return "merge";
  if ((await gitPathExists(dir, "rebase-merge")) || (await gitPathExists(dir, "rebase-apply"))) return "rebase";
  return null;
}
/** Files git lists as unmerged right now. */
export async function conflictFiles(dir: string): Promise<string[]> {
  const out = await must(dir, ["diff", "--name-only", "--diff-filter=U", "-z"], "list the conflicting files");
  return out.split("\0").filter(Boolean).sort();
}
async function revCount(dir: string, range: string): Promise<number> {
  const r = await git(dir, ["rev-list", "--count", range]);
  return r.code === 0 ? Number(r.stdout.trim()) || 0 : 0;
}
/** Commits the worktree has that `ref` lacks (ahead) and commits `ref` has that the worktree lacks (behind). */
export async function aheadBehindRef(dir: string, ref: string): Promise<{ ahead: number; behind: number }> {
  return { ahead: await revCount(dir, `${ref}..HEAD`), behind: await revCount(dir, `HEAD..${ref}`) };
}
export const localBaseRef = (base: string): string => `refs/heads/${base}`;
export const remoteBaseRef = (base: string): string => `${REMOTE_BASE_PREFIX}/${base}`;
export async function refExists(dir: string, ref: string): Promise<boolean> {
  return (await git(dir, ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`])).code === 0;
}

/** Brings `ref` into the worktree's branch. A conflict is aborted (nothing half applied) unless `keepConflicts` is set (merge only). Hooks never run. */
export async function updateFromRef(dir: string, ref: string, strategy: SyncStrategy, ident: Ident, keepConflicts: boolean): Promise<{ result: "updated" | "already_up_to_date" | "conflicts"; files: string[]; aborted: boolean }> {
  if ((await revCount(dir, `HEAD..${ref}`)) === 0) return { result: "already_up_to_date", files: [], aborted: false };
  const args = strategy === "merge" ? ["merge", "--no-edit", "--no-stat", "--no-verify", ref] : ["rebase", "--no-verify", ref];
  const run = await git(dir, args, { ident });
  if (run.code === 0) return { result: "updated", files: [], aborted: false };
  const files = await conflictFiles(dir);
  if (files.length === 0) {
    await abortInProgress(dir).catch(() => undefined);
    throw new ProjectGitError("conflict", `Git could not update this branch. ${firstLine(run.stderr || run.stdout)} Nothing was changed. Check the folder, then try again.`);
  }
  if (keepConflicts && strategy === "merge") return { result: "conflicts", files, aborted: false };
  await abortInProgress(dir);
  return { result: "conflicts", files, aborted: true };
}
/** Puts the worktree back to where it was before the merge or rebase began. False when none was running. */
export async function abortInProgress(dir: string): Promise<boolean> {
  const state = await syncInProgress(dir);
  if (!state) return false;
  await must(dir, [state, "--abort"], `abandon the ${state}`);
  return true;
}
