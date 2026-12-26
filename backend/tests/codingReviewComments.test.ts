// CODE-PR-08: the host's review comments for a session's stored pull request, read through the checks reader's guarded fetch, shared bucket and bounds. The comments are
// outside text: plain text only, bounded, never a link unless it is on the connection's own host. Adults who own the session only; a host not connected is never contacted.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { people, sessions } from "@/db/schema";
import { newPersonId } from "@/lib/id";
import { storeConnection } from "@/lib/gitConnections";
import { __resetRateLimiterForTests } from "@/lib/rateLimiter";
import { __setChecksDepsForTests } from "@/lib/codingChecks";
import { createCodingSession } from "@/lib/codingSessions";
import { upsertPullRequest } from "@/lib/codingPullRequestStore";
import { createGrant } from "@/lib/grants";
import { invalidatePass } from "@/lib/filter/passCache";
import type { PersonRow } from "@/types";
import { TestClient } from "./client";
import { input, startRig } from "./codingRig";

const TOKEN = ["gho", "RUNTIMEBUILTFAKETOKEN123456"].join("_");
const publicDns = async () => ({ address: "203.0.113.7", family: 4 });
const json = (body: unknown, init: ResponseInit = {}) => new Response(JSON.stringify(body), { status: 200, ...init });
const urls: string[] = []; const auths: Array<string | null> = [];
let routes: Array<[RegExp, () => Response]> = [];
let boom = false;
const fakeFetch = (async (url: URL | string, init?: RequestInit) => {
  urls.push(String(url)); auths.push(new Headers(init?.headers).get("authorization"));
  if (boom) throw new DOMException("The operation timed out.", "TimeoutError");
  const u = new URL(String(url)); const hit = routes.find(([re]) => re.test(u.pathname + u.search));
  return hit ? hit[1]() : new Response("{}", { status: 404 });
}) as unknown as typeof fetch;
const on = (re: RegExp, h: () => Response) => { routes.unshift([re, h]); };

let rig: ReturnType<typeof startRig>;
beforeEach(() => { rig = startRig(); urls.length = 0; auths.length = 0; routes = []; boom = false; __resetRateLimiterForTests(); __setChecksDepsForTests({ fetch: fakeFetch, dnsLookup: publicDns }); });
afterEach(() => { rig.restore(); __setChecksDepsForTests(null); });

function signed(role: string, name = "Willow") {
  const now = new Date().toISOString(), id = newPersonId();
  db.insert(people).values({ id, displayName: name, nickname: null, bio: null, accent: null, role: role as PersonRow["role"], birthdate: null, avatarSeed: id, source: "local", localOnly: false, createdAt: now, updatedAt: now, hlc: `${Date.now()}:0:t` } as never).run();
  const token = `test-${id}`;
  db.insert(sessions).values({ id: `sess-${id}`, personId: id, tokenHash: createHash("sha256").update(token).digest("hex"), createdAt: now, expiresAt: new Date(Date.now() + 3_600_000).toISOString() }).run();
  const client = new TestClient(); client.setCookieForTests(token);
  return { client, person: db.select().from(people).where(eq(people.id, id)).get()! as PersonRow };
}
function withPull(kind: "github" | "gitea" = "github", connect = true) {
  const me = signed("owner"); const host = kind === "github" ? "github.com" : "git.example.com";
  const conn = storeConnection(me.person.id, kind, host, { account: "willow", expiresAt: null }, TOKEN, "test");
  const session = createCodingSession(me.person, input());
  if (connect) upsertPullRequest(me.person, { sessionId: session.id, connectionId: conn.id, hostKind: kind, number: 7, url: `https://${host}/willow/app/pull/7`, draft: false });
  return { ...me, session };
}
const path = (id: string) => `/api/code/sessions/${id}/review-comments`;
type Wire = { partial?: boolean; comments: Array<{ path: string; line: number | null; side: string; author: string; body: string; created_at: string; resolved: boolean; outdated: boolean }>; message: string | null };

describe("review comments for a session's pull request", () => {
  test("GitHub: path, line, side, author, body, time and outdated; nothing else; no-store; only reads are sent", async () => {
    const me = withPull("github");
    on(/\/pulls\/7\/comments/, () => json([
      { id: 1, path: "src/a.ts", line: 12, side: "RIGHT", user: { login: "nova" }, body: "Rename this.", created_at: "2026-12-25T10:00:00Z", html_url: "https://evil.example.net/x", diff_hunk: "SECRET HUNK" },
      { id: 2, path: "src/b.ts", line: null, original_line: 4, side: "LEFT", user: { login: "marlow" }, body: "<img src=x onerror=alert(1)> [click](https://evil.example.net)", created_at: "2026-12-25T11:00:00Z" },
    ]));
    const res = await me.client.get(path(me.session.id)); expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toContain("no-store");
    const wire = (await res.json()) as Wire;
    expect(wire.comments).toHaveLength(2);
    expect(wire.comments[0]).toEqual({ path: "src/a.ts", line: 12, side: "right", author: "nova", body: "Rename this.", created_at: "2026-12-25T10:00:00.000Z", resolved: false, outdated: false });
    expect(wire.comments[1]!.outdated).toBe(true); expect(wire.comments[1]!.line).toBe(4); expect(wire.comments[1]!.side).toBe("left");
    expect(wire.comments[1]!.body).toContain("<img"); // kept as text; the screen never renders it as HTML
    expect(JSON.stringify(wire)).not.toContain("evil.example.net/x"); expect(JSON.stringify(wire)).not.toContain("SECRET HUNK");
    expect(urls.every((u) => u.startsWith("https://api.github.com/repos/willow/app/pulls/7/comments"))).toBe(true);
  });
  test("Gitea: reviews, then each review's comments; resolved and outdated come from the host", async () => {
    const me = withPull("gitea");
    on(/\/pulls\/7\/reviews(\?|$)/, () => json([{ id: 5 }, { id: 6 }]));
    on(/\/reviews\/5\/comments$/, () => json([{ id: 1, path: "src/a.ts", position: 9, original_position: 9, user: { full_name: "Nova Fox", login: "nova" }, body: "Looks off.", created_at: "2026-12-25T10:00:00Z", resolver: { login: "sage" } }]));
    on(/\/reviews\/6\/comments$/, () => json([{ id: 2, path: "src/c.ts", position: 0, original_position: 3, user: { login: "iris" }, body: "Old note.", created_at: "2026-12-25T12:00:00Z", resolver: null }]));
    const wire = (await (await me.client.get(path(me.session.id))).json()) as Wire;
    expect(wire.comments.map((c) => [c.path, c.line, c.author, c.resolved, c.outdated])).toEqual([["src/a.ts", 9, "Nova Fox", true, false], ["src/c.ts", 3, "iris", false, true]]);
    expect(urls.every((u) => u.startsWith("https://git.example.com/api/v1/repos/willow/app/pulls/7/"))).toBe(true);
    expect(auths.every((a) => a === `token ${TOKEN}`)).toBe(true);
  });
  test("a body is cut to a bound, a credential in it is removed, and the count is bounded", async () => {
    const me = withPull("github");
    const many = Array.from({ length: 150 }, (_, i) => ({ id: i, path: "a.ts", line: i + 1, side: "RIGHT", user: { login: "nova" }, body: i === 0 ? "x".repeat(5000) : i === 1 ? `my token ${TOKEN}` : "ok", created_at: "2026-12-25T10:00:00Z" }));
    on(/\/pulls\/7\/comments/, () => json(many));
    const wire = (await (await me.client.get(path(me.session.id))).json()) as Wire;
    expect(wire.comments.length).toBeLessThanOrEqual(100);
    expect(wire.comments[0]!.body.length).toBeLessThanOrEqual(1000);
    expect(JSON.stringify(wire)).not.toContain(TOKEN);
  });
  test("Gitea with more than five reviews shows the newest ones; a later failed call returns what was read with partial", async () => {
    const me = withPull("gitea");
    const all = Array.from({ length: 8 }, (_, i) => ({ id: i + 1 }));
    on(/\/pulls\/7\/reviews(\?|$)/, () => json(all, { headers: { "x-total-count": "8" } }));
    for (let i = 1; i <= 8; i++) on(new RegExp(`/reviews/${i}/comments$`), () => i === 7 ? new Response("{}", { status: 500 }) : json([{ id: i, path: "a.ts", position: i, user: { login: "nova" }, body: `c${i}`, created_at: `2026-12-25T1${i}:00:00Z` }]));
    const wire = (await (await me.client.get(path(me.session.id))).json()) as Wire;
    expect(wire.comments.map((c) => c.body)).toEqual(["c4", "c5", "c6"]); // newest five are 4..8, read in order; 7 failed, so the read stops there
    expect(wire.partial).toBe(true);
    expect(urls.some((u) => /reviews\/1\/comments/.test(u))).toBe(false);
  });
  test("a refusal answer is no-store too", async () => {
    const me = withPull("github"); const child = signed("child");
    expect((await child.client.get(path(me.session.id))).headers.get("cache-control")).toContain("no-store");
    expect((await signed("adult").client.get(path(me.session.id))).headers.get("cache-control")).toContain("no-store");
  });
  test("no stored pull request: empty list and no call to any host", async () => {
    const me = withPull("github", false);
    const wire = (await (await me.client.get(path(me.session.id))).json()) as Wire;
    expect(wire.comments).toEqual([]); expect(urls).toHaveLength(0);
  });
  test("a connection that is gone is never contacted", async () => {
    const me = withPull("github");
    // a pull request that names a connection this person does not hold
    upsertPullRequest(me.person, { sessionId: me.session.id, connectionId: "gconn-missing01", hostKind: "github", number: 8, url: "https://github.com/willow/app/pull/8", draft: false });
    const wire = (await (await me.client.get(path(me.session.id))).json()) as Wire;
    expect(wire.comments).toEqual([]); expect(wire.message).toBeTruthy(); expect(urls).toHaveLength(0);
  });
  test("an oversized answer and a host that times out end bounded with a sentence, never an error status", async () => {
    const me = withPull("github");
    on(/\/pulls\/7\/comments/, () => new Response("[]", { status: 200, headers: { "content-length": "9000000" } }));
    const big = await me.client.get(path(me.session.id)); expect(big.status).toBe(200);
    const bigWire = (await big.json()) as Wire; expect(bigWire.comments).toEqual([]); expect(bigWire.message).toBeTruthy();
    boom = true; __resetRateLimiterForTests();
    const slow = await me.client.get(path(me.session.id)); expect(slow.status).toBe(200);
    const slowWire = (await slow.json()) as Wire; expect(slowWire.comments).toEqual([]); expect(slowWire.message).toContain("git host");
  });
  test("a child, a teen (with or without a grant), another adult and an admin are refused; unknown and foreign ids get the same body", async () => {
    const me = withPull("github");
    on(/\/pulls\/7\/comments/, () => json([]));
    const admin = signed("owner", "Boss"); const teen = signed("teen"); const child = signed("child"); const adult = signed("adult");
    expect(createGrant({ id: admin.person.id, role: "owner" }, { person: teen.person.id, action: "use:code", effect: "allow" }).ok).toBe(true); invalidatePass(teen.person.id);
    for (const who of [child, teen]) expect((await who.client.get(path(me.session.id))).status).toBe(403);
    const foreign = await adult.client.get(path(me.session.id)); const unknown = await adult.client.get(path("csess-abcdef0001"));
    expect(foreign.status).toBe(404); expect(unknown.status).toBe(404); expect(await foreign.text()).toBe(await unknown.text());
    expect((await admin.client.get(path(me.session.id))).status).toBe(404);
    expect((await new TestClient().get(path(me.session.id))).status).toBe(401);
    expect(urls).toHaveLength(0);
  });
});
