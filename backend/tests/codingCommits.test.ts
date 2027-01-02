// The Code panel's commit list: read only, from a clean copy of the session's branch, credentials removed, gated like every Code read.
import { afterEach, beforeEach, describe, expect, test, setDefaultTimeout } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { __allowFileRemotesForTests, cloneIntoWorkspace } from "@/lib/gitHost";
import { gitCredentialFor, storeConnection } from "@/lib/gitConnections";
import { createCodingSession } from "@/lib/codingSessions";
import { __setWorkspaceRootForTests, codingWorkspace } from "@/lib/codingShare";
import { setHouseholdSettingValue } from "@/lib/settings";
import { sessionCommit, sessionCommits } from "@/lib/codingCommits";
import { input, owner, person, startRig } from "./codingRig";

let base = ""; let rig: ReturnType<typeof startRig>;
const env = (home: string) => ({ PATH: "/usr/bin:/bin:/usr/local/bin:/opt/homebrew/bin", HOME: home, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1", GIT_AUTHOR_NAME: "Willow", GIT_AUTHOR_EMAIL: "w@example.com", GIT_COMMITTER_NAME: "Willow", GIT_COMMITTER_EMAIL: "w@example.com" });
const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, env: env(base), encoding: "utf8" });
const KEY = "maipai_" + "a1B2".repeat(6);
beforeEach(() => { rig = startRig(); base = mkdtempSync(join(tmpdir(), "code-log-")); __allowFileRemotesForTests(true); __setWorkspaceRootForTests(join(base, "coding")); });
afterEach(() => { rig.restore(); __setWorkspaceRootForTests(null); __allowFileRemotesForTests(false); rmSync(base, { recursive: true, force: true }); });

async function ready() {
  const a = owner(); const remote = join(base, "remote.git");
  const conn = storeConnection(a.id, "github", "github.com", { account: "willow", expiresAt: null }, "gho_" + "x".repeat(22), "test");
  git(base, "init", "--bare", "-b", "main", remote);
  const seed = join(base, "seed"); git(base, "clone", remote, seed); writeFileSync(join(seed, "README.md"), "hi\n"); git(seed, "add", "-A"); git(seed, "commit", "-m", "first"); git(seed, "push", "origin", "main");
  const s = createCodingSession(a, input({ repo: { kind: "github", connection_id: conn.id, full_name: "willow/app", base_branch: "main", work_branch: "maipai/fix" } }));
  const ws = codingWorkspace(a.id, s.id); mkdirSync(join(ws, ".."), { recursive: true });
  await cloneIntoWorkspace({ personId: a.id, credential: gitCredentialFor(a.id, conn.id)!, owner: "willow", repo: "app", destination: ws, sessionBranch: "maipai/fix", remote: { url: remote } });
  writeFileSync(join(ws, "env.txt"), `key ${KEY}\n`); git(ws, "add", "-A"); git(ws, "commit", "-m", `add ${KEY}`);
  return { a, s, ws };
}

// Each test runs real git; on a busy machine that passes five seconds.
setDefaultTimeout(60_000);

describe("commits of the session's branch", () => {
  test("newest first with credentials removed, and one commit's diff", async () => {
    const { a, s } = await ready();
    const list = await sessionCommits(a, s.id);
    expect(list.commits.map((c) => c.subject.replace(/add .*/, "add"))).toEqual(["add", "first"]);
    expect(JSON.stringify(list)).not.toContain("maipai_a1B2");
    expect(JSON.stringify(list)).not.toContain("example.com");
    const one = await sessionCommit(a, s.id, list.commits[0]!.id);
    expect(one.diff).toContain("+key ");
    expect(one.diff).not.toContain("maipai_a1B2");
  });
  test("stops at 50", async () => {
    const { a, s, ws } = await ready();
    for (let i = 0; i < 55; i++) git(ws, "commit", "--allow-empty", "-m", `c${i}`);
    expect((await sessionCommits(a, s.id)).commits.length).toBe(50);
  });
  test("a planted hook or config does not run, and only a commit id of this branch is read", async () => {
    const { a, s, ws } = await ready();
    const mark = join(base, "ran");
    git(ws, "config", "core.fsmonitor", `touch ${mark}`); git(ws, "config", "log.showSignature", "true"); git(ws, "config", "gpg.program", `touch ${mark}`);
    await sessionCommits(a, s.id);
    for (const id of ["HEAD", "main", "--output=/tmp/x", "0".repeat(40)]) await expect(sessionCommit(a, s.id, id)).rejects.toThrow("not on this branch");
    expect(await Bun.file(mark).exists()).toBe(false);
  });
  test("another person, a child without Coding and Coding off are refused; no repository has none", async () => {
    const { a, s } = await ready();
    await expect(sessionCommits(owner(), s.id)).rejects.toThrow("not found");
    await expect(sessionCommits(person("child"), s.id)).rejects.toThrow("not allowed");
    expect((await sessionCommits(a, createCodingSession(a, input()).id)).available).toBe(false);
    setHouseholdSettingValue("coding.enabled", false);
    await expect(sessionCommits(a, s.id)).rejects.toThrow("turned off");
  });
});
