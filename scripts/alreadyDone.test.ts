import { expect, test } from "bun:test";
import { copyFileSync, mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const script = join(import.meta.dir, "already-done.sh");
const env = { ...process.env, GIT_AUTHOR_NAME: "Test", GIT_AUTHOR_EMAIL: "test@example.com", GIT_COMMITTER_NAME: "Test", GIT_COMMITTER_EMAIL: "test@example.com" };
const run = (cwd: string, args: string[], home?: string) => Bun.spawnSync(args, { cwd, env: { ...env, ...(home ? { HOME: home } : {}) } });
const git = (cwd: string, ...args: string[]) => run(cwd, ["git", ...args]);

function fixture() {
  const root = mkdtempSync(join(tmpdir(), "already-done-"));
  const repo = join(root, "repo");
  const wt = join(root, "wt-x");
  const home = join(root, "home");
  mkdirSync(repo);
  mkdirSync(home);
  mkdirSync(join(repo, "scripts"));
  copyFileSync(script, join(repo, "scripts", "already-done.sh"));
  expect(git(repo, "init", "-q", "-b", "main").exitCode).toBe(0);
  mkdirSync(join(repo, "src"));
  writeFileSync(join(repo, "src", "base.txt"), "base\n");
  expect(git(repo, "add", ".").exitCode).toBe(0);
  expect(git(repo, "commit", "-qm", "base").exitCode).toBe(0);
  expect(git(repo, "update-ref", "refs/remotes/origin/main", "HEAD").exitCode).toBe(0);
  expect(git(repo, "worktree", "add", "-q", "-b", "wt/x", wt).exitCode).toBe(0);
  writeFileSync(join(wt, "src", "a.txt"), "change\n");
  expect(git(wt, "add", ".").exitCode).toBe(0);
  expect(git(wt, "commit", "-qm", "change a").exitCode).toBe(0);
  return { repo, home, script: join(repo, "scripts", "already-done.sh") };
}

test("lists a wt branch that changed the requested path", () => {
  const f = fixture();
  const r = run(f.repo, ["bash", f.script, "src/a.txt"], f.home);
  expect(r.exitCode).toBe(0);
  expect(r.stdout.toString()).toContain("wt/x");
});

test("does not list a merged wt branch", () => {
  const f = fixture();
  const wt = join(f.repo, "wt-x");
  const branchTip = git(f.repo, "rev-parse", "wt/x").stdout.toString().trim();
  expect(git(f.repo, "checkout", "-q", "main").exitCode).toBe(0);
  expect(git(f.repo, "merge", "-qm", "merge change", branchTip).exitCode).toBe(0);
  expect(git(f.repo, "update-ref", "refs/remotes/origin/main", "HEAD").exitCode).toBe(0);
  const r = run(f.repo, ["bash", f.script, "src/a.txt"], f.home);
  expect(r.exitCode).toBe(0);
  expect(r.stdout.toString()).not.toContain("wt/x");
});

test("prints nothing found for an unused word", () => {
  const f = fixture();
  const r = run(f.repo, ["bash", f.script, "zzzunused"], f.home);
  expect(r.exitCode).toBe(0);
  expect(r.stdout.toString().trim()).toBe("nothing found");
});
