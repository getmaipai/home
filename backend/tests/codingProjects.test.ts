// Phase 2 track 7 (decision 13): projects, worktrees and git on the hub's own computer, through the real routes against real temporary git repositories
// (no mocks of git; the remote is a local bare repository). Ids P2-T7-*.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { codingProjects, codingWorktrees, people } from "@/db/schema";
import { ensureProjectsRoot } from "@/lib/codingImportRoots";
import { __allowFileRemotesForTests } from "@/lib/gitHost";
import { setSecretScanner } from "@/lib/codingShare";
import { erasePersonData } from "@/lib/personLifecycle";
import { TestClient } from "./client";
import { submitTurn, turnFinished } from "@/lib/codingTurns";
import { settled, startRig } from "./codingRig";

setDefaultTimeout(60_000); // each test runs many real git children
const CLEAN = { PATH: process.env.PATH ?? "", HOME: tmpdir(), GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_SYSTEM: "/dev/null", GIT_AUTHOR_NAME: "Test", GIT_AUTHOR_EMAIL: "t@example.com", GIT_COMMITTER_NAME: "Test", GIT_COMMITTER_EMAIL: "t@example.com" };
function git(cwd: string, ...args: string[]): string {
  const r = spawnSync("git", args, { cwd, env: CLEAN, encoding: "utf8" });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")} failed: ${r.stderr}`);
  return r.stdout.trim();
}
/** A real repository with one commit on main. */
function makeRepo(dir: string, files: Record<string, string> = { "a.txt": "one\n" }): void {
  mkdirSync(dir, { recursive: true });
  git(dir, "init", "-q", "-b", "main");
  for (const [name, body] of Object.entries(files)) writeFileSync(join(dir, name), body);
  git(dir, "add", "-A"); git(dir, "commit", "-q", "-m", "first");
}
function makeBare(): string {
  const dir = mkdtempSync(join(tmpdir(), "maipai-bare-")); git(dir, "init", "-q", "--bare", "-b", "main"); return dir;
}

let rig: ReturnType<typeof startRig>; let client: TestClient; let sage: { id: string }; let root: string; const scratch: string[] = [];
beforeEach(async () => {
  rig = startRig(); client = new TestClient(); __allowFileRemotesForTests(true);
  setSecretScanner(async () => []);
  await client.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
  sage = db.select().from(people).where(eq(people.displayName, "Sage")).get()!;
  root = ensureProjectsRoot(sage.id);
});
afterEach(() => { rig.restore(); __allowFileRemotesForTests(false); setSecretScanner(null); for (const d of scratch.splice(0)) rmSync(d, { recursive: true, force: true }); });

const json = async <T = any>(res: Response): Promise<T> => (await res.json()) as T;
/** A repo in the projects folder wired to a fresh bare remote, added as a project. */
async function addRepoProject(name = "notes", files?: Record<string, string>) {
  const bare = makeBare(); scratch.push(bare);
  makeRepo(join(root, name), files); git(join(root, name), "remote", "add", "origin", bare); git(join(root, name), "push", "-q", "origin", "main");
  const res = await client.post("/api/code/projects", { path: name });
  expect(res.status).toBe(201);
  return { project: await json(res), bare };
}
const wtUrl = (p: string, w: string, tail = "") => `/api/code/projects/${p}/worktrees/${w}${tail}`;
async function newWorktree(projectId: string, body: object = {}) {
  const res = await client.post(`/api/code/projects/${projectId}/worktrees`, body);
  expect(res.status).toBe(201);
  return await json(res);
}

describe("adding and cloning a project (P2-T7-01, P2-T7-02)", () => {
  test("add_project_folder_in_projects_root", async () => {
    const { project } = await addRepoProject("notes");
    expect(project.id).toMatch(/^proj-[a-z0-9]{6,}$/);
    expect(project).toMatchObject({ name: "notes", kind: "repo", computer_id: null, path: "projects/notes", default_branch: "main", current_branch: "main" });
    expect(project.remote_url).toBeNull(); // a local path is a host path: never shown
    const list = await json<{ projects: { id: string }[] }>(await client.get("/api/code/projects"));
    expect(list.projects.map((p) => p.id)).toEqual([project.id]);
    expect((await client.post("/api/code/projects", { path: "notes" })).status).toBe(409); // the same folder twice
  });
  test("add_project_refuses_escape_and_missing_and_other_computer", async () => {
    expect((await client.post("/api/code/projects", { path: "../elsewhere" })).status).toBe(400);
    expect((await client.post("/api/code/projects", { path: "/etc" })).status).toBe(400);
    expect((await client.post("/api/code/projects", { path: "nothing-here" })).status).toBe(404);
    expect((await client.post("/api/code/projects", { path: "notes", computer_id: "pcabcdef1234" })).status).toBe(409); // paired computers are not reachable yet
  });
  test("add_plain_folder_needs_init", async () => {
    mkdirSync(join(root, "plain")); writeFileSync(join(root, "plain", "x.txt"), "x");
    const plain = await client.post("/api/code/projects", { path: "plain" });
    expect(plain.status).toBe(201);
    const p = await json(plain);
    expect(p.kind).toBe("folder");
    expect((await client.get(`/api/code/projects/${p.id}/branches`)).status).toBe(409); // git needs a repository
    const made = await client.post("/api/code/projects", { path: "plain2", init: true });
    expect(made.status).toBe(404);
    mkdirSync(join(root, "plain3"));
    const init = await client.post("/api/code/projects", { path: "plain3", init: true });
    expect(init.status).toBe(201);
    expect((await json(init)).kind).toBe("repo");
    expect(git(join(root, "plain3"), "rev-parse", "--abbrev-ref", "HEAD")).toBe("main");
  });
  test("clone_project_from_remote", async () => {
    const bare = makeBare(); scratch.push(bare);
    const seed = mkdtempSync(join(tmpdir(), "maipai-seed-")); scratch.push(seed);
    makeRepo(seed); git(seed, "remote", "add", "origin", bare); git(seed, "push", "-q", "origin", "main");
    const res = await client.post("/api/code/projects/clone", { url: bare, name: "cloned" });
    expect(res.status).toBe(201);
    const p = await json(res);
    expect(p).toMatchObject({ name: "cloned", kind: "repo", path: "projects/cloned", default_branch: "main" });
    expect(readFileSync(join(root, "cloned", "a.txt"), "utf8")).toBe("one\n");
    expect((await client.post("/api/code/projects/clone", { url: bare, name: "cloned" })).status).toBe(409);
    expect((await client.post("/api/code/projects/clone", { url: "git@example.com:a/b.git", name: "x" })).status).toBe(400);
    expect((await client.post("/api/code/projects/clone", { url: bare, name: "../bad" })).status).toBe(400);
  });
  test("remote_url_never_shows_credentials", async () => {
    makeRepo(join(root, "creds")); git(join(root, "creds"), "remote", "add", "origin", "https://person:secrettoken@example.com/a/b.git");
    const p = await json(await client.post("/api/code/projects", { path: "creds" }));
    expect(p.remote_url).toBe("https://example.com/a/b.git");
    expect(JSON.stringify(p)).not.toContain("secrettoken");
  });
});

describe("branches, worktrees and sessions (P2-T7-03, P2-T7-04)", () => {
  test("list_branches_and_worktrees", async () => {
    const { project } = await addRepoProject();
    git(join(root, "notes"), "branch", "feature/x");
    const branches = await json<{ branches: { name: string; current: boolean; worktree_id: string | null }[] }>(await client.get(`/api/code/projects/${project.id}/branches`));
    expect(branches.branches.map((b) => b.name).sort()).toEqual(["feature/x", "main"]);
    expect(branches.branches.find((b) => b.name === "main")!.current).toBe(true);
    const wt = await newWorktree(project.id);
    const wts = await json<{ worktrees: { id: string; branch: string; state: string }[] }>(await client.get(`/api/code/projects/${project.id}/worktrees`));
    expect(wts.worktrees.map((w) => w.id)).toEqual([wt.id]);
    const again = await json<{ branches: { name: string; worktree_id: string | null }[] }>(await client.get(`/api/code/projects/${project.id}/branches`));
    expect(again.branches.find((b) => b.name === wt.branch)!.worktree_id).toBe(wt.id);
  });
  test("each_session_gets_its_own_worktree_and_branch", async () => {
    const { project } = await addRepoProject();
    const a = await newWorktree(project.id, { name: "fix-sort" });
    const b = await newWorktree(project.id, { name: "fix-sort" }); // same wish, still its own branch
    expect(a.branch).toMatch(/^maipai\/fix-sort/); expect(b.branch).not.toBe(a.branch);
    expect(a).toMatchObject({ project_id: project.id, base_branch: "main", state: "active", session_id: null });
    expect(a.id).toMatch(/^wtree-[a-z0-9]{6,}$/);
    // isolated: an edit in one worktree is not in the other nor in the project's own folder
    const dirA = join(root, "..", "worktrees", project.id, a.id);
    expect(existsSync(join(dirA, "a.txt"))).toBe(true);
    writeFileSync(join(dirA, "only-a.txt"), "a\n");
    expect(existsSync(join(root, "notes", "only-a.txt"))).toBe(false);
    expect(existsSync(join(root, "..", "worktrees", project.id, b.id, "only-a.txt"))).toBe(false);
    expect(git(join(root, "notes"), "rev-parse", "--abbrev-ref", "HEAD")).toBe("main"); // the person's own checkout never moves
  });
  test("worktree_links_to_one_session_of_the_person", async () => {
    const { project } = await addRepoProject();
    const made = await client.post("/api/code/sessions", { title: "Sort notes", repo: { kind: "none", base_branch: "main", work_branch: "code/x" }, environment_id: "cenv-abcdef12" });
    const sessionId = (await json(made)).id as string;
    const wt = await newWorktree(project.id, { session_id: sessionId });
    expect(wt.session_id).toBe(sessionId);
    expect((await client.post(`/api/code/projects/${project.id}/worktrees`, { session_id: sessionId })).status).toBe(409); // one worktree per session
    expect((await client.post(`/api/code/projects/${project.id}/worktrees`, { session_id: "csess-doesnotexist" })).status).toBe(404);
    const found = await json<{ worktree: { id: string } | null }>(await client.get(`/api/code/projects/${project.id}/worktrees/by-session/${sessionId}`));
    expect(found.worktree?.id).toBe(wt.id);
  });
  test("worktree_from_a_named_base", async () => {
    const { project } = await addRepoProject();
    git(join(root, "notes"), "checkout", "-q", "-b", "dev"); writeFileSync(join(root, "notes", "dev.txt"), "d"); git(join(root, "notes"), "add", "-A"); git(join(root, "notes"), "commit", "-q", "-m", "dev"); git(join(root, "notes"), "checkout", "-q", "main");
    const wt = await newWorktree(project.id, { base: "dev" });
    expect(wt.base_branch).toBe("dev");
    expect((await client.post(`/api/code/projects/${project.id}/worktrees`, { base: "nope" })).status).toBe(400);
    expect((await client.post(`/api/code/projects/${project.id}/worktrees`, { base: "--upload-pack=x" })).status).toBe(400);
  });
});

describe("changes, checkpoints, commit (P2-T7-05, P2-T7-06, P2-T7-07)", () => {
  test("changes_lists_files_and_line_counts", async () => {
    const { project } = await addRepoProject();
    const wt = await newWorktree(project.id);
    const dir = join(root, "..", "worktrees", project.id, wt.id);
    const clean = await json(await client.get(wtUrl(project.id, wt.id, "/changes")));
    expect(clean).toMatchObject({ files: [], additions: 0, deletions: 0 });
    writeFileSync(join(dir, "a.txt"), "one\ntwo\n"); writeFileSync(join(dir, "new.txt"), "x\ny\nz\n");
    const c = await json<{ files: { path: string; status: string; additions: number; deletions: number }[]; additions: number; deletions: number }>(await client.get(wtUrl(project.id, wt.id, "/changes")));
    expect(c.files.map((f) => `${f.status}:${f.path}`).sort()).toEqual(["added:new.txt", "modified:a.txt"]);
    expect(c.additions).toBe(4); expect(c.deletions).toBe(0);
    const d = await json<{ diff: string }>(await client.get(wtUrl(project.id, wt.id, "/changes?path=a.txt")));
    expect(d.diff).toContain("+two");
    expect((await client.get(wtUrl(project.id, wt.id, "/changes?path=../../etc/passwd"))).status).toBe(400);
  });
  test("checkpoint_then_undo_restores_files_and_removes_later_work", async () => {
    const { project } = await addRepoProject();
    const wt = await newWorktree(project.id);
    const dir = join(root, "..", "worktrees", project.id, wt.id);
    writeFileSync(join(dir, "a.txt"), "edited\n"); writeFileSync(join(dir, "keep.txt"), "keep\n");
    const cp = await json(await client.post(wtUrl(project.id, wt.id, "/checkpoints"), { label: "before the risky part" }));
    expect(cp).toMatchObject({ label: "before the risky part", files: 2 });
    expect(cp.id).toMatch(/^cp-[a-z0-9]{6,}$/);
    // later work: change a file, delete one, add one, and make a commit
    writeFileSync(join(dir, "a.txt"), "worse\n"); rmSync(join(dir, "keep.txt")); writeFileSync(join(dir, "later.txt"), "later\n");
    expect((await client.post(wtUrl(project.id, wt.id, "/commit"), { message: "later work" })).status).toBe(200);
    writeFileSync(join(dir, "a.txt"), "worst\n"); writeFileSync(join(dir, "scratch.txt"), "s\n");
    const undo = await client.post(wtUrl(project.id, wt.id, "/undo"), { checkpoint_id: cp.id });
    expect(undo.status).toBe(200);
    expect(readFileSync(join(dir, "a.txt"), "utf8")).toBe("edited\n");
    expect(readFileSync(join(dir, "keep.txt"), "utf8")).toBe("keep\n");
    expect(existsSync(join(dir, "later.txt"))).toBe(false);
    expect(existsSync(join(dir, "scratch.txt"))).toBe(false);
    expect(git(dir, "log", "--format=%s")).toBe("first"); // the later commit was undone with it
    const listed = await json<{ checkpoints: { id: string }[] }>(await client.get(wtUrl(project.id, wt.id, "/checkpoints")));
    expect(listed.checkpoints.map((x) => x.id)[0]).toBe(cp.id); // then the state before the undo
    expect((await client.post(wtUrl(project.id, wt.id, "/undo"), { checkpoint_id: "cp-nothere0000" })).status).toBe(404);
  });
  test("checkpoint_leaves_the_branch_and_index_alone", async () => {
    const { project } = await addRepoProject();
    const wt = await newWorktree(project.id);
    const dir = join(root, "..", "worktrees", project.id, wt.id);
    writeFileSync(join(dir, "n.txt"), "n\n");
    const head = git(dir, "rev-parse", "HEAD");
    await client.post(wtUrl(project.id, wt.id, "/checkpoints"), {});
    expect(git(dir, "rev-parse", "HEAD")).toBe(head);
    expect(git(dir, "status", "--porcelain")).toBe("?? n.txt");
  });
  test("commit_and_checkpoint_never_run_a_filter_driver_the_repo_defines", async () => {
    const { project } = await addRepoProject();
    const marker = join(tmpdir(), `filter-ran-${project.id}`);
    writeFileSync(join(root, "notes", ".gitattributes"), "*.txt filter=evil diff=evil\n");
    git(join(root, "notes"), "add", "-A"); git(join(root, "notes"), "commit", "-q", "-m", "attrs");
    git(join(root, "notes"), "config", "filter.evil.clean", `touch ${marker}; cat`);
    git(join(root, "notes"), "config", "filter.evil.smudge", `touch ${marker}.smudge; cat`);
    git(join(root, "notes"), "config", "diff.evil.textconv", `touch ${marker}.textconv; cat`);
    const wt = await newWorktree(project.id);
    const dir = join(root, "..", "worktrees", project.id, wt.id);
    writeFileSync(join(dir, "f.txt"), "f\n");
    await client.get(wtUrl(project.id, wt.id, "/changes")); await client.get(wtUrl(project.id, wt.id, "/changes?path=f.txt"));
    await client.post(wtUrl(project.id, wt.id, "/checkpoints"), {});
    expect((await client.post(wtUrl(project.id, wt.id, "/commit"), { message: "f" })).status).toBe(200);
    for (const m of [marker, `${marker}.smudge`, `${marker}.textconv`]) expect(existsSync(m)).toBe(false);
  });
  test("commit_makes_one_commit_and_never_runs_repo_hooks", async () => {
    const { project } = await addRepoProject();
    const hook = join(root, "notes", ".git", "hooks", "pre-commit"); const marker = join(tmpdir(), `hook-ran-${project.id}`);
    writeFileSync(hook, `#!/bin/sh\ntouch ${marker}\n`, { mode: 0o755 });
    git(join(root, "notes"), "config", "core.fsmonitor", `touch ${marker}.fsm; echo`);
    const wt = await newWorktree(project.id);
    const dir = join(root, "..", "worktrees", project.id, wt.id);
    writeFileSync(join(dir, "c.txt"), "c\n");
    const res = await client.post(wtUrl(project.id, wt.id, "/commit"), { message: "Add c" });
    expect(res.status).toBe(200);
    // checked before the test's own git calls below: its plain `git status` would honor the planted fsmonitor itself
    expect(existsSync(marker)).toBe(false); expect(existsSync(`${marker}.fsm`)).toBe(false);
    const body = await json(res);
    expect(body.sha).toMatch(/^[0-9a-f]{40}$/);
    expect(git(dir, "log", "-1", "--format=%s")).toBe("Add c");
    expect(git(dir, "-c", "core.fsmonitor=false", "status", "--porcelain")).toBe("");
    expect((await client.post(wtUrl(project.id, wt.id, "/commit"), { message: "nothing new" })).status).toBe(409); // nothing to commit
    expect((await client.post(wtUrl(project.id, wt.id, "/commit"), { message: "  " })).status).toBe(400);
  });
});

describe("push and cleanup (P2-T7-08, P2-T7-09)", () => {
  test("push_sends_the_worktree_branch_to_the_repos_remote_only_when_confirmed", async () => {
    const { project, bare } = await addRepoProject();
    const wt = await newWorktree(project.id, { name: "ship-it" });
    const dir = join(root, "..", "worktrees", project.id, wt.id);
    writeFileSync(join(dir, "p.txt"), "p\n");
    await client.post(wtUrl(project.id, wt.id, "/commit"), { message: "Add p" });
    expect((await client.post(wtUrl(project.id, wt.id, "/push"), {})).status).toBe(400); // needs confirm
    const res = await client.post(wtUrl(project.id, wt.id, "/push"), { confirm: true });
    expect(res.status).toBe(200);
    expect(git(bare, "rev-parse", `refs/heads/${wt.branch}`)).toBe(git(dir, "rev-parse", "HEAD"));
    expect(git(bare, "rev-parse", "refs/heads/main")).toBe(git(join(root, "notes"), "rev-parse", "main")); // main untouched
    expect((await json(await client.get(wtUrl(project.id, wt.id)))).pushed_at).toBeTruthy();
  });
  test("push_refuses_the_default_branch_uncommitted_work_and_found_secrets", async () => {
    const { project, bare } = await addRepoProject();
    const wt = await newWorktree(project.id);
    const dir = join(root, "..", "worktrees", project.id, wt.id);
    writeFileSync(join(dir, "u.txt"), "u\n");
    const dirty = await client.post(wtUrl(project.id, wt.id, "/push"), { confirm: true });
    expect(dirty.status).toBe(409); expect((await json(dirty)).error).toMatch(/commit/i);
    await client.post(wtUrl(project.id, wt.id, "/commit"), { message: "u" });
    setSecretScanner(async () => [{ path: "u.txt", line: 1 } as never]);
    expect((await client.post(wtUrl(project.id, wt.id, "/push"), { confirm: true })).status).toBe(400);
    expect(() => git(bare, "rev-parse", `refs/heads/${wt.branch}`)).toThrow();
  });
  test("push_without_a_remote_says_what_to_do", async () => {
    makeRepo(join(root, "local-only"));
    const p = await json(await client.post("/api/code/projects", { path: "local-only" }));
    const wt = await newWorktree(p.id);
    const dir = join(root, "..", "worktrees", p.id, wt.id);
    writeFileSync(join(dir, "z.txt"), "z"); await client.post(wtUrl(p.id, wt.id, "/commit"), { message: "z" });
    const res = await client.post(wtUrl(p.id, wt.id, "/push"), { confirm: true });
    expect(res.status).toBe(409); expect((await json(res)).error).toMatch(/remote/i);
  });
  test("cleanup_removes_finished_clean_worktrees_and_keeps_the_rest", async () => {
    const { project } = await addRepoProject();
    const done = await newWorktree(project.id, { name: "done" });
    const merged = await newWorktree(project.id, { name: "merged" });
    const dirty = await newWorktree(project.id, { name: "dirty" });
    const unmerged = await newWorktree(project.id, { name: "unmerged" });
    const active = await newWorktree(project.id, { name: "active" });
    const base = join(root, "..", "worktrees", project.id);
    writeFileSync(join(base, dirty.id, "d.txt"), "d");
    writeFileSync(join(base, merged.id, "m.txt"), "m"); await client.post(wtUrl(project.id, merged.id, "/commit"), { message: "m" });
    git(join(root, "notes"), "merge", "-q", "--no-edit", merged.branch);
    writeFileSync(join(base, unmerged.id, "u.txt"), "u"); await client.post(wtUrl(project.id, unmerged.id, "/commit"), { message: "u" });
    for (const w of [done, merged, dirty, unmerged]) expect((await client.post(wtUrl(project.id, w.id, "/finish"), {})).status).toBe(200);
    const res = await client.post(`/api/code/projects/${project.id}/cleanup`, {});
    expect(res.status).toBe(200);
    const out = await json<{ removed: string[]; kept: { id: string; reason: string }[]; branches_kept: string[] }>(res);
    expect(out.removed.sort()).toEqual([done.id, merged.id, unmerged.id].sort());
    expect(out.branches_kept).toEqual([unmerged.branch]);
    expect(out.kept.map((k) => k.id).sort()).toEqual([dirty.id].sort());
    expect(existsSync(join(base, done.id))).toBe(false); expect(existsSync(join(base, merged.id))).toBe(false);
    expect(existsSync(join(base, dirty.id, "d.txt"))).toBe(true); expect(existsSync(join(base, active.id))).toBe(true);
    // a branch with commits found nowhere else is not deleted with its folder; a merged one is
    const branches = git(join(root, "notes"), "branch", "--format=%(refname:short)").split("\n");
    expect(branches).not.toContain(merged.branch);
    expect(branches).not.toContain(done.branch); // unchanged: same commit as main, safe to delete too
    expect(branches).toContain(unmerged.branch); // its own commit is on no other branch: the folder goes, the work stays
    const rec = db.select().from(codingWorktrees).where(eq(codingWorktrees.id, done.id)).get()!;
    expect(rec.state).toBe("removed");
  });
  test("remove_one_worktree_refuses_unfinished_work_unless_forced", async () => {
    const { project } = await addRepoProject();
    const wt = await newWorktree(project.id);
    const dir = join(root, "..", "worktrees", project.id, wt.id);
    writeFileSync(join(dir, "w.txt"), "w");
    expect((await client.delete(wtUrl(project.id, wt.id))).status).toBe(409);
    expect(existsSync(dir)).toBe(true);
    expect((await client.delete(wtUrl(project.id, wt.id) + "?force=true")).status).toBe(200);
    expect(existsSync(dir)).toBe(false);
  });
  test("remove_project_forgets_the_record_and_leaves_the_folder", async () => {
    const { project } = await addRepoProject();
    const wt = await newWorktree(project.id);
    expect((await client.delete(`/api/code/projects/${project.id}`)).status).toBe(409); // an active worktree exists
    await client.delete(wtUrl(project.id, wt.id));
    expect((await client.delete(`/api/code/projects/${project.id}`)).status).toBe(200);
    expect(existsSync(join(root, "notes", "a.txt"))).toBe(true);
    expect((await client.get(`/api/code/projects/${project.id}`)).status).toBe(404);
  });
});

describe("who may touch what (P2-T7-10, P2-T7-11)", () => {
  test("another_person_sees_nothing_of_my_projects", async () => {
    const { project } = await addRepoProject();
    const wt = await newWorktree(project.id);
    const other = new TestClient();
    const made = await client.post("/api/people", { displayName: "Nova", role: "adult", secret: "correcthorse" });
    const id = (await json(made)).id as string;
    await other.post("/api/auth/verify-secret", { personId: id, secret: "correcthorse" });
    expect((await json<{ projects: unknown[] }>(await other.get("/api/code/projects"))).projects).toEqual([]);
    expect((await other.get(`/api/code/projects/${project.id}`)).status).toBe(404);
    expect((await other.post(wtUrl(project.id, wt.id, "/commit"), { message: "x" })).status).toBe(404);
    const p = `/api/code/projects/${project.id}`, w = `${p}/worktrees/${wt.id}`;
    for (const [m, url, b] of [["GET", `${p}/branches`], ["GET", `${p}/worktrees`], ["POST", `${p}/worktrees`, {}], ["POST", `${p}/cleanup`, {}], ["DELETE", p], ["GET", w], ["DELETE", w],
      ["GET", `${w}/changes`], ["GET", `${w}/checkpoints`], ["POST", `${w}/checkpoints`, {}], ["POST", `${w}/undo`, { checkpoint_id: "cp-abcdef1234" }], ["POST", `${w}/commit`, { message: "x" }],
      ["POST", `${w}/push`, { confirm: true }], ["POST", `${w}/pull-request`, { confirm: true }], ["POST", `${w}/finish`, {}],
      ["GET", `${w}/sync`], ["POST", `${w}/sync/fetch`, { confirm: true }], ["POST", `${w}/sync/update`, {}], ["POST", `${w}/sync/abort`, {}], ["GET", `${p}/worktrees/by-session/csess-abcdef1234`]] as [string, string, unknown?][]) {
      const res = await other.request(url, { method: m, ...(b !== undefined ? { body: b } : {}) });
      expect([m, url, res.status]).toEqual([m, url, 404]);
    }
  });
  test("a_worktree_whose_git_link_was_redirected_is_refused", async () => {
    const { project } = await addRepoProject();
    const wt = await newWorktree(project.id);
    const dir = join(root, "..", "worktrees", project.id, wt.id);
    const evil = mkdtempSync(join(tmpdir(), "maipai-evil-")); scratch.push(evil);
    writeFileSync(join(dir, ".git"), `gitdir: ${evil}\n`);
    expect((await client.post(wtUrl(project.id, wt.id, "/commit"), { message: "x" })).status).toBe(409);
    expect((await client.get(wtUrl(project.id, wt.id, "/changes"))).status).toBe(409);
  });
  test("signed_out_is_refused", async () => {
    expect((await new TestClient().get("/api/code/projects")).status).toBe(401);
  });
  test("a_repo_planted_symlink_to_outside_is_refused_as_a_project", async () => {
    const outside = mkdtempSync(join(tmpdir(), "maipai-outside-")); scratch.push(outside); makeRepo(outside);
    require("node:fs").symlinkSync(outside, join(root, "linked"));
    expect((await client.post("/api/code/projects", { path: "linked" })).status).toBe(403);
  });
  test("erasing_a_person_removes_their_project_and_worktree_records", async () => {
    const { project } = await addRepoProject();
    await newWorktree(project.id);
    expect(db.select().from(codingProjects).all().length).toBe(1);
    expect(db.select().from(codingWorktrees).all().length).toBe(1);
    erasePersonData(sage.id, []);
    expect(db.select().from(codingProjects).all().length).toBe(0);
    expect(db.select().from(codingWorktrees).all().length).toBe(0);
  });
});

describe("pull, sync and merge conflicts for a worktree (P2-T7-12)", () => {
  const sync = (p: string, w: string, tail = "") => wtUrl(p, w, `/sync${tail}`);
  /** A worktree with one commit of its own, and the base branch moved on by one commit in the person's own checkout. */
  async function diverged(baseFile = "b.txt", wtFile = "w.txt", body = ["base\n", "mine\n"]) {
    const made = await addRepoProject();
    const wt = await newWorktree(made.project.id, { name: "sync-me" });
    const dir = join(root, "..", "worktrees", made.project.id, wt.id);
    writeFileSync(join(dir, wtFile), body[1]!);
    await client.post(wtUrl(made.project.id, wt.id, "/commit"), { message: "My change" });
    writeFileSync(join(root, "notes", baseFile), body[0]!);
    git(join(root, "notes"), "add", "-A"); git(join(root, "notes"), "commit", "-q", "-m", "Base moved");
    return { ...made, wt, dir };
  }
  test("sync_status_shows_ahead_and_behind_versus_the_base_branch", async () => {
    const { project, wt } = await diverged();
    const res = await client.get(sync(project.id, wt.id));
    expect(res.status).toBe(200);
    expect(await json(res)).toMatchObject({ base_branch: "main", ahead: 1, behind: 1, uncommitted: false, has_remote: true, fetched: false, conflict_files: [], in_progress: null });
  });
  test("update_merges_the_base_in_and_says_so_and_a_second_run_is_up_to_date", async () => {
    const { project, wt, dir } = await diverged();
    const res = await client.post(sync(project.id, wt.id, "/update"), {});
    expect(res.status).toBe(200);
    expect(await json(res)).toMatchObject({ result: "updated", strategy: "merge", files: [] });
    expect(readFileSync(join(dir, "b.txt"), "utf8")).toBe("base\n");
    expect(readFileSync(join(dir, "w.txt"), "utf8")).toBe("mine\n");
    const again = await json(await client.post(sync(project.id, wt.id, "/update"), {}));
    expect(again.result).toBe("already_up_to_date");
    expect(await json(await client.get(sync(project.id, wt.id)))).toMatchObject({ behind: 0 });
  });
  test("update_by_rebase_only_when_asked", async () => {
    const { project, wt, dir } = await diverged();
    const before = git(dir, "rev-parse", "HEAD");
    const res = await json(await client.post(sync(project.id, wt.id, "/update"), { strategy: "rebase" }));
    expect(res).toMatchObject({ result: "updated", strategy: "rebase" });
    expect(git(dir, "rev-parse", "HEAD")).not.toBe(before);
    expect(git(dir, "rev-list", "--merges", "--count", "HEAD")).toBe("0");
    expect(git(dir, "merge-base", "HEAD", "main")).toBe(git(join(root, "notes"), "rev-parse", "main"));
  });
  test("a_conflict_lists_the_files_and_leaves_the_worktree_as_it_was", async () => {
    const { project, wt, dir } = await diverged("c.txt", "c.txt", ["theirs\n", "mine\n"]);
    const head = git(dir, "rev-parse", "HEAD");
    for (const strategy of ["merge", "rebase"]) {
      const res = await json(await client.post(sync(project.id, wt.id, "/update"), { strategy }));
      expect(res).toMatchObject({ result: "conflicts", strategy, files: ["c.txt"], aborted: true });
      expect(git(dir, "rev-parse", "HEAD")).toBe(head);
      expect(git(dir, "status", "--porcelain")).toBe("");
      expect(readFileSync(join(dir, "c.txt"), "utf8")).toBe("mine\n");
    }
  });
  test("keep_conflicts_leaves_markers_to_resolve_then_abort_puts_it_back", async () => {
    const { project, wt, dir } = await diverged("c.txt", "c.txt", ["theirs\n", "mine\n"]);
    const head = git(dir, "rev-parse", "HEAD");
    const res = await json(await client.post(sync(project.id, wt.id, "/update"), { keep_conflicts: true }));
    expect(res).toMatchObject({ result: "conflicts", files: ["c.txt"], aborted: false });
    expect(readFileSync(join(dir, "c.txt"), "utf8")).toContain("<<<<<<<");
    const st = await json(await client.get(sync(project.id, wt.id)));
    expect(st).toMatchObject({ in_progress: "merge", conflict_files: ["c.txt"] });
    expect((await client.post(sync(project.id, wt.id, "/update"), {})).status).toBe(409); // finish or abort first
    expect((await client.post(sync(project.id, wt.id, "/abort"), {})).status).toBe(200);
    expect(git(dir, "rev-parse", "HEAD")).toBe(head);
    expect(git(dir, "status", "--porcelain")).toBe("");
    expect((await client.post(sync(project.id, wt.id, "/abort"), {})).status).toBe(409); // nothing to abort
  });
  test("resolving_and_committing_finishes_a_kept_merge", async () => {
    const { project, wt, dir } = await diverged("c.txt", "c.txt", ["theirs\n", "mine\n"]);
    await client.post(sync(project.id, wt.id, "/update"), { keep_conflicts: true });
    writeFileSync(join(dir, "c.txt"), "both\n");
    expect((await client.post(wtUrl(project.id, wt.id, "/commit"), { message: "Resolve" })).status).toBe(200);
    expect(await json(await client.get(sync(project.id, wt.id)))).toMatchObject({ behind: 0, in_progress: null, conflict_files: [] });
  });
  test("uncommitted_work_and_rebase_with_keep_are_refused_before_git_runs", async () => {
    const { project, wt, dir } = await diverged();
    writeFileSync(join(dir, "dirty.txt"), "x\n");
    const res = await client.post(sync(project.id, wt.id, "/update"), {});
    expect(res.status).toBe(409);
    expect((await json(res)).error).toContain("Commit");
    expect((await client.post(sync(project.id, wt.id, "/update"), { strategy: "rebase", keep_conflicts: true })).status).toBe(400);
    expect((await client.post(sync(project.id, wt.id, "/update"), { strategy: "squash" })).status).toBe(400);
  });
  test("repo_hooks_never_run_during_an_update", async () => {
    const { project, wt, dir } = await diverged();
    const marker = join(tmpdir(), `maipai-hook-${Date.now()}`); scratch.push(marker);
    for (const h of ["pre-merge-commit", "post-merge", "pre-rebase", "post-checkout", "post-rewrite", "commit-msg", "prepare-commit-msg"]) {
      const f = join(root, "notes", ".git", "hooks", h);
      writeFileSync(f, `#!/bin/sh\necho ran > "${marker}"\n`, { mode: 0o755 });
    }
    expect((await client.post(sync(project.id, wt.id, "/update"), {})).status).toBe(200);
    expect(existsSync(marker)).toBe(false);
    expect(dir).toBeTruthy();
  });
  test("fetch_needs_confirmation_then_brings_the_remote_base_and_update_can_use_it", async () => {
    const { project, wt, bare, dir } = await diverged();
    const other = mkdtempSync(join(tmpdir(), "maipai-other-")); scratch.push(other);
    git(other, "clone", "-q", bare, "."); writeFileSync(join(other, "r.txt"), "remote\n");
    git(other, "add", "-A"); git(other, "commit", "-q", "-m", "Remote moved"); git(other, "push", "-q", "origin", "main");
    expect((await client.post(sync(project.id, wt.id, "/fetch"), {})).status).toBe(400); // needs confirm
    const f = await client.post(sync(project.id, wt.id, "/fetch"), { confirm: true });
    expect(f.status).toBe(200);
    const st = await json(await client.get(sync(project.id, wt.id)));
    expect(st).toMatchObject({ fetched: true, remote_behind: 1 }); // the remote main has "Remote moved", which the worktree lacks
    const res = await json(await client.post(sync(project.id, wt.id, "/update"), { source: "remote" }));
    expect(res).toMatchObject({ result: "updated" });
    expect(readFileSync(join(dir, "r.txt"), "utf8")).toBe("remote\n");
    expect(git(join(root, "notes"), "status", "--porcelain")).toBe(""); // the person's own checkout never moves
  });
  test("update_from_the_remote_before_any_fetch_and_fetch_without_a_remote_say_what_to_do", async () => {
    const { project, wt } = await diverged();
    const res = await client.post(sync(project.id, wt.id, "/update"), { source: "remote" });
    expect(res.status).toBe(409);
    expect((await json(res)).error).toContain("Fetch");
    const p = mkdtempSync(join(root, "plain-")); scratch.push(p);
    const name = p.split("/").pop()!; makeRepo(p);
    const added = await json(await client.post("/api/code/projects", { path: name }));
    const w2 = await newWorktree(added.id);
    const nf = await client.post(sync(added.id, w2.id, "/fetch"), { confirm: true });
    expect(nf.status).toBe(409);
    expect((await json(nf)).error).toContain("remote");
  });
});

describe("safe undo of a project worktree", () => {
  async function checkpointed() {
    const { project } = await addRepoProject();
    const session = (await json(await client.post("/api/code/sessions", { title: "Undo me", repo: { kind: "none", base_branch: "main", work_branch: "code/undo" }, environment_id: "cenv-abcdef12" }))) as { id: string };
    const wt = await newWorktree(project.id, { session_id: session.id });
    const dir = join(root, "..", "worktrees", project.id, wt.id);
    writeFileSync(join(dir, "a.txt"), "edited\n");
    const cp = await json(await client.post(wtUrl(project.id, wt.id, "/checkpoints"), { label: "good" }));
    writeFileSync(join(dir, "a.txt"), "worse\n"); writeFileSync(join(dir, "later.txt"), "l\n");
    return { project, wt, dir, cp, session };
  }
  test("the preview names the files and commits, and changes nothing", async () => {
    const { project, wt, dir, cp } = await checkpointed();
    const res = await client.get(wtUrl(project.id, wt.id, `/undo/preview?checkpoint_id=${cp.id}`));
    expect(res.status).toBe(200);
    expect(await json<unknown>(res)).toEqual({ files: ["a.txt", "later.txt"], count: 2, commits: 0 });
    expect(readFileSync(join(dir, "a.txt"), "utf8")).toBe("worse\n");
  });
  test("undo saves the current state first, so it can be undone", async () => {
    const { project, wt, dir, cp } = await checkpointed();
    expect((await client.post(wtUrl(project.id, wt.id, "/undo"), { checkpoint_id: cp.id })).status).toBe(200);
    const listed = await json<{ checkpoints: { id: string; label: string }[] }>(await client.get(wtUrl(project.id, wt.id, "/checkpoints")));
    const before = listed.checkpoints.find((c) => c.label === "Before going back")!;
    expect(before).toBeDefined();
    expect((await client.post(wtUrl(project.id, wt.id, "/undo"), { checkpoint_id: before.id })).status).toBe(200);
    expect(readFileSync(join(dir, "a.txt"), "utf8")).toBe("worse\n");
    expect(readFileSync(join(dir, "later.txt"), "utf8")).toBe("l\n");
  });
  test("undo is refused while the session's turn is running", async () => {
    const { project, wt, dir, cp, session } = await checkpointed();
    const turn = submitTurn(db.select().from(people).where(eq(people.id, sage.id)).get()! as never, session.id, "go");
    await settled();
    const res = await client.post(wtUrl(project.id, wt.id, "/undo"), { checkpoint_id: cp.id });
    expect(res.status).toBe(409);
    expect(readFileSync(join(dir, "a.txt"), "utf8")).toBe("worse\n");
    rig.agent.finishAll();
    await turnFinished(turn.turn_id);
  });
  test("undo is refused when the worktree was switched to another branch, so no other branch moves", async () => {
    const { project, wt, dir, cp } = await checkpointed();
    git(dir, "stash", "-u"); git(dir, "switch", "-q", "-c", "someone-elses-work");
    const res = await client.post(wtUrl(project.id, wt.id, "/undo"), { checkpoint_id: cp.id });
    expect(res.status).toBe(409);
    expect((await json<{ error: string }>(res)).error).toContain(wt.branch);
  });
});
