// One person never reaches another person's Code session or paired computer. Every route under /api/code/ is enumerated from the app's router and must be
// classified in ROUTES below: a new route fails the first test until someone says whose data it reads and how another person is refused.
import { openBackground } from "@/lib/codingBackground";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync } from "node:fs";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { eq } from "drizzle-orm";
import { websocket } from "hono/bun";
import { app } from "@/app";
import { db } from "@/db";
import { codingSessions, people, sessions } from "@/db/schema";
import { answerHostRequest, listAllowances, pendingRequestsFor } from "@/lib/codingBridge";
import { createComputerCodingAgent } from "@/lib/codingComputerAgent";
import { __resetComputersForTests, computerById, createPairingCode, listOwnComputers, pairComputer } from "@/lib/codingComputers";
import { grantAccess, liveGrants } from "@/lib/computerAccess";
import { listCodingEvents } from "@/lib/codingEvents";
import { ensureProjectsRoot } from "@/lib/codingImportRoots";
import { mintSessionKeyFor } from "@/lib/codingRuntime";
import { createCodingSession } from "@/lib/codingSessions";
import { listCodingMessages } from "@/lib/codingTranscript";
import { queuedMessages, sendMessage, setCodingRuntime, submitTurn, turnFinished } from "@/lib/codingTurns";
import { __resetRateLimiterForTests } from "@/lib/rateLimiter";
import type { CodingHost } from "@/lib/codingBridge";
import type { PersonRow } from "@/types";
import { fakeAgent, fakeSandbox } from "./codingFakes";
import { ENV, input, person, settled, startRig } from "./codingRig";

/** What a victim's words look like: no refusal may carry it. */
const MARKER = "thermostat-marker-7731";

type Ids = { id: string; request: string; question: string; review: string; message: string; allowance: string };
type Route =
  /** Reads or changes one session: another person gets 404. `item` names the second id, also refused under the caller's own session. */
  | { kind: "session"; body?: unknown; query?: string; item?: keyof Ids }
  /** No session or computer id of someone else's can be named, or it has its own test below (`covered`). */
  | { kind: "own"; covered: string };
const session = (body?: unknown, extra: { query?: string; item?: keyof Ids } = {}): Route => ({ kind: "session", body, ...extra });
const own = (covered: string): Route => ({ kind: "own", covered });
const S = "/api/code/sessions/:id";

const ROUTES: Record<string, Route> = {
  "GET /api/code/admin/outside": own("owner or admin only; a yes or no per adult and worker, the level and the numbers, no content (codingOutsideAdmin.test.ts)"),
  "PUT /api/code/admin/outside/:person_id": own("owner or admin only; writes only the three outside-agent controls of an adult (codingOutsideAdmin.test.ts)"),
  "GET /api/code/admin/outside/counts": own("owner or admin only; counts per day and provider that name no person and no session (codingOutsideAudit.test.ts)"),
  "GET /api/code/outside/sends": own("the caller's own sends only, filtered by the caller's person id in the query (codingOutsideAudit.test.ts)"),
  "GET /api/code/accounts": own("the caller's own account states, read inside the caller's own config home"),
  "GET /api/code/accounts/people": own("owner or admin only; connected yes or no per adult, nothing else (codingOutsideIsolation.test.ts)"),
  "GET /api/code/accounts/limits": own("the caller's own limits; the store is keyed by person"),
  "GET /api/code/accounts/usage": own("the caller's own usage; the store is keyed by person"),
  "POST /api/code/accounts/:agent/check": own("probes inside the caller's own config home (codingOutsideIsolation.test.ts)"),
  "POST /api/code/accounts/:agent/connect": own("starts the sign-in inside the caller's own config home (codingOutsideIsolation.test.ts)"),
  "GET /api/code/accounts/:agent/connect": own("polls only the caller's own sign-in attempt (codingOutsideLogin.test.ts)"),
  "POST /api/code/accounts/:agent/connect/cancel": own("stops only the caller's own sign-in attempt (codingOutsideLogin.test.ts)"),
  "POST /api/code/accounts/:agent/connect/code": own("gives the pasted code to the caller's own sign-in attempt only (codingOutsideLogin.test.ts)"),
  "DELETE /api/code/accounts/:agent/connect": own("removes only the caller's own config home for that program (codingOutsideIsolation.test.ts)"),
  "PUT /api/code/accounts/:provider/key": own("the caller's own key; the store is keyed by person"),
  "DELETE /api/code/accounts/:provider/key": own("the caller's own key; the store is keyed by person"),
  "GET /api/code/workers/codex/options": own("the caller's own Codex offer, read inside the caller's own config home"),
  "GET /api/code/workers/codex/sessions/:id/choice": own("another person's session is refused by getSessionRow(person.id, id), same 404 as the session routes"),
  "PUT /api/code/workers/codex/sessions/:id/choice": own("another person's session is refused by getSessionRow(person.id, id), same 404 as the session routes"),
  "GET /api/code/workers/claude-api/options": own("the models the caller's own saved Anthropic key can use (codingClaudeApi.test.ts)"),
  "PUT /api/code/workers/claude-api/sessions/:id/choice": own("another person's session is refused with the same 404 (codingClaudeApi.test.ts)"),
  "GET /api/code/workers/claude-code/options": own("the caller's own Claude Code offer, read inside the caller's own config home (codingClaudeCodeOptions.test.ts)"),
  "GET /api/code/workers/claude-code/sessions/:id/choice": own("another person's session is refused by getSessionRow(person.id, id) with the same 404 (codingClaudeCodeChoice.test.ts)"),
  "PUT /api/code/workers/claude-code/sessions/:id/choice": own("another person's session is refused by getSessionRow(person.id, id) with the same 404 (codingClaudeCodeChoice.test.ts)"),
  "GET /api/code/sessions/:id/commands": own("another person's session is refused by getSessionRow(person.id, id), same 404 as the session routes"),
  "GET /api/code/sessions/:id/context-files": own("another person's session is refused by getSessionRow(person.id, id), same 404 as the session routes"),
  "POST /api/code/sessions/:id/next-suggestion": own("another person's session is refused by getSessionRow(person.id, id); adults only"),
  "GET /api/code/readiness": own("the hub's readiness line, no person's records"),
  "POST /api/code/sessions": own("another person's computer is refused as an environment"),
  "GET /api/code/sessions": own("lists"),
  "GET /api/code/sessions/tiers": own("the caller's own levels"),
  "GET /api/code/sessions/modes": own("a fixed list of mode names, no person's records"),
  "GET /api/code/storage": own("the caller's own storage figure; an adult who may use Code, nobody else's"),
  "GET /api/code/transcript-move": own("owner or admin; counts and checksums only, never message text"),
  "POST /api/code/transcript-move": own("owner or admin; runs one bounded batch, never returns message text"),
  "GET /api/code/sessions/environments": own("lists"),
  [`GET ${S}`]: session(),
  [`DELETE ${S}`]: session(),
  [`GET ${S}/terminal`]: session(),
  [`GET ${S}/conversation`]: session(),
  [`GET ${S}/children`]: session(),
  [`POST ${S}/children`]: session({ worker: "local", brief: "Take part of this" }),
  [`POST ${S}/compact`]: session(),
  [`PUT ${S}/mode`]: session({ mode: "auto_edit" }),
  [`PUT ${S}/tier`]: session({ tier: "standard" }),
  [`PUT ${S}/title`]: session({ title: "Taken over" }),
  [`PUT ${S}/pin`]: session({ pinned: true }),
  [`PUT ${S}/archive`]: session({ archived: true }),
  [`POST ${S}/opened`]: session(),
  [`POST ${S}/retry`]: session(),
  [`POST ${S}/resume`]: session(),
  [`POST ${S}/messages`]: session({ text: "run this for me" }),
  [`POST ${S}/send-to-agent`]: session({ message_id: "cmsg-other" }),
  [`POST ${S}/add-to-project`]: session({ message_id: "cmsg-other", part_index: 0 }),
  [`GET ${S}/messages`]: session(),
  [`GET ${S}/messages/page`]: session(),
  [`GET ${S}/stream`]: session(),
  [`GET ${S}/spoken-line`]: session(),
  [`POST ${S}/warm`]: session(),
  [`GET ${S}/events`]: session(),
  [`GET ${S}/background`]: session(),
  [`POST ${S}/background/:task/stop`]: session(),
  [`GET ${S}/changes`]: session(),
  [`GET ${S}/handoff`]: session(),
  [`GET ${S}/files`]: session(),
  [`GET ${S}/file`]: session(undefined, { query: "?path=notes.txt" }),
  [`GET ${S}/file/download`]: session(undefined, { query: "?path=notes.txt" }),
  [`GET ${S}/file/preview`]: session(undefined, { query: "?path=notes.txt" }),
  [`GET ${S}/files/search`]: session(undefined, { query: "?q=notes" }),
  [`GET ${S}/commits`]: session(),
  [`GET ${S}/commits/:commit`]: session(),
  [`GET ${S}/context`]: session(),
  [`POST ${S}/upload`]: session("form"),
  [`POST ${S}/stop`]: session(),
  [`GET ${S}/allowances`]: session(),
  [`DELETE ${S}/allowances/:allowance`]: session(undefined, { item: "allowance" }),
  [`POST ${S}/requests/:request`]: session({ answer: "allow", scope: "session" }, { item: "request" }),
  [`POST ${S}/questions/:request`]: session({ answer: "main" }, { item: "question" }),
  [`POST ${S}/reviews/:request`]: session({ reply: "looks fine" }, { item: "review" }),
  [`DELETE ${S}/queue/:message`]: session(undefined, { item: "message" }),
  [`POST ${S}/queue/:message/now`]: session(undefined, { item: "message" }),
  [`POST ${S}/push`]: session({ confirm: true }),
  [`GET ${S}/undo/preview`]: session(undefined, { query: "?checkpoint_id=ckpt-1" }),
  [`POST ${S}/undo`]: session({ checkpoint_id: "ckpt-1" }),
  [`GET ${S}/apply`]: session(),
  [`POST ${S}/apply`]: session(),
  [`POST ${S}/apply/undo`]: session(),
  [`GET ${S}/note`]: session(),
  [`POST ${S}/note/undo`]: session(),
  [`DELETE ${S}/note`]: session(),
  [`POST ${S}/pull-request`]: session({ confirm: true }),
  [`POST ${S}/checks/fix`]: session({ confirm: true }),
  [`POST ${S}/checks/dismiss`]: session({}),
  [`GET ${S}/review-comments`]: session(),
  [`POST ${S}/checks/recheck`]: session({}),
  [`POST ${S}/checks/auto-fix`]: session({ confirm: true }),
  [`DELETE ${S}/checks/auto-fix`]: session(),
  [`GET ${S}/checks/auto-fix`]: session(),
  [`GET ${S}/export`]: session(),
  [`POST ${S}/rewind`]: session({ message_id: "cmsg-abcdef1234", confirm: true }),
  [`POST ${S}/rewind/preview`]: session({ message_id: "cmsg-abcdef1234" }),
  [`POST ${S}/rewind/undo`]: session({ marker_id: "cmsg-abcdef1234", confirm: true }),
  [`POST ${S}/fork`]: session({ message_id: "cmsg-abcdef1234", confirm: true }),
  "DELETE /api/code/projects/:id": own("own rows only: a project or worktree id of another person is a 404 (tests/codingProjects.test.ts, another_person_sees_nothing_of_my_projects)"),
  "DELETE /api/code/projects/:id/worktrees/:wid": own("own rows only: a project or worktree id of another person is a 404 (tests/codingProjects.test.ts, another_person_sees_nothing_of_my_projects)"),
  "GET /api/code/projects": own("lists the caller's own projects only"),
  "GET /api/code/projects/:id": own("own rows only: a project or worktree id of another person is a 404 (tests/codingProjects.test.ts, another_person_sees_nothing_of_my_projects)"),
  "GET /api/code/projects/:id/branches": own("own rows only: a project or worktree id of another person is a 404 (tests/codingProjects.test.ts, another_person_sees_nothing_of_my_projects)"),
  "GET /api/code/projects/:id/worktrees": own("own rows only: a project or worktree id of another person is a 404 (tests/codingProjects.test.ts, another_person_sees_nothing_of_my_projects)"),
  "GET /api/code/projects/:id/worktrees/:wid": own("own rows only: a project or worktree id of another person is a 404 (tests/codingProjects.test.ts, another_person_sees_nothing_of_my_projects)"),
  "GET /api/code/projects/:id/worktrees/:wid/changes": own("own rows only: a project or worktree id of another person is a 404 (tests/codingProjects.test.ts, another_person_sees_nothing_of_my_projects)"),
  "GET /api/code/projects/:id/worktrees/:wid/checkpoints": own("own rows only: a project or worktree id of another person is a 404 (tests/codingProjects.test.ts, another_person_sees_nothing_of_my_projects)"),
  "GET /api/code/projects/:id/worktrees/by-session/:session": own("own rows only: a project or worktree id of another person is a 404 (tests/codingProjects.test.ts, another_person_sees_nothing_of_my_projects)"),
  "POST /api/code/projects": own("adds a folder from the caller's own projects folder"),
  "POST /api/code/projects/:id/cleanup": own("own rows only: a project or worktree id of another person is a 404 (tests/codingProjects.test.ts, another_person_sees_nothing_of_my_projects)"),
  "POST /api/code/projects/:id/worktrees": own("own rows only: a project or worktree id of another person is a 404 (tests/codingProjects.test.ts, another_person_sees_nothing_of_my_projects)"),
  "POST /api/code/projects/:id/worktrees/:wid/checkpoints": own("own rows only: a project or worktree id of another person is a 404 (tests/codingProjects.test.ts, another_person_sees_nothing_of_my_projects)"),
  "POST /api/code/projects/:id/worktrees/:wid/commit": own("own rows only: a project or worktree id of another person is a 404 (tests/codingProjects.test.ts, another_person_sees_nothing_of_my_projects)"),
  "POST /api/code/projects/:id/worktrees/:wid/finish": own("own rows only: a project or worktree id of another person is a 404 (tests/codingProjects.test.ts, another_person_sees_nothing_of_my_projects)"),
  "POST /api/code/projects/:id/worktrees/:wid/pull-request": own("own rows only: a project or worktree id of another person is a 404 (tests/codingPullRequestStore.test.ts)"),
  "POST /api/code/projects/:id/worktrees/:wid/push": own("own rows only: a project or worktree id of another person is a 404 (tests/codingProjects.test.ts, another_person_sees_nothing_of_my_projects)"),
  "GET /api/code/projects/:id/worktrees/:wid/sync": own("own rows only: a project or worktree id of another person is a 404 (tests/codingProjects.test.ts, another_person_sees_nothing_of_my_projects)"),
  "POST /api/code/projects/:id/worktrees/:wid/sync/abort": own("own rows only: a project or worktree id of another person is a 404 (tests/codingProjects.test.ts, another_person_sees_nothing_of_my_projects)"),
  "POST /api/code/projects/:id/worktrees/:wid/sync/fetch": own("own rows only: a project or worktree id of another person is a 404 (tests/codingProjects.test.ts, another_person_sees_nothing_of_my_projects)"),
  "POST /api/code/projects/:id/worktrees/:wid/sync/update": own("own rows only: a project or worktree id of another person is a 404 (tests/codingProjects.test.ts, another_person_sees_nothing_of_my_projects)"),
  "GET /api/code/projects/:id/worktrees/:wid/undo/preview": own("own rows only: the same ownership check as undo (tests/codingProjects.test.ts)"),
  "POST /api/code/projects/:id/worktrees/:wid/undo": own("own rows only: a project or worktree id of another person is a 404 (tests/codingProjects.test.ts, another_person_sees_nothing_of_my_projects)"),
  "POST /api/code/projects/clone": own("clones into the caller's own projects folder"),
  "GET /api/code/computers/:id/access": own("admins only: another person gets 403"),
  "POST /api/code/computers/:id/access": own("admins only: another person gets 403"),
  "DELETE /api/code/computers/:id/access/:accessId": own("admins only: another person gets 403"),
  "POST /api/code/computers/:id/stop": own("admins only, a grant is not enough: it stops everyone's sessions there"),
  "GET /api/code/computers/audit": own("the caller's own rows"),
  "GET /api/code/computers/audit/all": own("admins only: another person gets 403"),
  "POST /api/code/computers/pairing": own("a code pairs only to the person who made it"),
  "POST /api/code/computers/pair": own("a code pairs only to the person who made it"),
  "GET /api/code/computers": own("lists"),
  "DELETE /api/code/computers/:id": own("unpairing"),
  "PATCH /api/code/computers/:id": own("renaming: only whoever paired it or an admin, anyone else gets 404"),
  "GET /api/code/computers/desktop": own("answers for the helper key's own person; takes no id"),
  "GET /api/code/computers/channel": own("another computer's frames are ignored"),
  "GET /api/code/import/browse": own("each person has a projects folder of their own"),
  "POST /api/code/import/upload": own("each person has a projects folder of their own"),
};

let rig: ReturnType<typeof startRig>;
let home: ReturnType<typeof Bun.serve> | null = null;
let sockets: WebSocket[] = [];
let willow: PersonRow, bruno: PersonRow, admin: PersonRow;
let asked: boolean;

const named = (displayName: string, role: "owner" | "adult"): PersonRow => {
  const row = person(role);
  db.update(people).set({ displayName }).where(eq(people.id, row.id)).run();
  return { ...row, displayName };
};
const script = async (host: CodingHost): Promise<void> => {
  if (asked) return;
  asked = true;
  host.emit({ kind: "text", text: MARKER });
  host.emit({ kind: "question", question: `Which branch? ${MARKER}`, options: ["main", "develop"] });
  host.emit({ kind: "review", summary: MARKER });
  await host.permit({ effect: "command", detail: { command: `echo ${MARKER}` } });
  await host.permit({ effect: "file_write", detail: { path: `${MARKER}.txt` } });
};

beforeEach(() => {
  asked = false;
  rig = startRig({ script }); __resetComputersForTests(); __resetRateLimiterForTests();
  setCodingRuntime({ agent: rig.agent.agent, sandbox: rig.sandbox.sandbox, computerAgent: createComputerCodingAgent(async (who) => mintSessionKeyFor(who)) });
  willow = named("Willow", "adult"); bruno = named("Bruno", "adult"); admin = named("Sage", "owner");
});
afterEach(() => { for (const s of sockets.splice(0)) s.close(); home?.stop(true); home = null; __resetComputersForTests(); rig.restore(); });

function cookieFor(personId: string): string {
  const token = `t-${crypto.randomUUID()}`;
  db.insert(sessions).values({ id: token, personId, tokenHash: createHash("sha256").update(token).digest("hex"), createdAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 3_600_000).toISOString() }).run();
  return `session=${token}`;
}
async function call(who: PersonRow, method: string, path: string, body?: unknown): Promise<{ status: number; text: string }> {
  const headers: Record<string, string> = { host: "localhost", origin: "https://localhost", cookie: cookieFor(who.id) };
  let payload: string | FormData | undefined;
  if (body === "form") { const form = new FormData(); form.set("file", new File(["hello"], "hello.txt")); payload = form; }
  else if (body !== undefined) { headers["content-type"] = "application/json"; payload = JSON.stringify(body); }
  const res = await app.request(`https://localhost${path}`, { method, headers, body: payload }, { server: { requestIP: () => ({ address: "127.0.0.1", family: "IPv4", port: 1 }) } });
  return { status: res.status, text: await res.text() };
}
const json = async <T>(who: PersonRow, path: string): Promise<T> => JSON.parse((await call(who, "GET", path)).text) as T;

async function until(check: () => unknown): Promise<void> {
  for (let i = 0; i < 400; i++) { if (check()) return; await new Promise((r) => setTimeout(r, 5)); }
  throw new Error("timed out");
}
/** A paired computer of `p` with its channel open and one allowed folder. */
/** A computer an admin paired and gave to `p` (PC-GRANTS-01). */
async function computer(p: PersonRow) {
  const boss = person("owner");
  const { computer_id: id, key } = pairComputer({ code: createPairingCode(boss).code, name: "Studio", platform: "macos" })!;
  home ??= Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: (req, server) => app.fetch(req, server), websocket });
  const ws = new WebSocket(`ws://127.0.0.1:${home.port}/api/code/computers/channel`, { headers: { "x-api-key": key } } as never);
  sockets.push(ws);
  const frames: Array<Record<string, unknown>> = []; const closed: number[] = [];
  ws.onmessage = (m) => frames.push(JSON.parse(String(m.data)));
  ws.onclose = (e) => closed.push(e.code);
  await new Promise<void>((resolve, reject) => { ws.onopen = () => resolve(); ws.onerror = () => reject(new Error("refused")); });
  ws.send(JSON.stringify({ t: "hello", protocol: 2, folders: ["site"] }));
  await until(() => computerById(id)!.offeredFolders?.length);
  grantAccess(boss, computerById(id)!, { person_id: p.id, level: "folders", folders: ["site"] });
  return { id, frames, closed, send: (frame: object) => ws.send(JSON.stringify(frame)) };
}
/** Willow's hub session, mid-turn, holding one of everything a route can name. */
async function busySession() {
  const s = createCodingSession(willow, input({ title: MARKER }));
  const { turn_id } = submitTurn(willow, s.id, MARKER);
  await settled();
  const first = pendingRequestsFor(willow.id, s.id)[0]!;
  answerHostRequest(willow, s.id, first.request_id, "allow", "session");
  await settled();
  const waiting = sendMessage(willow, s.id, `later ${MARKER}`) as { queued_message_id: string };
  const parts = listCodingMessages(willow.id, s.id).flatMap((m) => m.parts) as Array<{ type: string; request_id?: string }>;
  const ids: Ids = {
    id: s.id,
    request: pendingRequestsFor(willow.id, s.id)[0]!.request_id,
    question: parts.find((p) => p.type === "question")!.request_id!,
    review: parts.find((p) => p.type === "review")!.request_id!,
    message: waiting.queued_message_id,
    allowance: listAllowances(s.id)[0]!.id,
  };
  return { ids, turn_id };
}

/** Everything of Willow's session that an intruder could change. */
const snapshot = (id: string) => JSON.stringify({
  row: db.select().from(codingSessions).where(eq(codingSessions.id, id)).get(),
  messages: listCodingMessages(willow.id, id), queued: queuedMessages(willow, id), events: listCodingEvents(willow.id, id),
  allowances: listAllowances(id), requests: pendingRequestsFor(willow.id, id), sandbox: rig.sandbox.events, turns: rig.agent.calls.length,
});

const urlOf = (key: string, route: Extract<Route, { kind: "session" }>, sessionId: string, ids: Ids): [string, string] => {
  const [method, pattern] = key.split(" ") as [string, string];
  const path = pattern.replace(":id", sessionId).replace(":commit", "0".repeat(40)).replace(/:(allowance|request|message)/, () => String(ids[route.item!]));
  return [method, path + (route.query ?? "")];
};

/** Every session route, as `who`, against `ids`. Returns the ones that did not answer a clean 404. */
async function intrude(who: PersonRow, ids: Ids, under: string = ids.id, onlyItems = false): Promise<string[]> {
  const leaks: string[] = [];
  for (const [key, route] of Object.entries(ROUTES)) {
    if (route.kind !== "session" || (onlyItems && !route.item)) continue;
    const [method, path] = urlOf(key, route, under, ids);
    const res = await call(who, method, path, route.body);
    if (res.status !== 404 || res.text.includes(MARKER)) leaks.push(`${key} -> ${res.status} ${res.text.slice(0, 160)}`);
  }
  return leaks;
}

describe("every Code route is classified", () => {
  test("the router's /api/code routes are exactly the ones listed here", () => {
    const registered = app.routes
      .filter((r) => (r.path === "/api/code" || r.path.startsWith("/api/code/")) && !(r.method === "ALL" && r.path.endsWith("*")))
      .map((r) => `${r.method} ${r.path}`);
    expect([...new Set(registered)].sort()).toEqual(Object.keys(ROUTES).sort());
  });
});

describe("another person's session", () => {
  // The sweep above asks for a task that does not exist, which would 404 with no owner check at all: here the task is real.
  test("another adult and the admin can neither read nor stop a running background command", async () => {
    const { ids, turn_id } = await busySession();
    const stopped: string[] = [];
    const running = openBackground(ids.id, async (task) => { stopped.push(task); return true; });
    running.note({ sessionUpdate: "async_task_spawned", asyncTaskId: "task-1", name: `serve ${MARKER}`, canStop: true });
    for (const intruder of [bruno, admin]) {
      for (const [method, path] of [["GET", "background"], ["POST", "background/task-1/stop"]] as const) {
        const res = await call(intruder, method, `/api/code/sessions/${ids.id}/${path}`);
        expect(res.status).toBe(404);
        expect(res.text).not.toContain(MARKER);
      }
    }
    expect(stopped).toEqual([]);
    expect((await call(willow, "GET", `/api/code/sessions/${ids.id}/background`)).text).toContain(MARKER);
    expect((await call(willow, "POST", `/api/code/sessions/${ids.id}/background/task-1/stop`)).status).toBe(200);
    expect(stopped).toEqual(["task-1"]);
    running.close();
    await call(willow, "POST", `/api/code/sessions/${ids.id}/stop`);
    await turnFinished(turn_id);
  });

  for (const who of ["another adult", "the admin"] as const) {
    test(`${who} gets a 404 on every session route and changes nothing`, async () => {
      const intruder = who === "the admin" ? admin : bruno;
      const { ids, turn_id } = await busySession();
      const before = snapshot(ids.id);
      expect(await intrude(intruder, ids)).toEqual([]);
      // Their own session id with Willow's request, question, review, queued message or allowance.
      asked = true;
      const mine = createCodingSession(intruder, input());
      expect(await intrude(intruder, ids, mine.id, true)).toEqual([]);
      expect(snapshot(ids.id)).toBe(before);
      expect((await json<unknown[]>(intruder, "/api/code/sessions")).length).toBe(1);
      // The ids were real: the owner of the session can act on each of them.
      expect((await call(willow, "DELETE", `/api/code/sessions/${ids.id}/allowances/${ids.allowance}`)).status).toBe(200);
      expect((await call(willow, "POST", `/api/code/sessions/${ids.id}/requests/${ids.request}`, { answer: "deny" })).status).toBe(200);
      expect((await call(willow, "POST", `/api/code/sessions/${ids.id}/reviews/${ids.review}`, {})).status).toBe(202);
      expect((await call(willow, "DELETE", `/api/code/sessions/${ids.id}/queue/${ids.message}`)).status).toBe(200);
      expect((await call(willow, "POST", `/api/code/sessions/${ids.id}/questions/${ids.question}`, { answer: "main" })).status).toBe(202);
      expect((await call(willow, "POST", `/api/code/sessions/${ids.id}/stop`)).status).toBe(200);
      await turnFinished(turn_id);
    });
  }

  test("an idle session, on the hub or on the owner's computer, is just as closed", async () => {
    asked = true;
    const pc = await computer(willow);
    const none = { request: "creq-abcdef1234", question: "creq-abcdef1234", review: "creq-abcdef1234", message: "cqm-abcdef1234", allowance: "callow-abcdef1234" };
    for (const environment_id of [ENV, `computer:${pc.id}`]) {
      const s = createCodingSession(willow, input({ environment_id, title: MARKER }));
      const before = snapshot(s.id);
      expect(await intrude(bruno, { ...none, id: s.id })).toEqual([]);
      expect(await intrude(admin, { ...none, id: s.id })).toEqual([]);
      expect(snapshot(s.id)).toBe(before);
    }
    expect(pc.frames).toEqual([]);
  });

  test("a deleted session is not in anyone else's Trash, and they cannot restore or purge it", async () => {
    asked = true;
    const s = createCodingSession(willow, input({ title: MARKER }));
    expect((await call(willow, "DELETE", `/api/code/sessions/${s.id}`)).status).toBe(200);
    for (const intruder of [bruno, admin]) {
      expect((await call(intruder, "GET", "/api/trash")).text).not.toContain(s.id);
      expect((await call(intruder, "POST", `/api/trash/coding_session/${s.id}/restore`)).status).toBe(404);
      expect((await call(intruder, "DELETE", `/api/trash/coding_session/${s.id}`)).status).toBe(404);
    }
    expect((await call(willow, "POST", `/api/trash/coding_session/${s.id}/restore`)).status).toBe(200);
  });
});

describe("another person's computer", () => {
  test("another adult cannot list it, start a session on it or unpair it", async () => {
    const pc = await computer(willow);
    expect(await json<unknown[]>(bruno, "/api/code/computers")).toEqual([]);
    expect((await call(bruno, "GET", "/api/code/sessions/environments")).text).not.toContain(pc.id);
    for (const environment_id of [`computer:${pc.id}`, `cenv-${pc.id}`]) {
      for (const who of [bruno, admin]) expect((await call(who, "POST", "/api/code/sessions", input({ environment_id, folder: "site" }))).status).toBe(400);
    }
    expect((await call(bruno, "DELETE", `/api/code/computers/${pc.id}`)).status).toBe(404);
    expect(computerById(pc.id)!.revokedAt).toBeNull();
    expect(pc.closed).toEqual([]);
  });

  test("only an admin makes a pairing code or manages access, and pairing gives nobody the computer", async () => {
    const pc = await computer(willow);
    const [grant] = liveGrants(pc.id);
    expect((await call(bruno, "POST", "/api/code/computers/pairing")).status).toBe(403);
    expect((await call(bruno, "GET", `/api/code/computers/${pc.id}/access`)).status).toBe(403);
    expect((await call(bruno, "POST", `/api/code/computers/${pc.id}/access`, { person_id: bruno.id, level: "folders", folders: ["site"] })).status).toBe(403);
    expect((await call(willow, "DELETE", `/api/code/computers/${pc.id}/access/${grant!.id}`)).status).toBe(403);
    expect(listOwnComputers(bruno.id)).toEqual([]);
    const made = JSON.parse((await call(admin, "POST", "/api/code/computers/pairing")).text) as { code: string };
    const res = await call(willow, "POST", "/api/code/computers/pair", { code: made.code, name: "Studio", platform: "macos" });
    expect(res.status).toBe(201);
    const { computer_id } = JSON.parse(res.text) as { computer_id: string };
    expect(computerById(computer_id)!.pairedByPersonId).toBe(admin.id);
    expect(listOwnComputers(willow.id).map((c) => c.id)).toEqual([pc.id]);
    expect(liveGrants(computer_id)).toEqual([]);
  });

  test("only an admin stops every session on it; a grant or another account is not enough", async () => {
    asked = true;
    const pc = await computer(willow);
    const s = createCodingSession(willow, input({ environment_id: `computer:${pc.id}` }));
    const { turn_id } = submitTurn(willow, s.id, "go");
    await until(() => pc.frames.length);
    const state = () => db.select().from(codingSessions).where(eq(codingSessions.id, s.id)).get()!.state;
    for (const who of [willow, bruno]) expect((await call(who, "POST", `/api/code/computers/${pc.id}/stop`)).status).toBe(403);
    expect(state()).not.toBe("idle");
    const res = await call(admin, "POST", `/api/code/computers/${pc.id}/stop`);
    expect([res.status, JSON.parse(res.text)]).toEqual([200, { stopped: 1 }]);
    pc.send({ t: "stopped", session_id: s.id });
    await turnFinished(turn_id);
  });

  test("frames from another person's computer for this session are ignored", async () => {
    asked = true;
    const pc = await computer(willow);
    const other = await computer(bruno);
    const s = createCodingSession(willow, input({ environment_id: `computer:${pc.id}` }));
    const { turn_id } = submitTurn(willow, s.id, "go");
    await until(() => pc.frames.length);
    other.send({ t: "event", session_id: s.id, line: JSON.stringify({ type: "message_update", assistantMessageEvent: { type: "text_delta", delta: "from the wrong computer" } }) });
    other.send({ t: "done", session_id: s.id, exit: 0 });
    other.send({ t: "stopped", session_id: s.id });
    other.send({ t: "hello", protocol: 2, folders: ["marker"] });
    await until(() => computerById(other.id)!.offeredFolders?.includes("marker")); // every frame before this one has been read
    expect(db.select().from(codingSessions).where(eq(codingSessions.id, s.id)).get()!.state).not.toBe("idle");
    expect(other.frames).toEqual([]);
    pc.send({ t: "done", session_id: s.id, exit: 0 });
    await turnFinished(turn_id);
    expect(JSON.stringify(listCodingMessages(willow.id, s.id))).not.toContain("from the wrong computer");
  });

  test("the admin, as built today, sees every computer and may unpair one, but cannot work on it", async () => {
    const pc = await computer(willow);
    expect(await json<object[]>(admin, "/api/code/computers")).toMatchObject([{ id: pc.id, folders: ["site"], level: null }]);
    expect((await call(admin, "GET", "/api/code/sessions/environments")).text).not.toContain(pc.id);
    expect((await call(admin, "DELETE", `/api/code/computers/${pc.id}`)).status).toBe(200);
    await until(() => pc.closed.includes(4401));
  });
});

describe("another person's projects folder", () => {
  test("browse and upload stay inside the caller's own", async () => {
    mkdirSync(join(ensureProjectsRoot(willow.id), MARKER), { recursive: true });
    for (const who of [bruno, admin]) {
      expect((await call(who, "GET", "/api/code/import/browse")).text).not.toContain(MARKER);
      expect((await call(who, "GET", `/api/code/import/browse?path=${encodeURIComponent(`../${willow.id}`)}`)).status).toBe(400);
    }
    const form = new FormData();
    form.set("folder", "mine"); form.append("files", new File(["hello"], "hello.txt"));
    const res = await app.request("https://localhost/api/code/import/upload", { method: "POST", headers: { host: "localhost", cookie: cookieFor(bruno.id) }, body: form }, { server: { requestIP: () => ({ address: "127.0.0.1", family: "IPv4", port: 1 }) } });
    expect(res.status).toBe(200);
    expect(existsSync(join(ensureProjectsRoot(bruno.id), "mine", "hello.txt"))).toBe(true);
    expect(existsSync(join(ensureProjectsRoot(willow.id), "mine"))).toBe(false);
  });
});
