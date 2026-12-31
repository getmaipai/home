// CODE-PR-02: the one reader of check status on a person's own git host, against a fake host. It folds GitHub and Gitea answers into one summary, keeps the
// token in the request header only, paces every call (and the pull request POST) through one bucket per connection and host, and never throws to the caller.
import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { gitCredentialFor, listGitConnections, storeConnection } from "@/lib/gitConnections";
import { __resetRateLimiterForTests, tryConsume } from "@/lib/rateLimiter";
import { __setChecksDepsForTests, consumeGitHostBucket, GIT_HOST_BUCKET, readChecks as realRead, type ChecksTarget } from "@/lib/codingChecks";
import { createGrant } from "@/lib/grants";
import { invalidatePass } from "@/lib/filter/passCache";
import { input, owner, person, startRig } from "./codingRig";

const TOKEN = ["gho", "RUNTIMEBUILTFAKETOKEN123456"].join("_"); // built at run time so the scan stays clean
const SHA = "0123456789abcdef0123456789abcdef01234567";
const publicDns = async () => ({ address: "203.0.113.7", family: 4 });
const json = (body: unknown, init: ResponseInit = {}) => new Response(JSON.stringify(body), { status: 200, ...init });
type Call = { url: string; method: string; auth: string | null; ifNoneMatch: string | null; ua: string | null };
const calls: Call[] = [];
let routes: Array<[RegExp, (headers: Headers, url: URL) => Response | Promise<Response>]> = [];
const fakeFetch = (async (url: URL | string, init?: RequestInit) => {
  const u = new URL(String(url)); const h = new Headers(init?.headers);
  calls.push({ url: String(url), method: String(init?.method), auth: h.get("authorization"), ifNoneMatch: h.get("if-none-match"), ua: h.get("user-agent") });
  const hit = routes.find(([re]) => re.test(u.pathname + u.search));
  return hit ? hit[1](h, u) : new Response("{}", { status: 404 });
}) as unknown as typeof fetch;
const on = (re: RegExp, handler: (h: Headers, u: URL) => Response | Promise<Response>) => { routes.unshift([re, handler]); };
const PR = /\/pulls\/7$/; const RUNS = /\/check-runs\?/; const STATUS = /\/status/;
const pr = (over: object = {}) => ({ state: "open", merged: false, head: { sha: SHA }, ...over });
const run = (over: object = {}) => ({ id: 1, name: "build", status: "completed", conclusion: "success", html_url: "https://github.com/willow/app/runs/1", output: { title: "t", summary: "s", annotations_count: 0 }, ...over });

let rig: ReturnType<typeof startRig>;
beforeEach(() => { rig = startRig(); calls.length = 0; routes = []; __resetRateLimiterForTests(); __setChecksDepsForTests({ fetch: fakeFetch, dnsLookup: publicDns }); });
afterEach(() => { rig.restore(); __setChecksDepsForTests(null); });

function connect(kind: "github" | "gitea" = "github", who = owner()) {
  const host = kind === "github" ? "github.com" : "git.example.com";
  const conn = storeConnection(who.id, kind, host, { account: "willow", expiresAt: null }, TOKEN, "test");
  const target: ChecksTarget = { connectionId: conn.id, hostKind: kind, host, owner: "willow", repo: "app", headSha: SHA, number: 7 };
  return { who, conn, target };
}
const githubHost = (over: { pr?: object; runs?: object[]; status?: object } = {}) => {
  on(PR, () => json(pr(over.pr))); on(RUNS, () => json({ total_count: (over.runs ?? []).length, check_runs: over.runs ?? [] }));
  on(STATUS, () => json(over.status ?? { state: "pending", total_count: 0, statuses: [] }));
};

/** Test helper: empties the pacing bucket before a read so a test can read many times. The tests that prove pacing call `realRead` directly. */
const readWithFreshBucket = async (...a: Parameters<typeof realRead>) => { __resetRateLimiterForTests(); return realRead(...a); };

describe("GitHub folds", () => {
  test("passing, pending, failing, none, skipped and unknown fold into one state", async () => {
    const { who, target } = connect();
    githubHost({ runs: [run(), run({ id: 2, name: "lint", conclusion: "neutral" })] });
    expect((await readWithFreshBucket(who, target)).state).toBe("passing");
    githubHost({ runs: [run(), run({ id: 2, name: "slow", status: "in_progress", conclusion: null })] });
    expect((await readWithFreshBucket(who, target)).state).toBe("pending");
    githubHost({ runs: [run(), run({ id: 3, name: "tests", conclusion: "failure" })] });
    const failing = await readWithFreshBucket(who, target);
    expect(failing.state).toBe("failing"); expect(failing.items.map((i) => [i.name, i.state])).toEqual([["build", "passing"], ["tests", "failing"]]);
    githubHost({ runs: [] }); // GitHub reports a combined "pending" with no statuses at all: that is nothing, not pending
    const none = await readWithFreshBucket(who, target); expect(none.state).toBe("none"); expect(none.items).toEqual([]);
    githubHost({ runs: [run({ conclusion: "skipped" })] });
    const skipped = await readWithFreshBucket(who, target); expect(skipped.items[0]!.state).toBe("skipped"); expect(skipped.state).toBe("passing");
    githubHost({ runs: [run({ conclusion: "stale" })] });
    expect((await readWithFreshBucket(who, target)).state).toBe("unknown");
  });
  test("the commit status joins the check runs, and a failing status fails the whole", async () => {
    const { who, target } = connect();
    githubHost({ runs: [run()], status: { state: "failure", total_count: 1, statuses: [{ context: "ci/legacy", state: "failure", target_url: "https://github.com/willow/app/s/1" }] } });
    const r = await readWithFreshBucket(who, target);
    expect(r.state).toBe("failing"); expect(r.items.map((i) => i.name)).toEqual(["build", "ci/legacy"]);
  });
  test("the pull request state is open, merged or closed; a closed one reads nothing more", async () => {
    const { who, target } = connect();
    githubHost({ pr: { state: "open" } }); expect((await readWithFreshBucket(who, target)).pullState).toBe("open");
    githubHost({ pr: { state: "closed", merged: true } }); expect((await readWithFreshBucket(who, target)).pullState).toBe("merged");
    calls.length = 0; githubHost({ pr: { state: "closed", merged: false } });
    const closed = await readWithFreshBucket(who, target); expect(closed.pullState).toBe("closed"); expect(calls).toHaveLength(1);
  });
  test("requests go to the documented paths with the token as a Bearer header and an honest user agent", async () => {
    const { who, target } = connect(); githubHost({ runs: [run()] }); await readWithFreshBucket(who, target);
    expect(calls.map((c) => c.url)).toEqual([
      "https://api.github.com/repos/willow/app/pulls/7",
      `https://api.github.com/repos/willow/app/commits/${SHA}/check-runs?per_page=100&filter=latest`,
      `https://api.github.com/repos/willow/app/commits/${SHA}/status?per_page=100`,
    ]);
    for (const c of calls) { expect(c.method).toBe("GET"); expect(c.auth).toBe(`Bearer ${TOKEN}`); expect(c.ua).toContain("MaiPai-Home"); }
  });
  test("at most 30 items come back", async () => {
    const { who, target } = connect(); githubHost({ runs: Array.from({ length: 45 }, (_, i) => run({ id: i + 1, name: `job ${i}` })) });
    expect((await readWithFreshBucket(who, target)).items).toHaveLength(30);
  });
});

describe("Gitea folds", () => {
  const giteaHost = (state: string, statuses: object[], prOver: object = {}) => {
    on(PR, () => json(pr(prOver))); on(STATUS, () => json({ state, total_count: statuses.length, statuses }));
  };
  test("passing, pending, failing and none from the combined status; two calls only", async () => {
    const { who, target } = connect("gitea");
    const s = (state: string, name = "ci") => ({ context: name, status: state, target_url: "https://git.example.com/willow/app/actions/runs/1" });
    giteaHost("success", [s("success")]); expect((await readWithFreshBucket(who, target)).state).toBe("passing");
    giteaHost("pending", [s("pending")]); expect((await readWithFreshBucket(who, target)).state).toBe("pending");
    giteaHost("failure", [s("success", "a"), s("failure", "b")]); const f = await readWithFreshBucket(who, target);
    expect(f.state).toBe("failing"); expect(f.items.map((i) => i.state)).toEqual(["passing", "failing"]);
    giteaHost("pending", []); expect((await readWithFreshBucket(who, target)).state).toBe("none");
    giteaHost("error", [s("error")]); expect((await readWithFreshBucket(who, target)).state).toBe("failing");
    calls.length = 0; giteaHost("success", [s("success")], { state: "closed", merged: true });
    const merged = await readWithFreshBucket(who, target); expect(merged.pullState).toBe("merged");
    giteaHost("success", [s("success")]); calls.length = 0; await readWithFreshBucket(who, target);
    expect(calls.map((c) => c.url)).toEqual(["https://git.example.com/api/v1/repos/willow/app/pulls/7", `https://git.example.com/api/v1/repos/willow/app/commits/${SHA}/status`]);
    for (const c of calls) expect(c.auth).toBe(`token ${TOKEN}`);
  });
});

describe("conditional reads", () => {
  test("a 304 on every call keeps the stored state and says so; the etag goes out as If-None-Match", async () => {
    const { who, target } = connect();
    const etagged = (tag: string, body: unknown) => (h: Headers) => h.get("if-none-match") === tag ? new Response(null, { status: 304 }) : json(body, { headers: { etag: tag } });
    on(PR, etagged('"p1"', pr())); on(RUNS, etagged('"r1"', { total_count: 1, check_runs: [run()] })); on(STATUS, etagged('"s1"', { state: "pending", total_count: 0, statuses: [] }));
    const first = await readWithFreshBucket(who, target);
    expect(first.etag).toBeTruthy(); expect(first.notModified).toBe(false); expect(first.state).toBe("passing");
    calls.length = 0;
    const again = await readWithFreshBucket(who, { ...target, etag: first.etag! });
    expect(again.notModified).toBe(true); expect(again.etag).toBe(first.etag); expect(again.pullState).toBe("open");
    expect(calls.map((c) => c.ifNoneMatch)).toEqual(['"p1"', '"r1"', '"s1"']);
  });
  test("when only some calls are unchanged, the changed answer still comes back whole", async () => {
    const { who, target } = connect();
    const gate = (tag: string, body: unknown) => (h: Headers) => h.get("if-none-match") === tag ? new Response(null, { status: 304 }) : json(body, { headers: { etag: tag } });
    on(PR, gate('"p1"', pr())); on(RUNS, gate('"r1"', { total_count: 1, check_runs: [run()] })); on(STATUS, gate('"s1"', { state: "pending", total_count: 0, statuses: [] }));
    const first = await readWithFreshBucket(who, target);
    on(RUNS, (h) => h.get("if-none-match") === '"r2"' ? new Response(null, { status: 304 }) : json({ total_count: 1, check_runs: [run({ conclusion: "failure" })] }, { headers: { etag: '"r2"' } }));
    const next = await readWithFreshBucket(who, { ...target, etag: first.etag! });
    expect(next.notModified).toBe(false); expect(next.state).toBe("failing"); expect(next.items[0]!.name).toBe("build");
    const after = await readWithFreshBucket(who, { ...target, etag: next.etag! }); // runs and the rest unchanged again: nothing stale is returned as new
    expect(after.state === "failing" || after.notModified).toBe(true);
  });
});

describe("the token", () => {
  test("it is only in the header: never in a url, a result, a message or a log, even when the host echoes it", async () => {
    const { who, target } = connect(); const logs = [spyOn(console, "log"), spyOn(console, "error"), spyOn(console, "warn")];
    githubHost({ runs: [run({ id: 9, conclusion: "failure", output: { title: `fails with ${TOKEN}`, summary: `token ${TOKEN}`, annotations_count: 1 } })] });
    on(/annotations/, () => json([{ path: "a.ts", start_line: 3, end_line: 3, annotation_level: "failure", title: "x", message: `leaked ${TOKEN}` }]));
    const r = await readWithFreshBucket(who, target);
    expect(calls.every((c) => !c.url.includes(TOKEN))).toBe(true); expect(calls.every((c) => c.auth === `Bearer ${TOKEN}`)).toBe(true);
    const text = JSON.stringify([r, logs.map((l) => l.mock.calls)]); expect(text).not.toContain(TOKEN); expect(text).toContain("[credential removed]");
    expect(listGitConnections(who)[0]!.status).toBe("active");
  });
});

describe("failing items carry the host's own words", () => {
  const failingRun = run({ id: 4, name: "tests", conclusion: "failure", output: { title: "3 tests failed", summary: "See the annotations.", annotations_count: 60 } });
  const note = (i: number) => ({ path: `src/f${i}.ts`, start_line: i + 1, end_line: i + 1, annotation_level: "failure", title: "Assertion", message: `expected ${i}` });
  test("title, summary and at most 50 annotations, with the annotation path and size asked for", async () => {
    const { who, target } = connect(); githubHost({ runs: [failingRun, run()] });
    on(/annotations/, () => json(Array.from({ length: 60 }, (_, i) => note(i))));
    const r = await readWithFreshBucket(who, target); const bad = r.items.find((i) => i.name === "tests")!;
    expect(bad.detail!.title).toBe("3 tests failed"); expect(bad.detail!.summary).toBe("See the annotations."); expect(bad.detail!.annotations).toHaveLength(50);
    expect(bad.detail!.annotations[0]).toMatchObject({ path: "src/f0.ts", line: 1, message: "expected 0" });
    expect(calls.find((c) => c.url.includes("/annotations"))!.url).toBe("https://api.github.com/repos/willow/app/check-runs/4/annotations?per_page=50");
    expect(r.items.find((i) => i.name === "build")!.detail).toBeUndefined();
  });
  test("everything is capped at 20,000 characters in all", async () => {
    const { who, target } = connect();
    githubHost({ runs: [1, 2, 3].map((id) => run({ id, name: `t${id}`, conclusion: "failure", output: { title: "x".repeat(5000), summary: "y".repeat(9000), annotations_count: 1 } })) });
    on(/annotations/, () => json(Array.from({ length: 50 }, (_, i) => ({ ...note(i), message: "m".repeat(900) }))));
    const r = await readWithFreshBucket(who, target);
    const chars = r.items.reduce((n, i) => n + (i.detail ? i.detail.title.length + i.detail.summary.length + i.detail.annotations.reduce((a, x) => a + x.path.length + x.title.length + x.message.length, 0) : 0), 0);
    expect(chars).toBeGreaterThan(0); expect(chars).toBeLessThanOrEqual(20_000);
  });
  test("Gitea has no annotations: the status description is the title", async () => {
    const { who, target } = connect("gitea");
    on(PR, () => json(pr())); on(STATUS, () => json({ state: "failure", total_count: 1, statuses: [{ context: "ci", status: "failure", description: "Build broke", target_url: "https://git.example.com/x/1" }] }));
    const r = await readWithFreshBucket(who, target); expect(r.items[0]!.detail).toEqual({ title: "Build broke", summary: "", annotations: [] });
  });
});

describe("links", () => {
  test("only https links on the connection's own host are returned", async () => {
    const { who, target } = connect();
    githubHost({ runs: [run({ id: 1, name: "ok" }), run({ id: 2, name: "off", html_url: "https://evil.example.net/r/2" }), run({ id: 3, name: "plain", html_url: "http://github.com/r/3" }), run({ id: 4, name: "creds", html_url: "https://u:p@github.com/r/4" })],
      status: { state: "success", total_count: 1, statuses: [{ context: "external", state: "success", target_url: "https://ci.example.org/run/9" }] } });
    const r = await readWithFreshBucket(who, target);
    expect(r.items.map((i) => [i.name, i.link])).toEqual([["ok", "https://github.com/willow/app/runs/1"], ["off", null], ["plain", null], ["creds", null], ["external", null]]);
  });
});

describe("failures never throw and say what to do", () => {
  const message = (r: Awaited<ReturnType<typeof realRead>>) => { expect(r.state).toBe("unknown"); expect(r.message).toBeTruthy(); expect(r.message).not.toContain(TOKEN); return r.message!; };
  test("a redirect is refused and never followed with the token", async () => {
    const { who, target } = connect(); on(PR, () => new Response(null, { status: 302, headers: { location: "https://evil.example.net/steal" } }));
    const r = await readWithFreshBucket(who, target); message(r); expect(r.stop).toBe("gone"); expect(calls).toHaveLength(1); expect(calls.every((c) => c.url.startsWith("https://api.github.com/"))).toBe(true);
  });
  test("a 401 marks the connection failing and stops with auth", async () => {
    const { who, target, conn } = connect(); on(PR, () => new Response("{}", { status: 401 }));
    const r = await readWithFreshBucket(who, target); expect(r.stop).toBe("auth"); expect(message(r)).toContain("Replace the git connection"); // Home has no screen for git connections yet, so the line names none
    expect(listGitConnections(who).find((c) => c.id === conn.id)!.status).toBe("failing"); expect(gitCredentialFor(who.id, conn.id)).toBeNull();
  });
  test("a 403 that is not a rate limit stops with scope and the plain line", async () => {
    const { who, target } = connect(); on(PR, () => new Response(JSON.stringify({ message: "Resource not accessible by personal access token" }), { status: 403 }));
    const r = await readWithFreshBucket(who, target); expect(r.stop).toBe("scope"); expect(message(r)).toBe("Home could not read the checks. Your token may need read access to checks.");
    expect(listGitConnections(who)[0]!.status).toBe("active");
  });
  test("a token that cannot read check runs falls back to Actions runs and the commit status", async () => {
    const { who, target } = connect(); on(PR, () => json(pr())); on(RUNS, () => new Response("{}", { status: 403 }));
    on(/\/actions\/runs\?/, () => json({ total_count: 2, workflow_runs: [{ id: 5, name: "CI", display_title: "CI on main", status: "completed", conclusion: "failure", html_url: "https://github.com/willow/app/actions/runs/5", head_sha: SHA }, { id: 6, name: "Lint", status: "completed", conclusion: "success", html_url: "https://github.com/willow/app/actions/runs/6" }] }));
    on(STATUS, () => json({ state: "pending", total_count: 0, statuses: [] }));
    const r = await readWithFreshBucket(who, target);
    expect(r.state).toBe("failing"); expect(r.stop).toBeUndefined(); expect(r.items.map((i) => [i.name, i.state])).toEqual([["CI", "failing"], ["Lint", "passing"]]);
    expect(calls.map((c) => c.url)).toContain(`https://api.github.com/repos/willow/app/actions/runs?head_sha=${SHA}&per_page=100`);
  });
  test("when check runs and Actions are both refused but the status answers, the state is unknown, never none or passing, and no stop", async () => {
    const { who, target } = connect(); on(PR, () => json(pr())); on(RUNS, () => new Response("{}", { status: 403 })); on(/\/actions\/runs\?/, () => new Response("{}", { status: 403 }));
    on(STATUS, () => json({ state: "success", total_count: 1, statuses: [{ context: "ci", state: "success", target_url: null }] }));
    const r = await readWithFreshBucket(who, target); expect(r.state).toBe("unknown"); expect(r.stop).toBeUndefined();
  });
  test("when every source refuses, the stop is scope and the sentence names the permissions the docs give", async () => {
    const { who, target } = connect(); on(PR, () => json(pr()));
    for (const re of [RUNS, /\/actions\/runs\?/, STATUS]) on(re, () => new Response("{}", { status: 403 }));
    const r = await readWithFreshBucket(who, target); expect(r.stop).toBe("scope");
    expect(message(r)).toBe("Home could not read the checks. Your token needs read access to Actions and Commit statuses.");
  });
  test("a rate-limit 403 reads the reset header; a retry-after header wins; a 429 with none waits 15 minutes", async () => {
    const { who, target } = connect(); const reset = Math.floor(Date.now() / 1000) + 600;
    on(PR, () => new Response("{}", { status: 403, headers: { "x-ratelimit-remaining": "0", "x-ratelimit-reset": String(reset) } }));
    const a = await readWithFreshBucket(who, target); expect(a.stop).toBe("rate"); expect(a.retryAfterMs!).toBeGreaterThan(590_000); expect(a.retryAfterMs!).toBeLessThanOrEqual(601_000);
    on(PR, () => new Response("{}", { status: 403, headers: { "retry-after": "90" } }));
    const b = await readWithFreshBucket(who, target); expect(b.stop).toBe("rate"); expect(b.retryAfterMs).toBe(90_000);
    on(PR, () => new Response("{}", { status: 429 }));
    const c = await readWithFreshBucket(who, target); expect(c.stop).toBe("rate"); expect(c.retryAfterMs).toBe(15 * 60_000);
    on(PR, () => new Response(JSON.stringify({ message: "You have exceeded a secondary rate limit." }), { status: 403 }));
    expect((await readWithFreshBucket(who, target)).stop).toBe("rate");
  });
  test("a timeout, a dropped connection and a 5xx give unknown, no stop", async () => {
    const { who, target } = connect();
    __setChecksDepsForTests({ fetch: (async () => { throw new DOMException("timed out", "TimeoutError"); }) as unknown as typeof fetch, dnsLookup: publicDns });
    const a = await readWithFreshBucket(who, target); message(a); expect(a.stop).toBeUndefined();
    __setChecksDepsForTests({ fetch: (async () => { throw new TypeError("socket closed"); }) as unknown as typeof fetch, dnsLookup: publicDns });
    message(await readWithFreshBucket(who, target));
    __setChecksDepsForTests({ fetch: fakeFetch, dnsLookup: publicDns }); on(PR, () => new Response("oops", { status: 503 }));
    const c = await readWithFreshBucket(who, target); message(c); expect(c.stop).toBeUndefined();
  });
  test("a private host address is refused with a next step", async () => {
    const { who, target } = connect("gitea");
    __setChecksDepsForTests({ fetch: fakeFetch, dnsLookup: async () => ({ address: "192.168.1.5", family: 4 }) });
    expect(message(await readWithFreshBucket(who, target))).toContain("public https host"); expect(calls).toHaveLength(0);
  });
  test("an answer that is not JSON, and a missing pull request, give unknown", async () => {
    const { who, target } = connect(); on(PR, () => new Response("<html>", { status: 200 })); message(await readWithFreshBucket(who, target));
    on(PR, () => new Response("{}", { status: 404 })); const gone = await readWithFreshBucket(who, target); message(gone); expect(gone.stop).toBe("gone");
  });
});

describe("who and where", () => {
  test("a teen who holds a Code grant and a child are refused with zero host calls", async () => {
    const admin = owner(); const teen = person("teen"); const child = person("child");
    expect(createGrant({ id: admin.id, role: "owner" }, { person: teen.id, action: "use:code", effect: "allow" }).ok).toBe(true); invalidatePass(teen.id);
    githubHost({ runs: [run()] });
    for (const minor of [teen, child]) {
      const { who, target } = connect("github", minor); // a stored connection must not be enough
      const r = await readWithFreshBucket(who, target); expect(r.state).toBe("unknown"); expect(r.message).toBeTruthy(); expect(r.stop).toBe("auth");
      if (minor === teen) expect(r.message).toContain("cannot be connected from this profile"); // the grant lets the teen use Code, not hold a git host
    }
    expect(calls).toEqual([]);
  });
  test("another person's connection, a connection of another kind or host, and bad names make no call", async () => {
    const { who, target } = connect(); const other = owner(); githubHost({ runs: [run()] });
    const theirs = await readWithFreshBucket(other, target); expect(theirs.state).toBe("unknown"); expect(theirs.stop).toBe("auth");
    expect((await readWithFreshBucket(who, { ...target, hostKind: "gitea" })).state).toBe("unknown");
    expect((await readWithFreshBucket(who, { ...target, host: "evil.example.net" })).state).toBe("unknown");
    expect((await readWithFreshBucket(who, { ...target, repo: "app/../../user" })).state).toBe("unknown");
    expect((await readWithFreshBucket(who, { ...target, headSha: "main?x=1" })).state).toBe("unknown");
    const bad = await readWithFreshBucket(who, { ...target, number: 0 }); expect(bad.state).toBe("unknown"); expect(bad.stop).toBe("gone");
    expect(calls).toEqual([]);
  });
  test("Coding off ends reading at once", async () => {
    const { who, target } = connect(); githubHost({ runs: [run()] });
    const { setHouseholdSettingValue } = await import("@/lib/settings"); setHouseholdSettingValue("coding.enabled", false);
    expect((await readWithFreshBucket(who, target)).state).toBe("unknown"); expect(calls).toEqual([]);
  });
});

describe("the bucket", () => {
  test("after nine calls the tenth is the last: the next read is paced with a short retry and makes no host call past it", async () => {
    const { who, target } = connect(); githubHost({ runs: [run()] });
    for (let i = 0; i < 3; i++) expect((await realRead(who, target)).state).toBe("passing"); // three calls each: nine tokens
    calls.length = 0;
    const r = await realRead(who, target); // the pull request takes the tenth token, the check runs find the bucket empty
    expect(r.state).toBe("unknown"); expect(r.retryAfterMs).toBeGreaterThan(0); expect(r.stop).toBeUndefined(); expect(calls).toHaveLength(1);
  });
  test("the pull request POST draws from the same bucket", async () => {
    const { who, conn } = connect();
    for (let i = 0; i < GIT_HOST_BUCKET.capacity; i++) expect(consumeGitHostBucket(conn.id, "api.github.com")).toBe(true);
    expect(consumeGitHostBucket(conn.id, "api.github.com")).toBe(false);
    expect(consumeGitHostBucket(conn.id, "API.GitHub.com")).toBe(false); // host case never splits the bucket
    expect(consumeGitHostBucket(conn.id, "git.example.com")).toBe(true); // another host has its own
    expect(who.id).toBeTruthy();
  });
  test("a read spends tokens from the key the POST uses", async () => {
    const { who, target, conn } = connect(); githubHost({ runs: [run()] }); await realRead(who, target); // three tokens
    let left = 0; while (consumeGitHostBucket(conn.id, "api.github.com")) left++;
    expect(left).toBe(GIT_HOST_BUCKET.capacity - 3);
    void tryConsume; void input;
  });
});

describe("review fixes", () => {
  test("every host string in items is scrubbed: the token by value and credential shapes; no query or fragment on a link; another port is refused", async () => {
    const { who, target } = connect(); const shape = ["ghp", "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789"].join("_");
    githubHost({ runs: [run({ id: 1, name: `build ${TOKEN}`, html_url: "https://github.com/willow/app/runs/1?token=abc#frag" }), run({ id: 2, name: `lint ${shape}`, html_url: "https://github.com:8443/willow/app/runs/2" })],
      status: { state: "success", total_count: 1, statuses: [{ context: `ctx ${TOKEN}`, state: "success", target_url: "https://github.com/willow/app/s/1?x=1" }] } });
    const r = await readWithFreshBucket(who, target); const text = JSON.stringify(r);
    expect(text).not.toContain(TOKEN); expect(text).not.toContain(shape); expect(text).toContain("[credential removed]");
    expect(r.items.map((i) => i.link)).toEqual(["https://github.com/willow/app/runs/1", null, "https://github.com/willow/app/s/1"]);
  });
  test("a failing run past the first page is found; an unread remainder never folds to passing", async () => {
    const { who, target } = connect(); on(PR, () => json(pr())); on(STATUS, () => json({ state: "pending", total_count: 0, statuses: [] }));
    const many = (n: number, from: number, over: object = {}) => Array.from({ length: n }, (_, i) => run({ id: from + i, name: `job ${from + i}`, ...over }));
    on(RUNS, (_h, u) => { const page = Number(u.searchParams.get("page") ?? "1"); return json({ total_count: 150, check_runs: page === 1 ? many(100, 1) : many(50, 101, { conclusion: "failure" }) }); });
    expect((await readWithFreshBucket(who, target)).state).toBe("failing");
    on(RUNS, (_h, u) => { const page = Number(u.searchParams.get("page") ?? "1"); return json({ total_count: 150, check_runs: page === 1 ? many(100, 1) : many(50, 101) }); });
    expect((await readWithFreshBucket(who, target)).state).toBe("passing");
    calls.length = 0;
    on(RUNS, (_h, u) => { const page = Number(u.searchParams.get("page") ?? "1"); return json({ total_count: 450, check_runs: many(100, page * 1000) }); });
    const cut = await readWithFreshBucket(who, target); expect(cut.state).toBe("pending");
    expect(calls.filter((c) => c.url.includes("/check-runs?"))).toHaveLength(3); // the first page and two more, no further
  });
  test("a combined status that failed makes the whole failing even when the listed statuses all passed (Gitea and GitHub)", async () => {
    const g = connect("gitea"); on(PR, () => json(pr()));
    on(STATUS, () => json({ state: "failure", total_count: 40, statuses: [{ context: "a", status: "success", target_url: "" }] }));
    expect((await readWithFreshBucket(g.who, g.target)).state).toBe("failing");
    const h = connect(); githubHost({ runs: [run()], status: { state: "error", total_count: 120, statuses: [{ context: "a", state: "success" }] } });
    expect((await readWithFreshBucket(h.who, h.target)).state).toBe("failing");
  });
  test("a renamed repository (301), a missing pull request and a bad target stop with gone; no connection and no admission stop with auth", async () => {
    const { who, target } = connect(); on(PR, () => new Response(null, { status: 301, headers: { location: "https://api.github.com/repositories/9/pulls/7" } }));
    const moved = await readWithFreshBucket(who, target); expect(moved.stop).toBe("gone"); expect(moved.message).toBeTruthy(); expect(calls).toHaveLength(1);
    expect((await readWithFreshBucket(who, { ...target, headSha: "zz" })).stop).toBe("gone");
    expect((await readWithFreshBucket(owner(), target)).stop).toBe("auth");
  });
  test("a body is read with a cap: a declared size over the cap and an endless stream both end without buffering it", async () => {
    const { who, target } = connect();
    on(PR, () => new Response("{}", { status: 200, headers: { "content-length": "9000000" } }));
    const declared = await readWithFreshBucket(who, target); expect(declared.state).toBe("unknown"); expect(declared.message).toBeTruthy();
    // The stream is finite on purpose: a reader that ignores the cap fails the assertion instead of eating memory.
    let pulls = 0; const chunk = new Uint8Array(64 * 1024).fill(32);
    on(PR, () => new Response(new ReadableStream({ pull(c) { pulls++; if (pulls > 150) c.close(); else c.enqueue(chunk); } }), { status: 200 }));
    const endless = await readWithFreshBucket(who, target); expect(endless.state).toBe("unknown"); expect(pulls).toBeLessThan(100);
  });
  test("pacing holds across reads: two reads with no reset spend six tokens", async () => {
    const { who, target, conn } = connect(); githubHost({ runs: [run()] });
    await realRead(who, target); await realRead(who, target);
    let left = 0; while (consumeGitHostBucket(conn.id, "api.github.com")) left++;
    expect(left).toBe(GIT_HOST_BUCKET.capacity - 6);
  });
});
