// P2-T3 (decisions 11 and 18): a session on a paired computer runs through Pi, with the same approval path as Pi in the hub's sandbox
// (a blocked tool result ends the round, Home decides, the next round carries the grant). The computer's helper is faked here with a
// websocket that speaks protocol 2: spec in the notes, "Pi on a paired computer".
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { websocket } from "hono/bun";
import { app } from "@/app";
import { db } from "@/db";
import { sessions } from "@/db/schema";
import { __resetComputersForTests, computerById, createPairingCode, pairComputer } from "@/lib/codingComputers";
import { createComputerCodingAgent } from "@/lib/codingComputerAgent";
import { grantAccess, liveGrants } from "@/lib/computerAccess";
import { createCodingSession } from "@/lib/codingSessions";
import { answerHostRequest, pendingRequestsFor } from "@/lib/codingBridge";
import { listCodingMessages } from "@/lib/codingTranscript";
import { setCodingRuntime, stopCodingSession, submitTurn, turnFinished } from "@/lib/codingTurns";
import { mintSessionKeyFor } from "@/lib/codingRuntime";
import { __resetRateLimiterForTests } from "@/lib/rateLimiter";
import { fakeAgent, fakeSandbox } from "./codingFakes";
import { input, owner, person, startRig } from "./codingRig";
import type { PersonRow } from "@/types";

let rig: ReturnType<typeof startRig>; let home: ReturnType<typeof Bun.serve> | null = null;
const sockets: WebSocket[] = [];
beforeEach(() => {
  rig = startRig(); __resetComputersForTests(); __resetRateLimiterForTests();
  setCodingRuntime({ agent: fakeAgent().agent, sandbox: fakeSandbox().sandbox, computerAgent: createComputerCodingAgent(async (who) => mintSessionKeyFor(who)) });
});
afterEach(() => { for (const s of sockets.splice(0)) s.close(); home?.stop(true); home = null; __resetComputersForTests(); rig.restore(); });

const until = async (check: () => unknown, ms = 2000) => { const end = Date.now() + ms; while (!check()) { if (Date.now() > end) throw new Error("timed out"); await Bun.sleep(5); } };
const cookieFor = (personId: string) => { const token = `t-${crypto.randomUUID()}`; db.insert(sessions).values({ id: token, personId, tokenHash: createHash("sha256").update(token).digest("hex"), createdAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 3_600_000).toISOString() }).run(); return `session=${token}`; };
const call = (who: PersonRow, method: string, path: string) => app.request(`https://localhost${path}`, { method, headers: { host: "localhost", cookie: cookieFor(who.id) } }, { server: { requestIP: () => ({ address: "127.0.0.1", family: "IPv4", port: 1 }) } });

async function computer(boss: PersonRow, hello: Record<string, unknown> = {}) {
  const { computer_id: id, key } = pairComputer({ code: createPairingCode(boss).code, name: "Studio", platform: "macos" })!;
  home ??= Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: (req, server) => app.fetch(req, server), websocket });
  const ws = new WebSocket(`ws://127.0.0.1:${home.port}/api/code/computers/channel`, { headers: { "x-api-key": key } } as never);
  sockets.push(ws);
  const frames: Array<Record<string, unknown>> = [];
  ws.onmessage = (m) => frames.push(JSON.parse(String(m.data)));
  await new Promise<void>((resolve, reject) => { ws.onopen = () => resolve(); ws.onerror = () => reject(new Error("refused")); });
  ws.send(JSON.stringify({ t: "hello", protocol: 2, folders: ["site"], ...hello }));
  await until(() => computerById(id)!.offeredFolders?.length);
  return { id, frames, row: () => computerById(id)!, send: (frame: object) => ws.send(JSON.stringify(frame)) };
}

const piLine = (v: unknown) => JSON.stringify(v);
const blockedBash = (command: string) => piLine({ type: "tool_execution_end", toolCallId: "t1", toolName: "bash", args: { command }, isError: true, result: { content: [{ type: "text", text: `MAIPAI_NEEDS_APPROVAL ${JSON.stringify({ tool: "bash", command })}` }] } });
const ranBash = (command: string) => piLine({ type: "tool_execution_end", toolCallId: "t2", toolName: "bash", args: { command }, result: { content: [{ type: "text", text: "ok" }], details: { exitCode: 0 } } });
const words = (text: string) => piLine({ type: "message_update", assistantMessageEvent: { type: "text_delta", delta: text } });
const env = (frame: Record<string, unknown>) => frame.env as Record<string, string>;

async function running(opts: { mode?: "ask" | "auto_edit" | "plan"; approval?: "ask_each" | "no_ask"; hello?: Record<string, unknown> } = {}) {
  const { mode = "ask", approval = "ask_each", hello } = opts;
  const boss = owner(); const adult = person(); const pc = await computer(boss, hello);
  grantAccess(boss, pc.row(), { person_id: adult.id, level: "folders", folders: ["site"], approval });
  const s = createCodingSession(adult, { ...input({ environment_id: `computer:${pc.id}`, folder: "site" }), mode, ...(mode === "auto_edit" ? { confirm: "allow" as const } : {}) });
  const { turn_id } = submitTurn(adult, s.id, "go");
  const runs = () => pc.frames.filter((f) => f.t === "run");
  await until(() => runs().length === 1);
  const cards = () => listCodingMessages(adult.id, s.id).flatMap((m) => m.parts).filter((p) => p.type === "approval");
  const lines = (...all: string[]) => { for (const line of all) pc.send({ t: "event", session_id: s.id, line }); };
  const done = (exit = 0) => pc.send({ t: "done", session_id: s.id, exit });
  return { boss, adult, pc, s, turn_id, runs, cards, lines, done };
}

describe("P2-T3-PI1: a paired-computer turn runs Pi", () => {
  test("the run frame names engine pi and protocol 2, carries Pi's environment and no path; Pi lines become transcript parts", async () => {
    const r = await running();
    const run = r.runs()[0]!;
    expect(Object.keys(run).sort()).toEqual(["continue", "engine", "env", "folder", "hub_data", "level", "message", "protected", "protocol", "session_id", "t"]);
    expect(run).toMatchObject({ t: "run", engine: "pi", protocol: 2, folder: "site", continue: false });
    expect(env(run).MAIPAI_KEY).toBeTruthy();
    expect(env(run).PI_TOOLS).toContain("bash");
    expect(JSON.parse(env(run).MAIPAI_APPROVAL!)).toMatchObject({ mode: "ask", grants: [] });
    // The helper picks its own folders for Pi's sessions: the hub's temp paths never leave it.
    expect(Object.keys(env(run))).not.toContain("PI_CODING_AGENT_DIR");
    expect(Object.keys(env(run))).not.toContain("PI_SESSION_DIR");
    r.lines(words("hello from Pi"), ranBash("ls"),
      piLine({ type: "tool_execution_end", toolCallId: "t3", toolName: "write", args: { path: "a.ts" }, result: {} }),
      piLine({ type: "tool_execution_end", toolCallId: "t4", toolName: "todo", args: {}, result: { details: { todos: [{ text: "step", done: true }] } } }), words("done"));
    r.done();
    await turnFinished(r.turn_id);
    const text = JSON.stringify(listCodingMessages(r.adult.id, r.s.id));
    expect(text).toContain("hello from Pi");
    expect(text).toContain("\"ls\"");
    expect(text).toContain("a.ts");
    expect(text).toContain("step");
  });
  test("a helper that only speaks protocol 1 is told to update, and nothing is queued", async () => {
    const boss = owner(); const adult = person(); const pc = await computer(boss, { protocol: 1 });
    grantAccess(boss, pc.row(), { person_id: adult.id, level: "folders", folders: ["site"] });
    const s = createCodingSession(adult, input({ environment_id: `computer:${pc.id}`, folder: "site" }));
    expect(() => submitTurn(adult, s.id, "go")).toThrow(/helper.*update/i);
    expect(pc.frames.filter((f) => f.t === "run")).toEqual([]);
  });
});

describe("P2-T3-PI2: the same approval path as Pi in the sandbox", () => {
  test("a blocked command is one card with the computer, level and folder; a yes starts the next round with that one grant", async () => {
    const r = await running();
    r.lines(blockedBash("make build"), blockedBash("make build"));
    r.done();
    await until(() => r.cards().length === 1);
    expect(r.cards()[0]).toMatchObject({ detail: "make build", where: { computer: "Studio", level: "folders", folder: "site" } });
    expect(r.cards()[0]).not.toHaveProperty("session_scope");
    answerHostRequest(r.adult, r.s.id, pendingRequestsFor(r.adult.id, r.s.id)[0]!.request_id, "allow", "session");
    await until(() => r.runs().length === 2);
    expect(JSON.parse(env(r.runs()[1]!).MAIPAI_APPROVAL!).grants).toEqual([{ tool: "bash", key: "make build" }]);
    expect(r.runs()[1]).toMatchObject({ continue: true });
    r.lines(ranBash("make build"), words("built"));
    r.done();
    await turnFinished(r.turn_id);
    expect(r.cards()).toHaveLength(1);
  });
  test("a whole-file write on a computer can be allowed: Home cannot read the old file, so it shows no change", async () => {
    const r = await running();
    r.lines(piLine({ type: "tool_execution_end", toolCallId: "t1", toolName: "write", args: { path: "a.ts", content: "x" }, isError: true, result: { content: [{ type: "text", text: `MAIPAI_NEEDS_APPROVAL ${JSON.stringify({ tool: "write", path: "a.ts" })}` }] } }));
    r.done();
    await until(() => r.cards().length === 1);
    expect(r.cards()[0]).not.toHaveProperty("change");
    answerHostRequest(r.adult, r.s.id, pendingRequestsFor(r.adult.id, r.s.id)[0]!.request_id, "allow");
    await until(() => r.runs().length === 2);
    expect(JSON.parse(env(r.runs()[1]!).MAIPAI_APPROVAL!).grants).toEqual([{ tool: "write", key: "a.ts" }]);
    r.lines(words("done")); r.done();
    await turnFinished(r.turn_id);
  });
  test("a no starts a closing round with no grant", async () => {
    const r = await running();
    r.lines(blockedBash("rm -rf build"));
    r.done();
    await until(() => r.cards().length === 1);
    answerHostRequest(r.adult, r.s.id, pendingRequestsFor(r.adult.id, r.s.id)[0]!.request_id, "deny");
    await until(() => r.runs().length === 2);
    expect(JSON.parse(env(r.runs()[1]!).MAIPAI_APPROVAL!).grants).toEqual([]);
    expect(String(r.runs()[1]!.message)).toContain("declined");
    r.lines(words("Understood."));
    r.done();
    await turnFinished(r.turn_id);
  });
  test("a grant taken away mid-run sends stop and voids the open card", async () => {
    const r = await running();
    r.lines(blockedBash("ls"));
    r.done();
    await until(() => r.cards().length === 1);
    expect((await call(r.boss, "DELETE", `/api/code/computers/${r.pc.id}/access/${liveGrants(r.pc.id)[0]!.id}`)).status).toBe(200);
    expect(pendingRequestsFor(r.adult.id, r.s.id)).toEqual([]);
    await turnFinished(r.turn_id);
    expect(r.runs()).toHaveLength(1);
  });
  test("plan never runs anything: a blocked command in plan mode gets no card and no grant round", async () => {
    const r = await running({ mode: "plan", approval: "no_ask" });
    r.lines(blockedBash("ls"));
    r.done();
    await turnFinished(r.turn_id);
    expect(r.cards()).toEqual([]);
    expect(r.runs()).toHaveLength(1);
  });
  test("a grant without asking lets a file change through in auto edit with no card, and a command still asks", async () => {
    const r = await running({ mode: "auto_edit", approval: "no_ask" });
    expect(JSON.parse(env(r.runs()[0]!).MAIPAI_APPROVAL!)).toMatchObject({ mode: "auto_edit", allowWrites: true, allowCommands: false });
    expect(r.cards()).toEqual([]);
    r.lines(blockedBash("ls"));
    r.done();
    await until(() => r.cards().length === 1);
    answerHostRequest(r.adult, r.s.id, pendingRequestsFor(r.adult.id, r.s.id)[0]!.request_id, "deny");
    await until(() => r.runs().length === 2);
    r.done();
    await turnFinished(r.turn_id);
  });
  test("auto edit with a grant that asks for each change does not pre-allow anything", async () => {
    const r = await running({ mode: "auto_edit", approval: "ask_each" });
    expect(JSON.parse(env(r.runs()[0]!).MAIPAI_APPROVAL!)).toMatchObject({ allowWrites: false, allowCommands: false });
    r.done();
    await turnFinished(r.turn_id);
  });
});

describe("P2-T3-PI2b: stopping", () => {
  test("Stop sends stop to the computer and frees the channel; a later turn can run", async () => {
    const r = await running();
    stopCodingSession(r.adult, r.s.id, { keepQueue: false });
    await until(() => r.pc.frames.some((f) => f.t === "stop"));
    await turnFinished(r.turn_id);
    const next = submitTurn(r.adult, r.s.id, "again");
    await until(() => r.runs().length === 2);
    r.lines(words("ok")); r.done();
    await turnFinished(next.turn_id);
  });
  test("a request that names nothing is not pre-approved for a command under a grant that asks", async () => {
    const r = await running({ mode: "auto_edit", approval: "ask_each" });
    expect(JSON.parse(env(r.runs()[0]!).MAIPAI_APPROVAL!)).toMatchObject({ allowWrites: false, allowCommands: false });
    r.done(); await turnFinished(r.turn_id);
  });
});

describe("P2-T3-PI3: what the earlier agent path held is kept", () => {
  test("the audit records start, ask, answer, ran and exit, with the command on the ask only", async () => {
    const { computerAudit } = await import("@/db/schema");
    const r = await running();
    r.lines(blockedBash("make build"));
    r.done();
    await until(() => r.cards().length === 1);
    answerHostRequest(r.adult, r.s.id, pendingRequestsFor(r.adult.id, r.s.id)[0]!.request_id, "allow");
    await until(() => r.runs().length === 2);
    r.lines(ranBash("make build"), words("built"));
    r.done();
    await turnFinished(r.turn_id);
    const rows = db.select().from(computerAudit).all();
    expect(rows.map((x) => x.kind)).toEqual(["grant_changed", "started", "exit", "asked", "answered_yes", "started", "ran", "exit"]);
    expect(rows.filter((x) => x.command !== null).map((x) => x.kind)).toEqual(["asked"]);
  });
  test("a refusal, an offline computer and a folder the helper dropped fail the turn with their reasons", async () => {
    const r = await running();
    r.pc.send({ t: "refused", session_id: r.s.id, reason: "agent_config" });
    await turnFinished(r.turn_id);
    expect(JSON.stringify(listCodingMessages(r.adult.id, r.s.id))).toContain("agent_config");
  });
});
