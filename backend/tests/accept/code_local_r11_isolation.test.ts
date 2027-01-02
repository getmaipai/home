// R11: two people's local coding sessions (the Pi agent) never mix. Two adults each have Code on and a Pi session running at the same time, driven only
// through the HTTP routes; the sandbox exec is the one fake, so what the agent is started with can be read. It goes past tests/codingIsolation.test.ts
// (one person's busy session against an intruder) by running both people at once, reading what each agent run receives, reading every response body
// either person can fetch for a marker of the other's, answering across sessions, and surviving a restart.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { eq } from "drizzle-orm";
import { websocket } from "hono/bun";
import { app } from "@/app";
import { db } from "@/db";
import { apiKeys, codingSessions, people, sessions } from "@/db/schema";
import { hashApiKeySecret } from "@/lib/secret";
import { __resetBridgeForTests, listAllowances, pendingRequestsFor } from "@/lib/codingBridge";
import { createComputerCodingAgent } from "@/lib/codingComputerAgent";
import { __resetComputersForTests, computerById, createPairingCode, pairComputer } from "@/lib/codingComputers";
import { grantAccess } from "@/lib/computerAccess";
import { listCodingEvents } from "@/lib/codingEvents";
import { createPiAgent, PI_SESSION_DIR } from "@/lib/codingPi";
import { mintSessionKeyFor } from "@/lib/codingRuntime";
import { listCodingSessionsForAdmin, sessionTierForKey, settleSessionsAtStartup } from "@/lib/codingSessions";
import { listCodingMessages } from "@/lib/codingTranscript";
import { __resetCodingTurnsForTests, queuedMessages, setCodingRuntime } from "@/lib/codingTurns";
import { __resetRateLimiterForTests } from "@/lib/rateLimiter";
import type { ExecChunk, ExecInput, ExecSandbox } from "@/lib/codingSandbox";
import type { PersonRow } from "@/types";
import { input, person, settled, startRig, isVersionCheck, versionReply } from "../codingRig";
import { goalLabelsSettled } from "@/lib/codingGoal";

const SAGE = "sage-marker-4417";
const MARLOW = "marlow-marker-9052";
const GATEWAY = "http://192.0.2.1:3000/code/v1";

type Ids = { id: string; request: string; allowance: string; message: string };
type R = { method: string; suffix: string; body?: unknown; query?: string; item?: keyof Ids };
/** Every route that names a session. A new one fails the guard test until it is listed here with a body that reaches its owner check. */
const SESSION_ROUTES: R[] = [
  { method: "GET", suffix: "" }, { method: "DELETE", suffix: "" },
  { method: "GET", suffix: "/terminal" }, { method: "GET", suffix: "/conversation" },
  { method: "POST", suffix: "/compact" }, { method: "POST", suffix: "/next-suggestion" },
  { method: "GET", suffix: "/children" }, { method: "POST", suffix: "/children", body: { brief: "Look at this" } },
  { method: "GET", suffix: "/commands" }, { method: "GET", suffix: "/context-files" },
  { method: "POST", suffix: "/send-to-agent", body: { message_id: "m1" } }, { method: "POST", suffix: "/add-to-project", body: { message_id: "m1", part_index: 0 } },
  { method: "PUT", suffix: "/mode", body: { mode: "auto_edit" } }, { method: "PUT", suffix: "/tier", body: { tier: "standard" } },
  { method: "PUT", suffix: "/title", body: { title: "Taken over" } }, { method: "PUT", suffix: "/pin", body: { pinned: true } },
  { method: "PUT", suffix: "/archive", body: { archived: true } },
  { method: "POST", suffix: "/opened" }, { method: "POST", suffix: "/retry" }, { method: "POST", suffix: "/resume" },
  { method: "POST", suffix: "/messages", body: { text: "run this for me" } }, { method: "GET", suffix: "/messages" }, { method: "GET", suffix: "/messages/page" },
  { method: "GET", suffix: "/stream" }, { method: "POST", suffix: "/warm" }, { method: "GET", suffix: "/events" },
  { method: "GET", suffix: "/changes" }, { method: "GET", suffix: "/handoff" }, { method: "GET", suffix: "/files" },
  { method: "GET", suffix: "/file", query: "?path=notes.txt" }, { method: "GET", suffix: "/context" },
  { method: "GET", suffix: "/file/download", query: "?path=notes.txt" }, { method: "GET", suffix: "/file/preview", query: "?path=notes.txt" },
  { method: "GET", suffix: "/files/search", query: "?q=notes" }, { method: "GET", suffix: "/commits" }, { method: "GET", suffix: "/commits/:commit" },
  { method: "POST", suffix: "/upload", body: "form" }, { method: "POST", suffix: "/stop" },
  { method: "GET", suffix: "/allowances" }, { method: "DELETE", suffix: "/allowances/:allowance", item: "allowance" },
  { method: "POST", suffix: "/requests/:request", body: { answer: "allow", scope: "session" }, item: "request" },
  { method: "POST", suffix: "/questions/:request", body: { answer: "main" }, item: "request" },
  { method: "POST", suffix: "/reviews/:request", body: { reply: "looks fine" }, item: "request" },
  { method: "DELETE", suffix: "/queue/:message", item: "message" }, { method: "POST", suffix: "/queue/:message/now", item: "message" },
  { method: "POST", suffix: "/push", body: { confirm: true } }, { method: "POST", suffix: "/undo", body: { checkpoint_id: "ckpt-1" } },
  { method: "GET", suffix: "/undo/preview", query: "?checkpoint_id=ckpt-1" }, { method: "GET", suffix: "/spoken-line" },
  { method: "GET", suffix: "/background" }, { method: "POST", suffix: "/background/:task/stop" },
  { method: "GET", suffix: "/apply" }, { method: "POST", suffix: "/apply" }, { method: "POST", suffix: "/apply/undo" },
  { method: "GET", suffix: "/note" }, { method: "POST", suffix: "/note/undo" }, { method: "DELETE", suffix: "/note" },
  { method: "POST", suffix: "/pull-request", body: { confirm: true } },
  { method: "POST", suffix: "/rewind", body: { message_id: "m1", confirm: true } }, { method: "POST", suffix: "/rewind/preview", body: { message_id: "m1" } }, { method: "POST", suffix: "/rewind/undo", body: { marker_id: "m1", confirm: true } },
  { method: "POST", suffix: "/fork", body: { message_id: "m1", confirm: true } }, { method: "GET", suffix: "/export" }, { method: "GET", suffix: "/review-comments" },
  { method: "POST", suffix: "/checks/fix", body: { confirm: true } }, { method: "POST", suffix: "/checks/dismiss" }, { method: "POST", suffix: "/checks/recheck" },
  { method: "GET", suffix: "/checks/auto-fix" }, { method: "POST", suffix: "/checks/auto-fix", body: { confirm: true } }, { method: "DELETE", suffix: "/checks/auto-fix" },
];
const S = "/api/code/sessions/:id";

let rig: ReturnType<typeof startRig>;
let sage: PersonRow, marlow: PersonRow, adminPerson: PersonRow, ownerPerson: PersonRow;
let execs: ExecInput[]; let marks: Map<string, string>; let rounds: Map<string, number>; let quiet: boolean;
let home: ReturnType<typeof Bun.serve> | null = null; let sockets: WebSocket[] = [];

const named = (displayName: string, role: "owner" | "adult"): PersonRow => {
  const row = person(role);
  db.update(people).set({ displayName }).where(eq(people.id, row.id)).run();
  return { ...row, displayName };
};
const out = (v: unknown): ExecChunk => ({ stream: "stdout", text: JSON.stringify(v) + "\n" });
const blocked = (tool: "bash" | "write", detail: object): ExecChunk => out({ type: "tool_execution_end", toolCallId: "b1", toolName: tool, args: detail, isError: true, result: { content: [{ type: "text", text: `MAIPAI_NEEDS_APPROVAL ${JSON.stringify({ tool, ...detail })}` }] } });

/** The fake sandbox's exec: round 1 speaks, runs a command and asks to run `make deploy` (the same command for both people); round 2 asks to write a file named for its person. */
async function* play(i: ExecInput): AsyncGenerator<ExecChunk> {
  execs.push(i);
  const n = (rounds.get(i.sessionId) ?? 0) + 1; rounds.set(i.sessionId, n);
  const mark = marks.get(i.sessionId) ?? "unmarked";
  if (quiet) { yield out({ type: "message_update", assistantMessageEvent: { type: "text_delta", delta: `back at it ${mark}` } }); yield { exit: 0 }; return; }
  if (n === 1) {
    yield out({ type: "message_update", assistantMessageEvent: { type: "text_delta", delta: `reading ${mark}` } });
    yield out({ type: "tool_execution_start", toolCallId: "c1", toolName: "bash", args: { command: `echo ${mark}` } });
    yield out({ type: "tool_execution_end", toolCallId: "c1", toolName: "bash", args: { command: `echo ${mark}` }, result: { content: [{ type: "text", text: `output ${mark}` }], details: { exitCode: 0 } } });
    yield blocked("bash", { command: "make deploy" });
  } else if (n === 2) yield blocked("write", { path: `${mark}.txt` });
  else yield out({ type: "message_update", assistantMessageEvent: { type: "text_delta", delta: `finished ${mark}` } });
  yield { exit: 0 };
}
function piSandbox(): ExecSandbox {
  return { start: async () => undefined, stop: async () => undefined, destroy: async () => undefined, snapshot: async () => ({ id: "snap", files: 0 }), restoreCheckpoint: async () => undefined, exec: (i) => (isVersionCheck(i) ? versionReply() : play(i)) };
}
function usePi(): void {
  const sandbox = piSandbox();
  setCodingRuntime({ agent: createPiAgent({ sandbox, gatewayUrl: () => GATEWAY, canMintKeys: () => true, sessionKey: async (who) => mintSessionKeyFor(who) }), sandbox, computerAgent: createComputerCodingAgent(async (who) => mintSessionKeyFor(who)) });
}

beforeEach(() => {
  rig = startRig(); __resetComputersForTests(); __resetRateLimiterForTests();
  execs = []; marks = new Map(); rounds = new Map(); quiet = false;
  usePi();
  sage = named("Sage", "adult"); marlow = named("Marlow", "adult"); ownerPerson = named("Nova", "owner");
  adminPerson = named("Atlas", "adult"); db.update(people).set({ role: "admin" }).where(eq(people.id, adminPerson.id)).run(); adminPerson = { ...adminPerson, role: "admin" } as PersonRow;
});
afterEach(() => { for (const s of sockets.splice(0)) s.close(); home?.stop(true); home = null; __resetComputersForTests(); rig.restore(); });

function cookieFor(personId: string): string {
  const token = `t-${crypto.randomUUID()}`;
  db.insert(sessions).values({ id: token, personId, tokenHash: createHash("sha256").update(token).digest("hex"), createdAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 3_600_000).toISOString() }).run();
  return `session=${token}`;
}
const ip = { server: { requestIP: () => ({ address: "127.0.0.1", family: "IPv4", port: 1 }) } };
function request(who: PersonRow, method: string, path: string, body?: unknown): Promise<Response> {
  const headers: Record<string, string> = { host: "localhost", origin: "https://localhost", cookie: cookieFor(who.id) };
  let payload: string | FormData | undefined;
  if (body === "form") { const form = new FormData(); form.set("file", new File(["hello"], "hello.txt")); payload = form; }
  else if (body !== undefined) { headers["content-type"] = "application/json"; payload = JSON.stringify(body); }
  return Promise.resolve(app.request(`https://localhost${path}`, { method, headers, body: payload }, ip));
}
async function call(who: PersonRow, method: string, path: string, body?: unknown): Promise<{ status: number; text: string }> {
  const res = await request(who, method, path, body);
  return { status: res.status, text: await res.text() };
}
/** A GET that may never end (the event stream): whatever arrives in the first moments. */
async function peek(who: PersonRow, path: string): Promise<{ status: number; text: string }> {
  const res = await request(who, "GET", path);
  if (res.status !== 200 || !res.body) return { status: res.status, text: await res.text() };
  const reader = res.body.getReader(); let text = ""; const end = Date.now() + 250;
  while (Date.now() < end) {
    const next = await Promise.race([reader.read(), new Promise<null>((r) => setTimeout(() => r(null), 100))]);
    if (!next || next.done) break;
    text += new TextDecoder().decode(next.value);
  }
  reader.cancel().catch(() => undefined);
  return { status: 200, text };
}
async function until(check: () => unknown): Promise<void> {
  for (let i = 0; i < 600; i++) { if (check()) return; await new Promise((r) => setTimeout(r, 5)); }
  throw new Error("timed out");
}
const post = async (who: PersonRow, path: string, body?: unknown): Promise<any> => JSON.parse((await call(who, "POST", path, body)).text);

type Mine = { who: PersonRow; mark: string; id: string };
/** Both people create a session and send a prompt over HTTP; each Pi run starts and asks to run `make deploy`. */
async function bothRunning(): Promise<{ s: Mine; m: Mine }> {
  const make = async (who: PersonRow, mark: string): Promise<Mine> => {
    const res = await call(who, "POST", "/api/code/sessions", input({ title: `Fix ${mark}` }));
    expect(res.status, res.text).toBe(201);
    const id = (JSON.parse(res.text) as { id: string }).id;
    marks.set(id, mark);
    expect((await call(who, "POST", `/api/code/sessions/${id}/messages`, { text: `please look at ${mark}` })).status).toBe(202);
    return { who, mark, id };
  };
  const s = await make(sage, SAGE); const m = await make(marlow, MARLOW);
  await until(() => pendingRequestsFor(s.who.id, s.id).length && pendingRequestsFor(m.who.id, m.id).length);
  return { s, m };
}
/** The same, taken one step on: each person allowed `make deploy` for the session, so each now holds an allowance, a pending write request named for them, and a queued message. */
async function bothBusy(): Promise<{ s: Mine; m: Mine }> {
  const { s, m } = await bothRunning();
  for (const p of [s, m]) {
    const pending = pendingRequestsFor(p.who.id, p.id)[0]!;
    expect((await call(p.who, "POST", `/api/code/sessions/${p.id}/requests/${pending.request_id}`, { answer: "allow", scope: "session" })).status).toBe(200);
  }
  await until(() => pendingRequestsFor(s.who.id, s.id).length && pendingRequestsFor(m.who.id, m.id).length && listAllowances(s.id).length && listAllowances(m.id).length);
  for (const p of [s, m]) expect((await call(p.who, "POST", `/api/code/sessions/${p.id}/messages`, { text: `then ${p.mark} again` })).status).toBe(202);
  // The goal line is written by a model call after the message; wait for it so a later snapshot does not race it.
  await goalLabelsSettled();
  return { s, m };
}
const idsOf = (p: Mine): Ids => ({ id: p.id, request: pendingRequestsFor(p.who.id, p.id)[0]?.request_id ?? "creq-abcdef1234", allowance: listAllowances(p.id)[0]?.id ?? "callow-abcdef1234", message: queuedMessages(p.who, p.id)[0]?.id ?? "cqm-abcdef1234" });
const urlOf = (r: R, ids: Ids): string => `/api/code/sessions/${ids.id}${r.suffix.replace(/:(allowance|request|message)/, (_, k: keyof Ids) => ids[k]).replace(":commit", "0".repeat(40))}${r.query ?? ""}`;

/** Everything of one session that an intruder could change. */
const snapshot = (p: Mine): string => JSON.stringify({
  row: db.select().from(codingSessions).where(eq(codingSessions.id, p.id)).get(),
  messages: listCodingMessages(p.who.id, p.id), queued: queuedMessages(p.who, p.id), events: listCodingEvents(p.who.id, p.id),
  allowances: listAllowances(p.id), requests: pendingRequestsFor(p.who.id, p.id), execs: execs.filter((e) => e.sessionId === p.id).length,
});

/** `who` calls every session route against `target`'s session, and each answers exactly what a session that does not exist answers. */
async function sweep(who: PersonRow, target: Mine, ownItems: Mine | null = null): Promise<string[]> {
  const bad: string[] = []; const ids = idsOf(target);
  const missing: Ids = { id: "csess-zzzzzzzzzz", request: "creq-zzzzzzzzzz", allowance: "callow-zzzzzzzzzz", message: "cqm-zzzzzzzzzz" };
  for (const r of SESSION_ROUTES) {
    if (r.method === "GET" && r.suffix === "/stream") continue; // checked with peek below
    const got = await call(who, r.method, urlOf(r, ids), r.body);
    const none = await call(who, r.method, urlOf(r, missing), r.body);
    const strip = (t: string, id: string) => t.replaceAll(id, "ID");
    if (got.status !== 404 || got.text.includes(target.mark) || got.status !== none.status || strip(got.text, ids.id) !== strip(none.text, missing.id)) bad.push(`${r.method} ${r.suffix} -> ${got.status} ${got.text.slice(0, 120)} (missing id: ${none.status} ${none.text.slice(0, 80)})`);
    if (ownItems && r.item) { // the intruder's own session with the target's request, allowance or queued message
      const own = idsOf(ownItems); const mixed = await call(who, r.method, urlOf(r, { ...own, [r.item]: ids[r.item] }), r.body);
      if (mixed.status !== 404) bad.push(`${r.method} ${r.suffix} with own session and the other's ${r.item} -> ${mixed.status}`);
    }
  }
  const stream = await peek(who, `/api/code/sessions/${ids.id}/stream`);
  if (stream.status !== 404 || stream.text.includes(target.mark)) bad.push(`GET /stream -> ${stream.status}`);
  return bad;
}

describe("every session route is listed", () => {
  test("the router's session routes are exactly the ones swept here", () => {
    const registered = app.routes.filter((r) => r.path.startsWith(`${S}/`) || r.path === S).filter((r) => !(r.method === "ALL" && r.path.endsWith("*"))).map((r) => `${r.method} ${r.path}`);
    const listed = SESSION_ROUTES.map((r) => `${r.method} ${S}${r.suffix}`);
    expect([...new Set(registered)].sort()).toEqual(listed.sort());
  });
});

describe("1. each Pi run is started for one person and one session", () => {
  test("the env, folders and session key each exec receives name only that session", async () => {
    const { s, m } = await bothRunning();
    for (const p of [s, m]) {
      const other = p === s ? m : s;
      const mine = execs.filter((e) => e.sessionId === p.id);
      expect(mine.length).toBeGreaterThan(0);
      for (const e of mine) {
        const env = e.env ?? {};
        expect(e.cwd).toBe("/workspace"); // the folder is the session's own sandbox, chosen by sessionId
        expect(env.PI_CODING_AGENT_DIR).toBe(`${PI_SESSION_DIR}/${p.id}`);
        expect(env.PI_SESSION_DIR).toBe(`${PI_SESSION_DIR}/${p.id}/history`);
        const everything = JSON.stringify([e.argv, env]);
        expect(everything).not.toContain(other.id);
        expect(everything).not.toContain(other.mark);
        expect(everything).not.toContain(other.who.id);
        expect(e.argv.at(-1)).toContain(p.mark);
        // The key is this session's own, minted for this person.
        const row = db.select().from(apiKeys).where(eq(apiKeys.secretHash, hashApiKeySecret(env.MAIPAI_KEY!))).get()!;
        expect([row.personId, (row as { sessionId?: string }).sessionId, row.status]).toEqual([p.who.id, p.id, "active"]);
      }
    }
    const keyOf = (p: Mine) => execs.find((e) => e.sessionId === p.id)!.env!.MAIPAI_KEY;
    expect(keyOf(s)).not.toBe(keyOf(m));
    expect(execs.find((e) => e.sessionId === s.id)!.env!.PI_CODING_AGENT_DIR).not.toBe(execs.find((e) => e.sessionId === m.id)!.env!.PI_CODING_AGENT_DIR);
  });

  test("the coding gateway ties a key to one session and one person, so the other person's session is refused", async () => {
    const { s, m } = await bothRunning();
    // The gateway has no session id in a request: it reads the key's own (person, session) pair, then calls sessionTierForKey. Naming the other person's session fails.
    expect(sessionTierForKey(s.who.id, m.id, "standard")).toMatchObject({ ok: false, status: 401, code: "invalid_api_key" });
    expect(sessionTierForKey(m.who.id, s.id, "standard")).toMatchObject({ ok: false, status: 401, code: "invalid_api_key" });
    const own = sessionTierForKey(s.who.id, s.id, "standard");
    if (!own.ok) expect(own.status).not.toBe(401);
    // Minting a key for a session of another person's: the key table binds it to the person asked for, and a person cannot mint for a session they do not own through any route.
    const crossKey = mintSessionKeyFor({ personId: s.who.id, sessionId: m.id });
    if (crossKey) {
      const row = db.select().from(apiKeys).where(eq(apiKeys.secretHash, hashApiKeySecret(crossKey))).get()!;
      expect(row.personId).toBe(s.who.id);
      expect(sessionTierForKey(row.personId, (row as { sessionId?: string }).sessionId ?? "", "standard")).toMatchObject({ ok: false, status: 401 });
    }
  });
});

describe("2. nothing one person can fetch carries the other's words", () => {
  test("every response body Sage can read, and the reverse, is free of the other's markers", async () => {
    const { s, m } = await bothBusy();
    expect(JSON.stringify(listCodingMessages(m.who.id, m.id))).toContain(`output ${MARLOW}`); // the markers are real: tool output, text, a pending path, a prompt
    for (const [reader, own, other] of [[sage, s, m], [marlow, m, s]] as const) {
      const paths = [
        "/api/code/sessions", "/api/code/sessions/environments", "/api/code/sessions/tiers", "/api/code/projects", "/api/code/computers", "/api/code/computers/audit", "/api/trash",
        ...SESSION_ROUTES.filter((r) => r.method === "GET" && !["/stream", "/terminal"].includes(r.suffix)).map((r) => urlOf(r, idsOf(own))),
      ];
      let seen = "";
      for (const path of paths) { const res = await call(reader, "GET", path); seen += `\n${path} ${res.status} ${res.text}`; }
      seen += (await peek(reader, `/api/code/sessions/${own.id}/stream`)).text;
      expect(seen).toContain(own.mark);
      expect(seen).not.toContain(other.mark);
      expect(seen).not.toContain(other.id);
      expect(seen).not.toContain(other.who.id);
      expect(JSON.parse((await call(reader, "GET", "/api/code/sessions")).text).map((x: { id: string }) => x.id)).toEqual([own.id]);
      // Requests, allowances, queue and context, one by one, hold only this person's.
      expect(pendingRequestsFor(reader.id, own.id).length).toBe(1);
      expect(JSON.stringify(await call(reader, "GET", `/api/code/sessions/${own.id}/allowances`))).not.toContain(other.mark);
    }
  });
});

describe("3. a session id of the other person is a 404 on every route", () => {
  test("Sage against Marlow's and Marlow against Sage's, both running, gets the missing-id answer and changes nothing", async () => {
    const { s, m } = await bothBusy();
    const before = [snapshot(s), snapshot(m)];
    expect(await sweep(sage, m, s)).toEqual([]);
    expect(await sweep(marlow, s, m)).toEqual([]);
    expect([snapshot(s), snapshot(m)]).toEqual(before);
    // The ids were real: each owner can use them.
    const ids = idsOf(m);
    expect((await call(marlow, "DELETE", `/api/code/sessions/${m.id}/allowances/${ids.allowance}`)).status).toBe(200);
    expect((await call(marlow, "DELETE", `/api/code/sessions/${m.id}/queue/${ids.message}`)).status).toBe(200);
  });
});

describe("4. an approval and an allowance belong to one session", () => {
  test("Sage cannot answer Marlow's approval, and Sage's allowance for the same command does not reach Marlow's session", async () => {
    const { s, m } = await bothRunning();
    const mReq = pendingRequestsFor(m.who.id, m.id)[0]!.request_id; const sReq = pendingRequestsFor(s.who.id, s.id)[0]!.request_id;
    for (const [path, body] of [[`/api/code/sessions/${m.id}/requests/${mReq}`, { answer: "allow", scope: "session" }], [`/api/code/sessions/${s.id}/requests/${mReq}`, { answer: "allow", scope: "session" }]] as const) {
      expect((await call(sage, "POST", path, body)).status).toBe(404);
    }
    expect(pendingRequestsFor(m.who.id, m.id).map((r) => r.request_id)).toEqual([mReq]);
    expect(listAllowances(m.id)).toEqual([]);
    // Sage allows `make deploy` for the whole session. Marlow's identical request stays waiting for Marlow.
    expect((await call(sage, "POST", `/api/code/sessions/${s.id}/requests/${sReq}`, { answer: "allow", scope: "session" })).status).toBe(200);
    await until(() => listAllowances(s.id).length);
    await settled();
    expect(listAllowances(s.id).length).toBe(1);
    expect(listAllowances(m.id)).toEqual([]);
    expect(pendingRequestsFor(m.who.id, m.id).map((r) => r.request_id)).toEqual([mReq]);
    expect(rounds.get(m.id)).toBe(1); // Marlow's agent did not move on
    // A new `make deploy` in Marlow's session still asks (a second Pi round for the same command is a new request).
    expect((await call(marlow, "POST", `/api/code/sessions/${m.id}/requests/${mReq}`, { answer: "deny" })).status).toBe(200);
    expect(listAllowances(m.id)).toEqual([]);
  });
});

describe("5. a paired computer belongs to its person", () => {
  async function computer(forPerson: PersonRow, name: string) {
    home ??= Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: (req, server) => app.fetch(req, server), websocket });
    const { computer_id: id, key } = pairComputer({ code: createPairingCode(ownerPerson).code, name, platform: "macos" })!;
    const ws = new WebSocket(`ws://127.0.0.1:${home.port}/api/code/computers/channel`, { headers: { "x-api-key": key } } as never);
    sockets.push(ws);
    const frames: string[] = [];
    ws.onmessage = (e) => frames.push(String(e.data));
    await new Promise<void>((resolve, reject) => { ws.onopen = () => resolve(); ws.onerror = () => reject(new Error("refused")); });
    ws.send(JSON.stringify({ t: "hello", protocol: 2, folders: [`${name}-folder`] }));
    await until(() => computerById(id)!.offeredFolders?.length);
    grantAccess(ownerPerson, computerById(id)!, { person_id: forPerson.id, level: "folders", folders: [`${name}-folder`] });
    return { id, frames, name };
  }

  test("Marlow cannot list, start on, or see the folders of Sage's computer; each computer is sent only its own person's session", async () => {
    const pc = await computer(sage, "sagepc"); const pm = await computer(marlow, "marlowpc");
    expect(JSON.parse((await call(marlow, "GET", "/api/code/computers")).text).map((c: { id: string }) => c.id)).toEqual([pm.id]);
    const envs = (await call(marlow, "GET", "/api/code/sessions/environments")).text;
    expect(envs).not.toContain(pc.id); expect(envs).not.toContain("sagepc-folder");
    for (const environment_id of [`computer:${pc.id}`, `cenv-${pc.id}`]) {
      expect((await call(marlow, "POST", "/api/code/sessions", input({ environment_id, folder: "sagepc-folder" }))).status).toBe(400);
    }
    expect((await call(marlow, "DELETE", `/api/code/computers/${pc.id}`)).status).toBe(404);
    // Both run at once, each on their own computer.
    const a = await call(sage, "POST", "/api/code/sessions", input({ environment_id: `computer:${pc.id}`, folder: "sagepc-folder", title: SAGE }));
    const b = await call(marlow, "POST", "/api/code/sessions", input({ environment_id: `computer:${pm.id}`, folder: "marlowpc-folder", title: MARLOW }));
    expect([a.status, b.status], a.text + b.text).toEqual([201, 201]);
    const sa = JSON.parse(a.text).id as string; const sb = JSON.parse(b.text).id as string;
    await call(sage, "POST", `/api/code/sessions/${sa}/messages`, { text: `go ${SAGE}` });
    await call(marlow, "POST", `/api/code/sessions/${sb}/messages`, { text: `go ${MARLOW}` });
    await until(() => pc.frames.length && pm.frames.length);
    const sent = (x: { frames: string[] }) => x.frames.join("\n");
    expect(sent(pc)).toContain(sa); expect(sent(pc)).not.toContain(sb); expect(sent(pc)).not.toContain(MARLOW); expect(sent(pc)).not.toContain("marlowpc");
    expect(sent(pm)).toContain(sb); expect(sent(pm)).not.toContain(sa); expect(sent(pm)).not.toContain(SAGE); expect(sent(pm)).not.toContain("sagepc");
    // As built today: an owner-role admin lists every computer (with the folders each offers) and may unpair one; it still cannot start a session there without a grant.
    const adminList = JSON.parse((await call(ownerPerson, "GET", "/api/code/computers")).text) as { id: string }[];
    expect(adminList.map((c) => c.id).sort()).toEqual([pc.id, pm.id].sort());
    const asAdmin = await call(ownerPerson, "POST", "/api/code/sessions", input({ environment_id: `computer:${pc.id}`, folder: "sagepc-folder" }));
    expect(asAdmin.status).toBe(400);
    await call(sage, "POST", `/api/code/sessions/${sa}/stop`); await call(marlow, "POST", `/api/code/sessions/${sb}/stop`);
  });
});

describe("6. a Home restart keeps each session with its person", () => {
  test("owners, queued messages and the 404 sweep survive settle and resume", async () => {
    const { s, m } = await bothBusy();
    const queuedBefore = [s, m].map((p) => queuedMessages(p.who, p.id).map((q) => q.text));
    expect(queuedBefore).toEqual([[`then ${SAGE} again`], [`then ${MARLOW} again`]]);
    // The restart: every turn and approval is forgotten, the database is not.
    __resetCodingTurnsForTests(); __resetBridgeForTests(); quiet = true; usePi();
    expect(settleSessionsAtStartup()).toBe(2);
    for (const p of [s, m]) {
      const row = db.select().from(codingSessions).where(eq(codingSessions.id, p.id)).get()!;
      expect([row.personId, row.state]).toEqual([p.who.id, "idle"]);
      expect(queuedMessages(p.who, p.id).map((q) => q.text)).toEqual(queuedBefore[p === s ? 0 : 1]!);
      expect(JSON.stringify(listCodingMessages(p.who.id, p.id))).not.toContain(p === s ? MARLOW : SAGE);
    }
    expect((await call(sage, "GET", "/api/code/sessions")).text).not.toContain(m.id);
    expect(await sweep(sage, m)).toEqual([]);
    expect(await sweep(marlow, s)).toEqual([]);
    // Resume: each person's run starts again for that person and that session only.
    const before = execs.length;
    for (const p of [s, m]) expect((await call(p.who, "POST", `/api/code/sessions/${p.id}/resume`)).status).toBe(202);
    const piRounds = (id: string) => execs.slice(before).some((e) => e.sessionId === id && e.env?.MAIPAI_KEY);
    await until(() => piRounds(s.id) && piRounds(m.id));
    // Other sandbox commands (the post-turn lockfile check) carry no env; only Pi rounds do.
    for (const e of execs.slice(before).filter((x) => x.env?.MAIPAI_KEY)) {
      const mine = e.sessionId === s.id ? s : m; const other = mine === s ? m : s;
      expect(e.env!.PI_CODING_AGENT_DIR).toBe(`${PI_SESSION_DIR}/${mine.id}`);
      expect(JSON.stringify([e.argv, e.env])).not.toContain(other.id);
      const row = db.select().from(apiKeys).where(eq(apiKeys.secretHash, hashApiKeySecret(e.env!.MAIPAI_KEY!))).get()!;
      expect(row.personId).toBe(mine.who.id);
    }
    await settled();
    expect(await sweep(sage, m)).toEqual([]);
    expect(await sweep(marlow, s)).toEqual([]);
    expect(JSON.stringify(listCodingMessages(s.who.id, s.id))).not.toContain(MARLOW);
    expect(JSON.stringify(listCodingMessages(m.who.id, m.id))).not.toContain(SAGE);
    void post;
  });
});

describe("admin who is not the owner (rule 6a)", () => {
  test("gets a 404 on every session route, lists nothing of either person's sessions, and the admin session list carries no words", async () => {
    const { s, m } = await bothBusy();
    const before = [snapshot(s), snapshot(m)];
    for (const admin of [adminPerson, ownerPerson]) {
      expect(await sweep(admin, s)).toEqual([]);
      expect(await sweep(admin, m)).toEqual([]);
      expect(JSON.parse((await call(admin, "GET", "/api/code/sessions")).text)).toEqual([]);
      const bodies = (await Promise.all(["/api/code/computers", "/api/code/computers/audit", "/api/code/computers/audit/all", "/api/trash", "/api/code/sessions/environments"].map((p) => call(admin, "GET", p)))).map((r) => r.text).join("\n");
      for (const x of [s, m]) { expect(bodies).not.toContain(x.mark); expect(bodies).not.toContain(x.id); }
    }
    expect([snapshot(s), snapshot(m)]).toEqual(before);
    // The one admin view of sessions, as a library call: ids, state and tier only (rule 6a), no title, folder, prompt or output.
    const view = JSON.stringify(listCodingSessionsForAdmin());
    for (const x of [s, m]) { expect(view).not.toContain(x.mark); }
    expect(Object.keys(listCodingSessionsForAdmin()[0] ?? {}).sort()).toEqual(["created_at", "id", "last_activity_at", "person_id", "state", "tier"]);
  });
});
