// CODE-PR-07 (docs/design/code-pr-ci-loop-2026-12-25.md 3.5): "Fix failing checks by itself", through the real routes, the real DB and a fake git host. Off by default; only the owning
// adult's confirmed tap turns it on; a failure starts the same fix turn Fix it starts; 3 attempts per pull request, one at a time; it never writes to the host. Fake clock, no sleeping.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { codingPullRequests, people, sessions } from "@/db/schema";
import { newPersonId } from "@/lib/id";
import { storeConnection } from "@/lib/gitConnections";
import { __resetRateLimiterForTests } from "@/lib/rateLimiter";
import { __setChecksDepsForTests } from "@/lib/codingChecks";
import { createCodingSession, listCodingSessions } from "@/lib/codingSessions";
import { getPullRequest, upsertPullRequest } from "@/lib/codingPullRequestStore";
import { listCodingMessages, type CodingPart } from "@/lib/codingTranscript";
import { isSessionTainted } from "@/lib/codingBridge";
import { createGrant } from "@/lib/grants";
import { invalidatePass } from "@/lib/filter/passCache";
import { setHouseholdSettingValue } from "@/lib/settings";
import { maybeAutoFix } from "@/lib/codingChecksAutoFix";
import { __resetChecksWatchForTests, fixFailedChecks, noteBranchPushed, runChecksWatch } from "@/lib/codingChecksWatch";
import type { PersonRow } from "@/types";
import { TestClient } from "./client";
import { input, settled, startRig } from "./codingRig";

const TOKEN = ["gho", "RUNTIMEBUILTFAKETOKEN123456"].join("_");
const sha = (n: number) => String(n).padStart(40, "a");
const publicDns = async () => ({ address: "203.0.113.7", family: 4 });
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
let head = sha(1); let forbid = false;
const hostCalls: { method: string; url: string }[] = [];
const fakeFetch = (async (url: URL | string, init?: RequestInit) => {
  hostCalls.push({ method: String(init?.method ?? "GET").toUpperCase(), url: String(url) });
  if (forbid) return json({ message: "Resource not accessible by personal access token" }, 403);
  const p = new URL(String(url)); const path = p.pathname + p.search;
  if (/\/pulls\/7$/.test(path)) return json({ state: "open", merged: false, head: { sha: head } });
  if (/\/check-runs\?/.test(path)) return json({ total_count: 1, check_runs: [{ id: 3, name: "tests", status: "completed", conclusion: "failure", html_url: "https://github.com/willow/app/runs/3", output: { title: "3 tests failed", summary: "expect(1) was 2", annotations_count: 0 } }] });
  if (/\/status/.test(path)) return json({ state: "pending", total_count: 0, statuses: [] });
  return new Response("{}", { status: 404 });
}) as unknown as typeof fetch;

let rig: ReturnType<typeof startRig>;
beforeEach(() => { head = sha(1); forbid = false; hostCalls.length = 0; rig = startRig(); __resetChecksWatchForTests(); __resetRateLimiterForTests(); __setChecksDepsForTests({ fetch: fakeFetch, dnsLookup: publicDns }); });
afterEach(() => { rig.restore(); __setChecksDepsForTests(null); __resetChecksWatchForTests(); });

function signed(role: string, name = "Willow") {
  const now = new Date().toISOString(), id = newPersonId();
  db.insert(people).values({ id, displayName: name, nickname: null, bio: null, accent: null, role: role as PersonRow["role"], birthdate: null, avatarSeed: id, source: "local", localOnly: false, createdAt: now, updatedAt: now, hlc: `${Date.now()}:0:t` } as never).run();
  const token = `test-${id}`;
  db.insert(sessions).values({ id: `sess-${id}`, personId: id, tokenHash: createHash("sha256").update(token).digest("hex"), createdAt: now, expiresAt: new Date(Date.now() + 3_600_000).toISOString() }).run();
  const client = new TestClient(); client.setCookieForTests(token);
  return { client, person: db.select().from(people).where(eq(people.id, id)).get()! as PersonRow };
}
const auto = (id: string) => `/api/code/sessions/${id}/checks/auto-fix`;
const T0 = Date.parse("2026-12-26T10:00:00Z");
let clock = T0;
/** An adult owner with a session and its open pull request; nothing has failed yet. */
function setup() {
  clock = T0;
  const me = signed("owner");
  const conn = storeConnection(me.person.id, "github", "github.com", { account: "willow", expiresAt: null }, TOKEN, "test");
  const session = createCodingSession(me.person, input());
  const row = upsertPullRequest(me.person, { sessionId: session.id, connectionId: conn.id, hostKind: "github", number: 7, url: "https://github.com/willow/app/pull/7", draft: false });
  return { ...me, session, row };
}
/** The person pushed head `n`; the watch reads once, 31 seconds later, on a fake clock. */
async function pushed(who: PersonRow, sessionId: string, n: number) {
  head = sha(n); clock += 3_600_000; noteBranchPushed(who, { sessionId }, clock); __resetRateLimiterForTests(); await runChecksWatch(clock + 31_000); clock += 31_000;
}
type ChecksPart = Extract<CodingPart, { type: "checks" }>;
const checksParts = (who: { id: string }, sid: string): ChecksPart[] => listCodingMessages(who.id, sid).flatMap((m) => m.parts).filter((p): p is ChecksPart => p.type === "checks");
const users = (who: { id: string }, sid: string) => listCodingMessages(who.id, sid).filter((m) => m.role === "user");
const stateOf = (who: PersonRow, sid: string) => listCodingSessions(who).find((s) => s.id === sid)!.state;
const lines = (who: { id: string }, sid: string) => checksParts(who, sid).filter((p) => p.word === "Fix by itself is off");
/** Lets the running fix turn end, then waits until the session is idle again. */
async function finishTurn(who: PersonRow, sid: string) { for (let i = 0; i < 20 && stateOf(who, sid) === "working"; i++) { await settled(); rig.agent.finishAll(); await settled(); } }

describe("Fix by itself: off by default, and only the owner's own tap turns it on", () => {
  test("off by default: a failure raises the card and starts nothing", async () => {
    const { client, person, session, row } = setup();
    expect(await (await client.get(auto(session.id))).json()).toEqual({ enabled: false });
    await pushed(person, session.id, 1);
    expect(checksParts(person, session.id).filter((p) => p.status === "waiting")).toHaveLength(1);
    expect(users(person, session.id)).toHaveLength(0); expect(getPullRequest(person, row.id)!.fixAttempts).toBe(0);
  });
  test("a child, a teen (with a grant), another adult and an admin are refused; unknown and foreign ids read the same; nothing turns on", async () => {
    const { session, person, client } = setup();
    const admin = signed("owner", "Boss"); const teen = signed("teen"); const child = signed("child"); const adult = signed("adult");
    expect(createGrant({ id: admin.person.id, role: "owner" }, { person: teen.person.id, action: "use:code", effect: "allow" }).ok).toBe(true); invalidatePass(teen.person.id);
    expect((await client.post(auto(session.id), {})).status).toBe(400); expect((await client.post(auto(session.id), { confirm: false })).status).toBe(400); expect((await client.post(auto(session.id), { confirm: "yes" })).status).toBe(400);
    for (const who of [child, teen]) expect((await who.client.post(auto(session.id), { confirm: true })).status).toBe(403);
    expect((await adult.client.post(auto(session.id), { confirm: true })).status).toBe(404); expect((await admin.client.post(auto(session.id), { confirm: true })).status).toBe(404);
    const unknown = await adult.client.post(auto("csess-abcdef0001"), { confirm: true }); const foreign = await adult.client.post(auto(session.id), { confirm: true });
    expect(await foreign.text()).toBe(await unknown.text()); expect(foreign.status).toBe(404);
    expect((await new TestClient().post(auto(session.id), { confirm: true })).status).toBe(401);
    expect(await (await client.get(auto(session.id))).json()).toEqual({ enabled: false });
    await pushed(person, session.id, 1); expect(users(person, session.id)).toHaveLength(0);
  });
  test("the owner's confirmed tap turns it on, and the owner can turn it off", async () => {
    const { client, session } = setup();
    expect(await (await client.post(auto(session.id), { confirm: true })).json()).toEqual({ enabled: true });
    expect(await (await client.get(auto(session.id))).json()).toEqual({ enabled: true });
    expect(await (await client.delete(auto(session.id))).json()).toEqual({ enabled: false });
  });
});

describe("what it does when on", () => {
  test("a failure starts one fix turn: the Fix it message, tainted, the card spent, one attempt counted, and the host saw reads only", async () => {
    const { client, person, session, row } = setup();
    await client.post(auto(session.id), { confirm: true });
    await pushed(person, session.id, 1);
    const sent = users(person, session.id); expect(sent).toHaveLength(1);
    const text = (sent[0]!.parts[0] as { text: string }).text;
    expect(text).toContain("3 tests failed"); expect(text).toContain("<untrusted_data>"); expect(text).toContain("Do not push"); expect(text).not.toContain(TOKEN);
    expect(isSessionTainted(session.id)).toBe(true);
    expect(checksParts(person, session.id).find((p) => p.status === "fixing" || p.status === "waiting")!.status).toBe("fixing");
    expect(getPullRequest(person, row.id)!.fixAttempts).toBe(1);
    expect(hostCalls.length).toBeGreaterThan(0); expect(hostCalls.every((c) => c.method === "GET")).toBe(true); // zero write calls
    await finishTurn(person, session.id);
  });
  test("a second failure while the fix turn runs starts none; when it ends the next one is the second attempt, never two at once", async () => {
    const { client, person, session, row } = setup();
    await client.post(auto(session.id), { confirm: true });
    await pushed(person, session.id, 1); expect(stateOf(person, session.id)).toBe("working");
    await pushed(person, session.id, 2); expect(users(person, session.id)).toHaveLength(1); expect(getPullRequest(person, row.id)!.fixAttempts).toBe(1);
    await settled(); expect(rig.agent.running).toBeLessThanOrEqual(1);
    await finishTurn(person, session.id);
    __resetRateLimiterForTests(); await runChecksWatch(clock + 5_000);
    expect(users(person, session.id)).toHaveLength(2); expect(getPullRequest(person, row.id)!.fixAttempts).toBe(2);
    await finishTurn(person, session.id);
  });
  test("the 4th failure is refused: the switch turns itself off with a plain line, the card waits for the person, and a 5th starts nothing", async () => {
    const { client, person, session, row } = setup();
    await client.post(auto(session.id), { confirm: true });
    for (let n = 1; n <= 3; n++) { await pushed(person, session.id, n); expect(users(person, session.id)).toHaveLength(n); await finishTurn(person, session.id); }
    expect(getPullRequest(person, row.id)!.fixAttempts).toBe(3);
    await pushed(person, session.id, 4);
    expect(users(person, session.id)).toHaveLength(3); expect(getPullRequest(person, row.id)!.fixAttempts).toBe(3);
    const off = lines(person, session.id); expect(off).toHaveLength(1); expect(off[0]!.message).toContain("3 times"); expect(off[0]!.message).not.toMatch(/willow|app|tests|pull\/7|runs\//i);
    expect(await (await client.get(auto(session.id))).json()).toEqual({ enabled: false });
    expect(checksParts(person, session.id).filter((p) => p.status === "waiting")).toHaveLength(1); expect(stateOf(person, session.id)).toBe("needs_you");
    await pushed(person, session.id, 5); expect(users(person, session.id)).toHaveLength(3);
    expect(hostCalls.every((c) => c.method === "GET")).toBe(true);
  });
  test("the person's own message turns it off, with a line, and the next failure starts nothing", async () => {
    const { client, person, session } = setup();
    await client.post(auto(session.id), { confirm: true });
    expect((await client.post(`/api/code/sessions/${session.id}/messages`, { text: "wait, let me look first" })).status).toBe(202);
    await settled(); rig.agent.finishAll(); await settled();
    expect(await (await client.get(auto(session.id))).json()).toEqual({ enabled: false });
    expect(lines(person, session.id)).toHaveLength(1); expect(lines(person, session.id)[0]!.message).toContain("you sent a message");
    const before = users(person, session.id).length; await pushed(person, session.id, 1); expect(users(person, session.id)).toHaveLength(before);
  });
  test("Coding off turns it off with a line and a later failure starts nothing", async () => {
    const { client, person, session } = setup();
    await client.post(auto(session.id), { confirm: true });
    setHouseholdSettingValue("coding.enabled", false); __resetRateLimiterForTests(); await runChecksWatch(clock + 1000);
    setHouseholdSettingValue("coding.enabled", true);
    expect(lines(person, session.id)).toHaveLength(1); expect(lines(person, session.id)[0]!.message).toContain("Coding");
    expect(await (await client.get(auto(session.id))).json()).toEqual({ enabled: false });
    await pushed(person, session.id, 1); expect(users(person, session.id)).toHaveLength(0);
  });
  test("a person who is no longer an adult turns it off at the next tick", async () => {
    const { client, person, session } = setup();
    await client.post(auto(session.id), { confirm: true });
    db.update(people).set({ role: "child" }).where(eq(people.id, person.id)).run();
    __resetRateLimiterForTests(); await runChecksWatch(clock + 1000);
    expect(lines(person, session.id)).toHaveLength(1);
    db.update(people).set({ role: "owner" }).where(eq(people.id, person.id)).run();
    await pushed(person, session.id, 1); expect(users(person, session.id)).toHaveLength(0);
  });
  test("a scope stop ends the watch and the switch, the stop stays the newest part, and the watcher is fine", async () => {
    const { client, person, session } = setup();
    await client.post(auto(session.id), { confirm: true });
    forbid = true; await pushed(person, session.id, 1);
    expect(lines(person, session.id)).toHaveLength(1); expect(lines(person, session.id)[0]!.message).toContain("stopped watching");
    expect(checksParts(person, session.id).at(-1)!.status).toBe("stopped");
    expect(await (await client.get(auto(session.id))).json()).toEqual({ enabled: false }); expect(users(person, session.id)).toHaveLength(0);
  });
  test("a session that is blocked or has a question open keeps the card for the person, and the watcher carries on", async () => {
    const { client, person, session } = setup();
    await client.post(auto(session.id), { confirm: true });
    const { updateSession } = await import("@/lib/codingSessions"); updateSession(session.id, { state: "blocked" });
    await pushed(person, session.id, 1);
    expect(users(person, session.id)).toHaveLength(0); expect(stateOf(person, session.id)).toBe("blocked");
  });
});

const onAt = (prId: string): number | null => db.select({ at: codingPullRequests.autoFixOnAt }).from(codingPullRequests).where(eq(codingPullRequests.id, prId)).get()!.at;

describe("the switch is stored on the pull request row", () => {
  test("turning it on stores it; after a restart it is still on and a failure starts one fix turn", async () => {
    const { client, person, session, row } = setup();
    expect(onAt(row.id)).toBeNull();
    await client.post(auto(session.id), { confirm: true }); expect(onAt(row.id)).not.toBeNull();
    __resetChecksWatchForTests(); __resetRateLimiterForTests(); // the restart: every in-memory table is gone
    expect(await (await client.get(auto(session.id))).json()).toEqual({ enabled: true });
    await pushed(person, session.id, 1);
    expect(users(person, session.id)).toHaveLength(1); expect(getPullRequest(person, row.id)!.fixAttempts).toBe(1);
    await finishTurn(person, session.id);
  });
  test("the attempt count survives a restart too: 3 then refused", async () => {
    const { client, person, session, row } = setup();
    await client.post(auto(session.id), { confirm: true });
    for (let n = 1; n <= 3; n++) { await pushed(person, session.id, n); await finishTurn(person, session.id); __resetChecksWatchForTests(); }
    await pushed(person, session.id, 4);
    expect(users(person, session.id)).toHaveLength(3); expect(onAt(row.id)).toBeNull(); expect(lines(person, session.id)).toHaveLength(1);
  });
  test("every way it ends clears the column: the owner's off tap, the person's message, Coding off, a merge, a scope stop", async () => {
    const off = async (how: (c: { client: TestClient; person: PersonRow; session: { id: string }; row: { id: string } }) => Promise<void>) => {
      const ctx = setup(); await ctx.client.post(auto(ctx.session.id), { confirm: true }); expect(onAt(ctx.row.id)).not.toBeNull();
      await how(ctx); expect(onAt(ctx.row.id)).toBeNull(); __resetChecksWatchForTests();
    };
    await off(async ({ client, session }) => { await client.delete(auto(session.id)); });
    await off(async ({ client, session }) => { await client.post(`/api/code/sessions/${session.id}/messages`, { text: "stop" }); await settled(); rig.agent.finishAll(); await settled(); });
    await off(async () => { setHouseholdSettingValue("coding.enabled", false); __resetRateLimiterForTests(); await runChecksWatch(clock + 1000); setHouseholdSettingValue("coding.enabled", true); });
    await off(async ({ row }) => { db.update(codingPullRequests).set({ state: "merged" }).where(eq(codingPullRequests.id, row.id)).run(); __resetRateLimiterForTests(); await runChecksWatch(clock + 1000); });
    await off(async ({ person, session }) => { forbid = true; await pushed(person, session.id, 1); });
  });
  test("a session with no open pull request cannot turn it on, and says what to do", async () => {
    const me = signed("owner"); const session = createCodingSession(me.person, input());
    const res = await me.client.post(auto(session.id), { confirm: true }); expect(res.status).toBe(404);
    expect(((await res.json()) as { error: string }).error).toMatch(/pull request/i);
  });
  test("a new pull request on the session starts off, even right after a restart", async () => {
    const { client, person, session, row } = setup();
    await client.post(auto(session.id), { confirm: true });
    db.update(codingPullRequests).set({ state: "closed" }).where(eq(codingPullRequests.id, row.id)).run();
    __resetChecksWatchForTests(); __resetRateLimiterForTests(); await runChecksWatch(clock + 1000); expect(onAt(row.id)).toBeNull();
    const next = upsertPullRequest(person, { sessionId: session.id, connectionId: row.connectionId, hostKind: "github", number: 7, url: "https://github.com/willow/app/pull/21", draft: false });
    expect(onAt(next.id)).toBeNull(); await pushed(person, session.id, 1); expect(users(person, session.id)).toHaveLength(0);
  });
});

describe("review fixes", () => {
  test("a pull request that ends elsewhere turns the switch off with a line; a later new pull request on the session never inherits it", async () => {
    const { client, person, session, row } = setup();
    await client.post(auto(session.id), { confirm: true });
    db.update(codingPullRequests).set({ state: "merged" }).where(eq(codingPullRequests.id, row.id)).run(); // merged on the host's own page
    __resetRateLimiterForTests(); await runChecksWatch(clock + 1000);
    expect(lines(person, session.id)).toHaveLength(1); expect(await (await client.get(auto(session.id))).json()).toEqual({ enabled: false });
    upsertPullRequest(person, { sessionId: session.id, connectionId: row.connectionId, hostKind: "github", number: 7, url: "https://github.com/willow/app/pull/17", draft: false });
    await pushed(person, session.id, 1);
    expect(checksParts(person, session.id).filter((p) => p.status === "waiting")).toHaveLength(1); expect(users(person, session.id)).toHaveLength(0);
  });
  test("a watch dropped silently (the entry is gone because the row is) also turns it off", async () => {
    const { client, person, session, row } = setup();
    await client.post(auto(session.id), { confirm: true });
    await pushed(person, session.id, 1); await finishTurn(person, session.id);
    db.update(codingPullRequests).set({ state: "closed" }).where(eq(codingPullRequests.id, row.id)).run();
    __resetRateLimiterForTests(); await runChecksWatch(clock + 1000);
    expect(lines(person, session.id)).toHaveLength(1);
  });
  test("a switch bound to one pull request does not start a fix for another", async () => {
    const { client, person, session, row } = setup();
    await pushed(person, session.id, 1); // card waits, switch off
    await client.post(auto(session.id), { confirm: true });
    const other = upsertPullRequest(person, { sessionId: session.id, connectionId: row.connectionId, hostKind: "github", number: 8, url: "https://github.com/willow/app/pull/8", draft: false });
    expect(maybeAutoFix(person, other, session.id, () => fixFailedChecks(person, session.id))).toBe(false);
    expect(users(person, session.id)).toHaveLength(0); expect(onAt(row.id)).not.toBeNull(); expect(onAt(other.id)).toBeNull();
  });
  test("a turn that was submitted is counted even when start throws afterwards; a start that submits nothing is not counted", async () => {
    const { client, person, session, row } = setup();
    await pushed(person, session.id, 1); // card waits, switch off
    await client.post(auto(session.id), { confirm: true });
    expect(maybeAutoFix(person, row, session.id, () => { throw new Error("refused before sending"); })).toBe(false);
    expect(getPullRequest(person, row.id)!.fixAttempts).toBe(0);
    expect(maybeAutoFix(person, row, session.id, () => { fixFailedChecks(person, session.id); throw new Error("failed after sending"); })).toBe(true);
    expect(users(person, session.id)).toHaveLength(1); expect(getPullRequest(person, row.id)!.fixAttempts).toBe(1);
    await finishTurn(person, session.id);
  });
});

describe("it cannot push or merge", () => {
  test("the module has no way to write to a git host (source check), and the host saw only reads in every flow above", () => {
    const src = readFileSync(new URL("../src/lib/codingChecksAutoFix.ts", import.meta.url), "utf8").split("\n").filter((l) => !l.trim().startsWith("//")).join("\n").replace(/\/\*\*[\s\S]*?\*\//g, "").replace(/\s\/\/ .*$/gm, "");
    expect(src).not.toMatch(/\b(push|merge|force|fetch|guardedFetch|guardedGet|runGit|spawn|exec|readChecks|gitCredentialFor|decryptSecret|token)\w*/i);
    expect([...src.matchAll(/^import .* from "([^"]+)"/gm)].map((m) => m[1]).sort()).toEqual(["@/db", "@/db/schema", "@/lib/codingBridge", "@/lib/codingPullRequestStore", "@/lib/codingSessions", "@/lib/codingTranscript", "@/lib/hlc", "@/lib/id", "@/types", "drizzle-orm"].sort());
  });
});

// CODE-REWIND readers: turns a rewind hides are not live. Their open question and their failure card must not block or suppress anything; Undo makes them live again.
describe("rewound turns are not live (checks readers)", () => {
  const { appendCodingMessage } = require("@/lib/codingTranscript") as typeof import("@/lib/codingTranscript");
  const rewind = (who: { id: string }, sid: string, from: number, undoOf?: string) =>
    appendCodingMessage({ sessionId: sid, personId: who.id, role: "system", parts: [{ type: "rewind", from_seq: from, to_seq: from, checkpoint_id: null, safety_checkpoint_id: null, ...(undoOf ? { undo_of: undoOf } : {}) }] });
  const lastSeq = (who: { id: string }, sid: string) => listCodingMessages(who.id, sid).at(-1)?.seq ?? 0;
  const askQuestion = (who: { id: string }, sid: string) => appendCodingMessage({ sessionId: sid, personId: who.id, role: "agent", parts: [{ type: "question", request_id: "q-rw-1", question: "Which room?", options: ["Kitchen", "Den"] }] });
  test("a rewound turn that ended on an unanswered question does not block Fix by itself; after Undo it does", async () => {
    const { client, person, session } = setup();
    await client.post(auto(session.id), { confirm: true });
    const asked = askQuestion(person, session.id);
    const marker = rewind(person, session.id, asked.seq);
    await pushed(person, session.id, 1);
    expect(users(person, session.id)).toHaveLength(1); // the fix turn started: the question is rewound, so nothing is asking
    await finishTurn(person, session.id);
    rewind(person, session.id, asked.seq, marker.id); // Undo: the question is live again
    await pushed(person, session.id, 2);
    expect(users(person, session.id)).toHaveLength(1); // blocked again: no second fix turn
  });
  test("a failure card a rewind hides does not stop the same failure being reported again", async () => {
    const { person, session } = setup();
    await pushed(person, session.id, 1);
    const cards = () => checksParts(person, session.id).filter((p) => p.status === "waiting").length;
    expect(cards()).toBe(1);
    const card = listCodingMessages(person.id, session.id).find((m) => m.parts.some((p) => p.type === "checks"))!;
    rewind(person, session.id, card.seq);
    await pushed(person, session.id, 1);
    expect(cards()).toBe(2); // the hidden card still exists; a live one was written
    void lastSeq;
  });
});
