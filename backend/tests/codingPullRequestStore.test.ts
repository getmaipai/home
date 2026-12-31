// CODE-PR-04 (docs/design/code-pr-ci-loop-2026-12-25.md sections 3.1, 3.2, 3.6): one stored pull request for sessions and worktrees, the copy of the old
// session values, the worktree route against a fake host, and the adult-only gate (a teen with a Code grant is refused by its own test). Real git, fake host.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { Database } from "bun:sqlite";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { codingPullRequests, codingWorktrees, people } from "@/db/schema";
import { ensureProjectsRoot } from "@/lib/codingImportRoots";
import { __allowFileRemotesForTests } from "@/lib/gitHost";
import { storeConnection } from "@/lib/gitConnections";
import { createCodingSession, getCodingSession } from "@/lib/codingSessions";
import { setSecretScanner } from "@/lib/codingShare";
import { __setPullRequestDepsForTests, createCodingPullRequest } from "@/lib/codingPullRequest";
import { __setWorktreePushUrlForTests, createWorktreePullRequest } from "@/lib/codingProjects";
import { getPullRequest, listOpenPullRequests, pullRequestForSession, pullRequestForWorktree, requirePullRequestAccess, upsertPullRequest } from "@/lib/codingPullRequestStore";
import { erasePersonData } from "@/lib/personLifecycle";
import { setHouseholdSettingValue } from "@/lib/settings";
import type { PersonRow } from "@/types";
import { TestClient } from "./client";
import { input, owner, person, startRig } from "./codingRig";

setDefaultTimeout(60_000);
const TOKEN = ["gho", "RUNTIMEBUILTFAKETOKEN123456"].join("_"); // built at run time so the scan stays clean
const CLEAN = { PATH: process.env.PATH ?? "", HOME: tmpdir(), GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_SYSTEM: "/dev/null", GIT_AUTHOR_NAME: "Test", GIT_AUTHOR_EMAIL: "t@example.com", GIT_COMMITTER_NAME: "Test", GIT_COMMITTER_EMAIL: "t@example.com" };
function git(cwd: string, ...args: string[]): string {
  const r = spawnSync("git", args, { cwd, env: CLEAN, encoding: "utf8" });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")} failed: ${r.stderr}`);
  return r.stdout.trim();
}
const json = async <T = any>(res: Response): Promise<T> => (await res.json()) as T;

const calls: Array<{ url: string; method: string; auth: string | null; body: Record<string, unknown> }> = [];
let hostReply: () => Response;
const fakeFetch = (async (url: URL | string, init?: RequestInit) => { calls.push({ url: String(url), method: String(init?.method), auth: new Headers(init?.headers).get("authorization"), body: JSON.parse(String(init?.body ?? "{}")) }); return hostReply(); }) as unknown as typeof fetch;
const publicDns = async () => ({ address: "203.0.113.7", family: 4 });

let rig: ReturnType<typeof startRig>; let client: TestClient; let sage: PersonRow; let root: string; const scratch: string[] = [];
beforeEach(async () => {
  rig = startRig(); client = new TestClient(); __allowFileRemotesForTests(true); setSecretScanner(async () => []); calls.length = 0;
  hostReply = () => new Response(JSON.stringify({ html_url: "https://github.com/willow/app/pull/12", number: 12, draft: true }), { status: 201 });
  __setPullRequestDepsForTests({ fetch: fakeFetch, dnsLookup: publicDns });
  await client.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
  sage = db.select().from(people).where(eq(people.displayName, "Sage")).get()! as PersonRow;
  root = ensureProjectsRoot(sage.id);
});
afterEach(() => {
  rig.restore(); __allowFileRemotesForTests(false); setSecretScanner(null); __setPullRequestDepsForTests(null); __setWorktreePushUrlForTests(null);
  for (const d of scratch.splice(0)) rmSync(d, { recursive: true, force: true });
});

/** A repository in the projects folder whose origin is a GitHub address; pushes are redirected to a local bare repository (the test seam), the host is the fake. */
async function hostedProject(name = "app") {
  const bare = mkdtempSync(join(tmpdir(), "maipai-bare-")); scratch.push(bare); git(bare, "init", "-q", "--bare", "-b", "main");
  mkdirSync(join(root, name), { recursive: true }); const dir = join(root, name);
  git(dir, "init", "-q", "-b", "main"); writeFileSync(join(dir, "a.txt"), "one\n"); git(dir, "add", "-A"); git(dir, "commit", "-q", "-m", "first");
  git(dir, "remote", "add", "origin", "https://github.com/willow/app.git");
  __setWorktreePushUrlForTests(bare);
  const connection = storeConnection(sage.id, "github", "github.com", { account: "willow", expiresAt: null }, TOKEN, "test");
  const project = await json(await client.post("/api/code/projects", { path: name }));
  const wt = await json(await client.post(`/api/code/projects/${project.id}/worktrees`, { name: "fix-it" }));
  const wtDir = join(root, "..", "worktrees", project.id, wt.id);
  writeFileSync(join(wtDir, "p.txt"), "p\n");
  expect((await client.post(`/api/code/projects/${project.id}/worktrees/${wt.id}/commit`, { message: "Add p" })).status).toBe(200);
  return { project, wt, bare, wtDir, connection };
}
const prUrl = (p: string, w: string) => `/api/code/projects/${p}/worktrees/${w}/pull-request`;

describe("the migration", () => {
  test("copies every non-null session pull_request into the table and leaves the column alone", () => {
    const dir = join(import.meta.dir, "../src/db/migrations");
    const file = readdirSync(dir).find((n) => n.endsWith(".sql") && readFileSync(join(dir, n), "utf8").includes("CREATE TABLE `coding_pull_requests`"));
    expect(file).toBeDefined();
    const statements = readFileSync(join(dir, file!), "utf8").split("--> statement-breakpoint");
    const old = new Database(":memory:"); old.exec("PRAGMA foreign_keys = OFF");
    old.exec("CREATE TABLE coding_sessions (id text PRIMARY KEY, person_id text NOT NULL, repo text NOT NULL, pull_request text, created_at text NOT NULL, hlc text NOT NULL, updated_at text NOT NULL DEFAULT '2026-12-01T00:00:00.000Z')");
    const put = old.query("INSERT INTO coding_sessions (id, person_id, repo, pull_request, created_at, hlc) VALUES (?, ?, ?, ?, ?, ?)");
    put.run("csess-aaaaaa0001", "person-aaaaaa0001", JSON.stringify({ kind: "github", connection_id: "gitc-aaaaaa0001", full_name: "willow/app", base_branch: "main", work_branch: "maipai/x" }), JSON.stringify({ url: "https://github.com/willow/app/pull/7", number: 7, draft: true }), "2026-12-01T10:00:00.000Z", "1:0:aaaaaa");
    put.run("csess-aaaaaa0002", "person-aaaaaa0002", JSON.stringify({ kind: "gitea", connection_id: "gitc-aaaaaa0002", full_name: "willow/app", base_branch: "main", work_branch: "maipai/y" }), JSON.stringify({ url: "https://git.example.com/willow/app/pulls/3", number: 3, draft: false }), "2026-12-02T10:00:00.000Z", "2:0:aaaaaa");
    put.run("csess-aaaaaa0003", "person-aaaaaa0001", JSON.stringify({ kind: "none", base_branch: "main", work_branch: "code/z" }), null, "2026-12-03T10:00:00.000Z", "3:0:aaaaaa");
    for (const s of statements) if (s.trim()) old.exec(s);
    const rows = old.query("SELECT * FROM coding_pull_requests ORDER BY number").all() as Array<Record<string, any>>;
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({ session_id: "csess-aaaaaa0002", person_id: "person-aaaaaa0002", connection_id: "gitc-aaaaaa0002", host_kind: "gitea", number: 3, url: "https://git.example.com/willow/app/pulls/3", draft: 0, state: "open", fix_attempts: 0, worktree_id: null });
    expect(rows[1]).toMatchObject({ session_id: "csess-aaaaaa0001", person_id: "person-aaaaaa0001", connection_id: "gitc-aaaaaa0001", host_kind: "github", number: 7, url: "https://github.com/willow/app/pull/7", draft: 1, state: "open" });
    expect(rows[1]!.id).toMatch(/^cpr-[a-z0-9]{6,}$/); expect(rows[1]!.hlc).toMatch(/^[0-9]+:[0-9]+:[a-z0-9]{6,}$/); expect(rows[1]!.provenance.length).toBeGreaterThan(0);
    expect(JSON.parse(rows[1]!.checks)).toEqual({ state: "none", items: [] });
    expect((old.query("SELECT COUNT(*) AS n FROM coding_sessions WHERE pull_request IS NOT NULL").get() as { n: number }).n).toBe(2); // the column stays as it was
  });
});

describe("the session wire", () => {
  test("keeps url, number and draft, reads them from the table, and gains state and checks once the host has been read", () => {
    const a = owner(); const s = createCodingSession(a, input({ title: "Plain" }));
    expect(getCodingSession(a, s.id)!.pull_request).toBeUndefined();
    const rec = upsertPullRequest(a, { sessionId: s.id, connectionId: "gitc-abcdef0001", hostKind: "github", number: 5, url: "https://github.com/willow/app/pull/5", draft: true });
    expect(rec.id).toMatch(/^cpr-[a-z0-9]{6,}$/);
    expect(getCodingSession(a, s.id)!.pull_request).toEqual({ url: "https://github.com/willow/app/pull/5", number: 5, draft: true });
    const checks = { state: "failing" as const, items: [{ name: "unit", state: "failing" as const, link: "https://github.com/willow/app/runs/1" }] };
    upsertPullRequest(a, { sessionId: s.id, connectionId: "gitc-abcdef0001", hostKind: "github", number: 5, url: "https://github.com/willow/app/pull/5", draft: true, state: "open", checks, checkedAt: "2026-12-26T10:00:00.000Z" });
    expect(db.select().from(codingPullRequests).all()).toHaveLength(1); // the same pull request updates in place
    expect(getCodingSession(a, s.id)!.pull_request).toEqual({ url: "https://github.com/willow/app/pull/5", number: 5, draft: true, state: "open", checks: { ...checks, checked_at: "2026-12-26T10:00:00.000Z" } });
  });
  test("a session whose old column holds an address that another session of the person owns in the table still resolves to that pull request", async () => {
    const a = owner(); const older = createCodingSession(a, input({ title: "Older" })); const newer = createCodingSession(a, input({ title: "Newer" })); const lone = createCodingSession(a, input({ title: "Lone" }));
    const url = "https://github.com/willow/app/pull/5";
    const rec = upsertPullRequest(a, { sessionId: newer.id, connectionId: "gitc-abcdef0001", hostKind: "github", number: 5, url, draft: false });
    const { codingSessions } = await import("@/db/schema");
    db.update(codingSessions).set({ pullRequest: { url, number: 5, draft: false } }).where(eq(codingSessions.id, older.id)).run(); // the old column the migration leaves in place
    expect(getCodingSession(a, older.id)!.pull_request).toEqual({ url, number: 5, draft: false });
    expect(pullRequestForSession(a, older.id)!.id).toBe(rec.id); expect(pullRequestForSession(a, newer.id)!.id).toBe(rec.id);
    expect(getCodingSession(a, lone.id)!.pull_request).toBeUndefined(); expect(pullRequestForSession(a, lone.id)).toBeNull();
    const other = owner(); const theirs = createCodingSession(other, input({ title: "Theirs" }));
    db.update(codingSessions).set({ pullRequest: { url, number: 5, draft: false } }).where(eq(codingSessions.id, theirs.id)).run();
    expect(pullRequestForSession(other, theirs.id)).toBeNull(); // another person's address is never borrowed
  });
  test("nothing writes the old session column any more", async () => {
    const a = owner(); const s = createCodingSession(a, input({ title: "Plain" }));
    upsertPullRequest(a, { sessionId: s.id, connectionId: "gitc-abcdef0001", hostKind: "github", number: 9, url: "https://github.com/willow/app/pull/9", draft: false });
    const { codingSessions } = await import("@/db/schema");
    expect(db.select().from(codingSessions).where(eq(codingSessions.id, s.id)).get()!.pullRequest).toBeNull();
  });
});

describe("who may use it", () => {
  test("a teen with a Code grant, a child, Coding off, and another person are refused with a plain sentence and zero host calls", async () => {
    const a = owner(); const s = createCodingSession(a, input({ title: "Plain" }));
    const { createGrant } = await import("@/lib/grants");
    const teen = person("teen"); expect(createGrant({ id: a.id, role: "owner" }, { person: teen.id, action: "use:code", effect: "allow" }).ok).toBe(true);
    expect(() => requirePullRequestAccess(teen)).toThrow(/adults/i);
    await expect(createWorktreePullRequest(teen, "proj-aaaaaa0001", "wtree-aaaaaa0001", { confirm: true })).rejects.toThrow(/adults/i);
    await expect(createCodingPullRequest(teen, s.id, { confirm: true })).rejects.toThrow(/adults/i);
    const child = person("child");
    expect(() => requirePullRequestAccess(child)).toThrow();
    await expect(createWorktreePullRequest(child, "proj-aaaaaa0001", "wtree-aaaaaa0001", { confirm: true })).rejects.toThrow();
    const rec = upsertPullRequest(a, { sessionId: s.id, connectionId: "gitc-abcdef0001", hostKind: "github", number: 5, url: "https://github.com/willow/app/pull/5", draft: true });
    const other = person("adult");
    expect(getPullRequest(other, rec.id)).toBeNull(); expect(listOpenPullRequests(other)).toEqual([]);
    expect(getPullRequest(a, rec.id)!.id).toBe(rec.id); expect(listOpenPullRequests(a).map((r) => r.id)).toEqual([rec.id]);
    await expect(createWorktreePullRequest(other, "proj-aaaaaa0001", "wtree-aaaaaa0001", { confirm: true })).rejects.toThrow(/not found/);
    setHouseholdSettingValue("coding.enabled", false);
    expect(() => requirePullRequestAccess(a)).toThrow(/turned off for this household/);
    expect(() => getPullRequest(a, rec.id)).toThrow(/turned off for this household/);
    expect(calls).toEqual([]);
  });
});

describe("the worktree route", () => {
  test("a confirmed request pushes, opens one draft on the host with the token only in the header, stores it, and asking again returns it", async () => {
    const { project, wt, bare, wtDir } = await hostedProject();
    expect((await client.post(prUrl(project.id, wt.id), {})).status).toBe(400); // needs confirm
    expect(calls).toEqual([]);
    const res = await client.post(prUrl(project.id, wt.id), { confirm: true, title: "Fix it" });
    expect(res.status).toBe(201); expect(await json<unknown>(res)).toEqual({ url: "https://github.com/willow/app/pull/12", number: 12, draft: true });
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ method: "POST", url: "https://api.github.com/repos/willow/app/pulls", auth: `Bearer ${TOKEN}` });
    expect(calls[0]!.body).toMatchObject({ title: "Fix it", head: wt.branch, base: "main", draft: true }); expect(JSON.stringify(calls[0]!.body)).not.toContain(TOKEN);
    expect(git(bare, "rev-parse", `refs/heads/${wt.branch}`)).toBe(git(wtDir, "rev-parse", "HEAD"));
    const stored = pullRequestForWorktree(sage, wt.id)!;
    expect(stored).toMatchObject({ number: 12, state: "open", hostKind: "github", worktreeId: wt.id, headSha: git(wtDir, "rev-parse", "HEAD") });
    expect(JSON.stringify(stored)).not.toContain(TOKEN);
    const again = await client.post(prUrl(project.id, wt.id), { confirm: true });
    expect(again.status).toBe(201); expect((await json(again)).number).toBe(12); expect(calls).toHaveLength(1); // one open pull request per branch
    expect(db.select().from(codingPullRequests).all()).toHaveLength(1);
  });
  test("a worktree that belongs to a session shows its pull request on that session too", async () => {
    const a = sage; const s = createCodingSession(a, input({ title: "Plain" }));
    const { project } = await hostedProject();
    const wt2 = await json(await client.post(`/api/code/projects/${project.id}/worktrees`, { session_id: s.id }));
    writeFileSync(join(root, "..", "worktrees", project.id, wt2.id, "q.txt"), "q\n");
    await client.post(`/api/code/projects/${project.id}/worktrees/${wt2.id}/commit`, { message: "Add q" });
    expect((await client.post(prUrl(project.id, wt2.id), { confirm: true })).status).toBe(201);
    expect(getCodingSession(a, s.id)!.pull_request).toEqual({ url: "https://github.com/willow/app/pull/12", number: 12, draft: true });
  });
  test("the default branch is refused before any host call, and so is a project with no connection to the host", async () => {
    const { project, wt, connection } = await hostedProject();
    db.update(codingWorktrees).set({ branch: "main" }).where(eq(codingWorktrees.id, wt.id)).run();
    const refused = await client.post(prUrl(project.id, wt.id), { confirm: true });
    expect(refused.status).toBe(400); expect((await json(refused)).error).toMatch(/maipai\/ branch|main branch/);
    db.update(codingWorktrees).set({ branch: wt.branch }).where(eq(codingWorktrees.id, wt.id)).run();
    const { revokeGitConnection } = await import("@/lib/gitConnections"); revokeGitConnection(sage.id, connection.id);
    const noHost = await client.post(prUrl(project.id, wt.id), { confirm: true });
    expect(noHost.status).toBe(400); expect((await json(noHost)).error).toMatch(/Connect github\.com/);
    expect(calls).toEqual([]); expect(db.select().from(codingPullRequests).all()).toEqual([]);
  });
  test("a host refusal stores nothing and says what to do", async () => {
    const { project, wt } = await hostedProject();
    hostReply = () => new Response("{}", { status: 422 });
    const res = await client.post(prUrl(project.id, wt.id), { confirm: true });
    expect(res.status).toBe(400); expect((await json(res)).error).toMatch(/may already exist/);
    expect(db.select().from(codingPullRequests).all()).toEqual([]);
  });
  test("the route needs a signed-in person", async () => {
    expect((await new TestClient().post(prUrl("proj-aaaaaa0001", "wtree-aaaaaa0001"), { confirm: true })).status).toBe(401);
  });
});

describe("erasing a person", () => {
  test("removes their stored pull requests and nobody else's", () => {
    const a = owner(); const b = owner();
    upsertPullRequest(a, { connectionId: "gitc-abcdef0001", hostKind: "github", number: 1, url: "https://github.com/willow/app/pull/1", draft: true });
    upsertPullRequest(b, { connectionId: "gitc-abcdef0002", hostKind: "github", number: 2, url: "https://github.com/willow/app/pull/2", draft: true });
    expect(db.select().from(codingPullRequests).all()).toHaveLength(2);
    erasePersonData(a.id, []);
    expect(db.select().from(codingPullRequests).all().map((r) => r.personId)).toEqual([b.id]);
  });
});
