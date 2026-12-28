// CODE-PR-05: Fix it and Not now through the HTTP routes. Only a person's own request starts the fix turn (`confirm: true`), once; a child, a teen (grant or not), another adult and an
// admin are refused, and an unknown session and another person's session get the same body.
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
import { listCodingMessages } from "@/lib/codingTranscript";
import { turnFinished } from "@/lib/codingTurns";
import { createGrant } from "@/lib/grants";
import { invalidatePass } from "@/lib/filter/passCache";
import { __resetChecksWatchForTests, noteBranchPushed, runChecksWatch } from "@/lib/codingChecksWatch";
import type { PersonRow } from "@/types";
import { TestClient } from "./client";
import { input, settled, startRig } from "./codingRig";

const TOKEN = ["gho", "RUNTIMEBUILTFAKETOKEN123456"].join("_");
const SHA = "0123456789abcdef0123456789abcdef01234567";
const publicDns = async () => ({ address: "203.0.113.7", family: 4 });
const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });
let forbid = false;
const fakeFetch = (async (url: URL | string) => {
  if (forbid) return new Response(JSON.stringify({ message: "Resource not accessible by personal access token" }), { status: 403 });
  const p = new URL(String(url)); const path = p.pathname + p.search;
  if (/\/pulls\/7$/.test(path)) return json({ state: "open", merged: false, head: { sha: SHA } });
  if (/\/check-runs\?/.test(path)) return json({ total_count: 1, check_runs: [{ id: 3, name: "tests", status: "completed", conclusion: "failure", html_url: "https://github.com/willow/app/runs/3", output: { title: "3 tests failed", summary: "s", annotations_count: 0 } }] });
  if (/\/status/.test(path)) return json({ state: "pending", total_count: 0, statuses: [] });
  return new Response("{}", { status: 404 });
}) as unknown as typeof fetch;

let rig: ReturnType<typeof startRig>;
beforeEach(() => { forbid = false; rig = startRig(); __resetChecksWatchForTests(); __resetRateLimiterForTests(); __setChecksDepsForTests({ fetch: fakeFetch, dnsLookup: publicDns }); });
afterEach(() => { rig.restore(); __setChecksDepsForTests(null); __resetChecksWatchForTests(); });

function signed(role: string, name = "Willow") {
  const now = new Date().toISOString(), id = newPersonId();
  db.insert(people).values({ id, displayName: name, nickname: null, bio: null, accent: null, role: role as PersonRow["role"], birthdate: null, avatarSeed: id, source: "local", localOnly: false, createdAt: now, updatedAt: now, hlc: `${Date.now()}:0:t` } as never).run();
  const token = `test-${id}`;
  db.insert(sessions).values({ id: `sess-${id}`, personId: id, tokenHash: createHash("sha256").update(token).digest("hex"), createdAt: now, expiresAt: new Date(Date.now() + 3_600_000).toISOString() }).run();
  const client = new TestClient(); client.setCookieForTests(token);
  return { client, person: db.select().from(people).where(eq(people.id, id)).get()! as PersonRow };
}
/** An adult with a session whose pull request has a failed check waiting. */
async function failed() {
  const me = signed("owner");
  const conn = storeConnection(me.person.id, "github", "github.com", { account: "willow", expiresAt: null }, TOKEN, "test");
  const session = createCodingSession(me.person, input());
  upsertPullRequest(me.person, { sessionId: session.id, connectionId: conn.id, hostKind: "github", number: 7, url: "https://github.com/willow/app/pull/7", draft: false });
  const t = Date.now(); noteBranchPushed(me.person, { sessionId: session.id }, t); await runChecksWatch(t + 31_000);
  return { ...me, session };
}
const recheck = (id: string) => `/api/code/sessions/${id}/checks/recheck`;
const fix = (id: string) => `/api/code/sessions/${id}/checks/fix`; const dismiss = (id: string) => `/api/code/sessions/${id}/checks/dismiss`;

describe("Fix it and Not now through the routes", () => {
  test("the owner's confirmed tap starts one fix turn with the failing check and its link; a second tap does not start another", async () => {
    const { client, person, session } = await failed();
    expect((await client.post(fix(session.id), {})).status).toBe(400); // no confirm: nothing starts
    expect((await client.post(fix(session.id), { confirm: false })).status).toBe(400);
    expect(listCodingMessages(person.id, session.id).some((m) => m.role === "user")).toBe(false);
    const first = await client.post(fix(session.id), { confirm: true }); expect(first.status).toBe(200);
    const sent = (await first.json()) as { turn_id: string }; expect(sent.turn_id).toBeTruthy();
    const second = await client.post(fix(session.id), { confirm: true }); expect(second.status).not.toBe(200);
    const users = listCodingMessages(person.id, session.id).filter((m) => m.role === "user"); expect(users).toHaveLength(1);
    const text = (users[0]!.parts[0] as { text: string }).text; expect(text).toContain("tests"); expect(text).toContain("https://github.com/willow/app/runs/3");
    await settled(); rig.agent.finishAll(); await turnFinished(sent.turn_id);
  });
  test("Not now clears the waiting state through the route", async () => {
    const { client, person, session } = await failed();
    expect((await client.post(dismiss(session.id), {})).status).toBe(200);
    expect((await client.post(fix(session.id), { confirm: true })).status).not.toBe(200);
    expect(listCodingMessages(person.id, session.id).some((m) => m.role === "user")).toBe(false);
  });
  test("a child, a teen (with or without a grant), another adult and an admin are refused; unknown and foreign ids get the same body", async () => {
    const { session, person } = await failed();
    const admin = signed("owner", "Boss"); const teen = signed("teen"); const child = signed("child"); const adult = signed("adult");
    expect(createGrant({ id: admin.person.id, role: "owner" }, { person: teen.person.id, action: "use:code", effect: "allow" }).ok).toBe(true); invalidatePass(teen.person.id);
    for (const who of [child, teen]) { expect((await who.client.post(fix(session.id), { confirm: true })).status).toBe(403); expect((await who.client.post(dismiss(session.id), {})).status).toBe(403); expect((await who.client.post(recheck(session.id), {})).status).toBe(403); }
    expect((await adult.client.post(recheck(session.id), {})).status).toBe(404); expect((await admin.client.post(recheck(session.id), {})).status).toBe(404);
    const unknown = await adult.client.post(fix("csess-abcdef0001"), { confirm: true }); const foreign = await adult.client.post(fix(session.id), { confirm: true });
    expect(foreign.status).toBe(404); expect(unknown.status).toBe(404); expect(await foreign.text()).toBe(await unknown.text());
    const asAdmin = await admin.client.post(fix(session.id), { confirm: true }); expect(asAdmin.status).toBe(404);
    expect((await admin.client.post(dismiss(session.id), {})).status).toBe(404);
    expect((await new TestClient().post(fix(session.id), { confirm: true })).status).toBe(401);
    expect(listCodingMessages(person.id, session.id).some((m) => m.role === "user")).toBe(false);
  });
  test("Check again resumes watching after a scope stop once the token works, and is paced by the shared bucket", async () => {
    const me = signed("owner");
    const conn = storeConnection(me.person.id, "github", "github.com", { account: "willow", expiresAt: null }, TOKEN, "test");
    const session = createCodingSession(me.person, input());
    upsertPullRequest(me.person, { sessionId: session.id, connectionId: conn.id, hostKind: "github", number: 7, url: "https://github.com/willow/app/pull/7", draft: false });
    const t = Date.now(); noteBranchPushed(me.person, { sessionId: session.id }, t); forbid = true; await runChecksWatch(t + 31_000);
    forbid = false; await runChecksWatch(t + 3_600_000); expect(listCodingMessages(me.person.id, session.id).flatMap((m) => m.parts).filter((p) => p.type === "checks" && p.state === "failing")).toHaveLength(0); // still stopped
    __resetRateLimiterForTests();
    expect((await me.client.post(recheck(session.id), {})).status).toBe(200);
    await runChecksWatch(Date.now() + 2000);
    expect(listCodingMessages(me.person.id, session.id).flatMap((m) => m.parts).filter((p) => p.type === "checks" && p.state === "failing")).toHaveLength(1);
    const statuses: number[] = []; for (let i = 0; i < 15; i++) statuses.push((await me.client.post(recheck(session.id), {})).status);
    expect(statuses).toContain(409); // the bucket runs dry
  });
});
