// PC-GRANTS-01 slice 1 (docs/plans/computer-grants-2026-12-16.md): default none, an admin grants, the computer's ceiling and offer list clip it, a
// minor needs an adult's allow, and taking it away ends the work. Risky surface: who may drive an agent on a computer.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { createHash } from "node:crypto";
import { websocket } from "hono/bun";
import { app } from "@/app";
import { db } from "@/db";
import { computerAccess, computerAudit, people, sessions, settingsChanges } from "@/db/schema";
import { AUDIT_DAYS, eraseComputerAudit, pruneComputerAudit, recordComputerAudit } from "@/lib/computerAudit";
import { __resetComputersForTests, computerById, createPairingCode, listOwnComputers, pairComputer } from "@/lib/codingComputers";
import { createComputerCodingAgent } from "@/lib/codingComputerAgent";
import { accessFor, grantAccess, liveGrants } from "@/lib/computerAccess";
import { createCodingSession } from "@/lib/codingSessions";
import { __setComputerAskTimeoutForTests, answerHostRequest, listAllowances, pendingRequestsFor } from "@/lib/codingBridge";
import { listCodingMessages } from "@/lib/codingTranscript";
import { setCodingRuntime, submitTurn, turnFinished } from "@/lib/codingTurns";
import { mintSessionKeyFor } from "@/lib/codingRuntime";
import { createGrant } from "@/lib/grants";
import { writeLayerRow } from "@/lib/settings";
import { __resetRateLimiterForTests } from "@/lib/rateLimiter";
import { fakeAgent, fakeSandbox } from "./codingFakes";
import { WHOLE_MACHINE } from "@/lib/wholeMachine";
import { input, owner, person, startRig } from "./codingRig";
import type { PersonRow } from "@/types";

let rig: ReturnType<typeof startRig>; let home: ReturnType<typeof Bun.serve> | null = null;
let sockets: WebSocket[] = [];
beforeEach(() => {
  rig = startRig(); __resetComputersForTests(); __resetRateLimiterForTests();
  setCodingRuntime({ agent: fakeAgent().agent, sandbox: fakeSandbox().sandbox, computerAgent: createComputerCodingAgent(async (who) => mintSessionKeyFor(who)) });
});
afterEach(() => { for (const s of sockets.splice(0)) s.close(); home?.stop(true); home = null; __resetComputersForTests(); rig.restore(); });

const until = async (check: () => unknown, ms = 2000) => { const end = Date.now() + ms; while (!check()) { if (Date.now() > end) throw new Error("timed out"); await Bun.sleep(5); } };
const cookieFor = (personId: string) => { const token = `t-${crypto.randomUUID()}`; db.insert(sessions).values({ id: token, personId, tokenHash: createHash("sha256").update(token).digest("hex"), createdAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 3_600_000).toISOString() }).run(); return `session=${token}`; };
const call = (who: PersonRow, method: string, path: string, body?: unknown) => app.request(`https://localhost${path}`, { method, headers: { host: "localhost", cookie: cookieFor(who.id), "content-type": "application/json" }, ...(body ? { body: JSON.stringify(body) } : {}) }, { server: { requestIP: () => ({ address: "127.0.0.1", family: "IPv4", port: 1 }) } });

async function computer(boss: PersonRow, hello: Record<string, unknown> = {}) {
  const { computer_id: id, key } = pairComputer({ code: createPairingCode(boss).code, name: "Studio", platform: "macos" })!;
  home ??= Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: (req, server) => app.fetch(req, server), websocket });
  const ws = new WebSocket(`ws://127.0.0.1:${home.port}/api/code/computers/channel`, { headers: { "x-api-key": key } } as never);
  sockets.push(ws);
  const frames: Array<Record<string, unknown>> = [];
  ws.onmessage = (m) => frames.push(JSON.parse(String(m.data)));
  await new Promise<void>((resolve, reject) => { ws.onopen = () => resolve(); ws.onerror = () => reject(new Error("refused")); });
  ws.send(JSON.stringify({ t: "hello", protocol: 2, folders: ["site", "docs"], ...hello }));
  await until(() => computerById(id)!.offeredFolders?.length);
  return { id, frames, row: () => computerById(id)!, send: (frame: object) => ws.send(JSON.stringify(frame)) };
}
const start = (who: PersonRow, id: string, folder = "site") => createCodingSession(who, input({ environment_id: `computer:${id}`, folder }));

describe("default none", () => {
  test("an adult with no grant sees no computer and cannot start a session", async () => {
    const boss = owner(); const adult = person(); const pc = await computer(boss);
    expect(listOwnComputers(adult.id)).toEqual([]);
    expect(() => start(adult, pc.id)).toThrow(/no access/);
    // Not even the admin who paired it.
    expect(() => start(boss, pc.id)).toThrow(/no access/);
    grantAccess(boss, pc.row(), { person_id: adult.id, level: "folders", folders: ["site"] });
    expect(listOwnComputers(adult.id)).toMatchObject([{ id: pc.id, folders: ["site"], level: "folders" }]);
    expect(() => start(adult, pc.id, "docs")).toThrow();
    expect(start(adult, pc.id).id).toBeTruthy();
  });
  test("a non-admin gets 403 on every access route and nothing changes", async () => {
    const boss = owner(); const adult = person(); const pc = await computer(boss);
    const res = await call(adult, "POST", `/api/code/computers/${pc.id}/access`, { person_id: adult.id, level: "folders", folders: ["site"] });
    expect(res.status).toBe(403);
    expect((await call(adult, "POST", "/api/code/computers/pairing")).status).toBe(403);
    expect((await call(adult, "GET", `/api/code/computers/${pc.id}/access`)).status).toBe(403);
    expect(liveGrants(pc.id)).toEqual([]);
    expect(() => grantAccess(adult, pc.row(), { person_id: adult.id, level: "folders", folders: ["site"] })).toThrow(/owner or admin/);
  });
});

describe("the computer's own limits", () => {
  test("a grant over the ceiling is clipped, and a folder the computer does not offer is dropped", async () => {
    const boss = owner(); const adult = person(); const pc = await computer(boss, { ceiling: "look" });
    const res = await call(boss, "POST", `/api/code/computers/${pc.id}/access`, { person_id: adult.id, level: "machine" });
    expect(res.status).toBe(400); // nothing left to clip to: look needs a folder
    const ok = await call(boss, "POST", `/api/code/computers/${pc.id}/access`, { person_id: adult.id, level: "folders", folders: ["site", "secrets"] });
    expect(ok.status).toBe(201);
    expect(await ok.json()).toMatchObject({ level: "look", folders: ["site"], approval: "ask_each" });
    expect(db.select().from(settingsChanges).all().map((r) => [r.key, r.scope, r.actorRole])).toContainEqual(["code.computer_access", "person", "owner"]);
  });
  test.skipIf(!WHOLE_MACHINE)("a ceiling lowered later clips a grant already given", async () => {
    const boss = owner(); const adult = person(); const pc = await computer(boss, { ceiling: "machine" });
    grantAccess(boss, pc.row(), { person_id: adult.id, level: "machine" });
    expect(accessFor(adult.id, pc.row())!.level).toBe("machine");
    pc.send({ t: "hello", protocol: 2, folders: ["site"], ceiling: "look" });
    await until(() => pc.row().ceiling === "look");
    // A whole-machine grant names no folder, so clipped it reaches none.
    expect(accessFor(adult.id, pc.row())).toMatchObject({ level: "look", folders: [] });
  });
});

describe.skipIf(!WHOLE_MACHINE)("whole machine always asks", () => {
  test("nobody, admin or owner, can set no_ask for machine, and a row that says so still asks", async () => {
    const boss = owner(); const adult = person(); const pc = await computer(boss, { ceiling: "machine" });
    for (const person_id of [adult.id, boss.id]) {
      const res = await call(boss, "POST", `/api/code/computers/${pc.id}/access`, { person_id, level: "machine", approval: "no_ask" });
      expect(res.status).toBe(400);
    }
    expect(liveGrants(pc.id)).toEqual([]);
    const row = grantAccess(boss, pc.row(), { person_id: adult.id, level: "machine" });
    db.update(computerAccess).set({ approval: "no_ask" }).where(eq(computerAccess.id, row.id)).run();
    expect(accessFor(adult.id, pc.row())!.approval).toBe("ask_each");
  });
});

describe.skipIf(WHOLE_MACHINE)("whole machine is held off", () => {
  test("nobody can create or change a grant to it, admin and owner included", async () => {
    const boss = owner(); const adult = person(); const pc = await computer(boss, { ceiling: "machine" });
    const give = (person_id: string, level: string) => call(boss, "POST", `/api/code/computers/${pc.id}/access`, { person_id, level, folders: ["site"] });
    for (const id of [adult.id, boss.id]) expect((await give(id, "machine")).status).toBe(400);
    expect(liveGrants(pc.id)).toEqual([]);
    expect((await give(adult.id, "folders")).status).toBe(201);
    const refused = await give(adult.id, "machine");
    expect(refused.status).toBe(400);
    expect(((await refused.json()) as { error: string }).error).toContain("turned off for now");
    expect(liveGrants(pc.id).map((g) => g.level)).toEqual(["folders"]);
  });
  test("a stored grant for it is no access, and no session starts", async () => {
    const boss = owner(); const adult = person(); const pc = await computer(boss, { ceiling: "machine" });
    const row = grantAccess(boss, pc.row(), { person_id: adult.id, level: "folders", folders: ["site"] });
    db.update(computerAccess).set({ level: "machine" }).where(eq(computerAccess.id, row.id)).run();
    expect(accessFor(adult.id, pc.row())).toBeNull();
    expect(() => start(adult, pc.id)).toThrow();
  });
  test("a session running under a grant that reads as whole machine is stopped within 5 seconds", async () => {
    const boss = owner(); const adult = person(); const pc = await computer(boss);
    const row = grantAccess(boss, pc.row(), { person_id: adult.id, level: "folders", folders: ["site"] });
    const s = start(adult, pc.id);
    const { turn_id } = submitTurn(adult, s.id, "go");
    await until(() => pc.frames.some((f) => f.t === "run"));
    db.update(computerAccess).set({ level: "machine" }).where(eq(computerAccess.id, row.id)).run();
    await until(() => pc.frames.some((f) => f.t === "stop" && f.session_id === s.id), 5000);
    await turnFinished(turn_id);
  }, 10_000);
});

describe("minors pass the gates that were already there", () => {
  test("a child without an adult's allow is refused a grant; with one it is accepted, and losing it ends the access", async () => {
    const boss = owner(); const child = person("child"); const pc = await computer(boss);
    const give = () => grantAccess(boss, pc.row(), { person_id: child.id, level: "folders", folders: ["site"] });
    expect(give).toThrow(/may not work on a computer/);
    writeLayerRow(child.id, "coding.person.api_keys", "true");
    expect(give).toThrow(/may not work on a computer/);
    expect(createGrant({ id: boss.id, role: "owner" }, { person: child.id, action: "use:code", effect: "allow" }).ok).toBe(true);
    give();
    expect(accessFor(child.id, pc.row())).not.toBeNull();
    db.update(people).set({ enabled: false }).where(eq(people.id, boss.id)).run();
    expect(accessFor(child.id, pc.row())).toBeNull();
  });
  test("desktop control stays off on a computer that a minor was given", async () => {
    const boss = owner(); const teen = person("teen"); const pc = await computer(boss);
    writeLayerRow(teen.id, "coding.person.api_keys", "true");
    createGrant({ id: boss.id, role: "owner" }, { person: teen.id, action: "use:code", effect: "allow" });
    grantAccess(boss, pc.row(), { person_id: teen.id, level: "folders", folders: ["site"] });
    // The helper key is shown once at pairing, so ask through a second computer of the same shape.
    const code = createPairingCode(boss).code;
    const two = pairComputer({ code, name: "Kid", platform: "macos" })!;
    const desktop = (key: string) => app.request("https://localhost/api/code/computers/desktop", { headers: { host: "localhost", "x-api-key": key } }, { server: { requestIP: () => ({ address: "127.0.0.1", family: "IPv4", port: 1 }) } });
    expect((await desktop(two.key)).status).toBe(200);
    db.update(computerAccess).set({ computerId: two.computer_id }).run();
    expect((await desktop(two.key)).status).toBe(403);
  });
});

describe("taking it away ends the work", () => {
  async function running() {
    const boss = owner(); const adult = person(); const pc = await computer(boss);
    const grant = grantAccess(boss, pc.row(), { person_id: adult.id, level: "folders", folders: ["site"] });
    const s = start(adult, pc.id);
    const { turn_id } = submitTurn(adult, s.id, "go");
    await until(() => pc.frames.some((f) => f.t === "run"));
    return { boss, adult, pc, grant, s, turn_id };
  }
  test("the run frame carries the level and, on the hub's own computer, what stays off limits", async () => {
    const { pc } = await running();
    expect(pc.frames[0]).toMatchObject({ t: "run", level: "folders", hub_data: false });
    expect((pc.frames[0]!.protected as string[]).length).toBeGreaterThan(0);
  });
  test("an admin revoking mid-session stops it at once", async () => {
    const { boss, pc, grant, s, turn_id } = await running();
    const began = Date.now();
    expect((await call(boss, "DELETE", `/api/code/computers/${pc.id}/access/${grant.id}`)).status).toBe(200);
    await turnFinished(turn_id);
    await until(() => pc.frames.some((f) => f.t === "stop" && f.session_id === s.id));
    expect(Date.now() - began).toBeLessThan(5000);
  });
  test("an admin stops every session on a computer at once; anyone else is refused", async () => {
    const { boss, adult, pc, s, turn_id } = await running();
    expect((await call(adult, "POST", `/api/code/computers/${pc.id}/stop`)).status).toBe(403);
    const answer = await call(boss, "POST", `/api/code/computers/${pc.id}/stop`);
    expect(await answer.json()).toEqual({ stopped: 1 });
    await turnFinished(turn_id);
    await until(() => pc.frames.some((f) => f.t === "stop" && f.session_id === s.id));
  });
  test("an admin still sees what a computer offers while it is off", async () => {
    const boss = owner(); const pc = await computer(boss);
    for (const socket of sockets) socket.close();
    let row: { online: boolean; folders: string[] } | undefined;
    for (let i = 0; i < 200; i++) { row = ((await (await call(boss, "GET", "/api/code/computers")).json()) as { id: string; online: boolean; folders: string[] }[]).find((c) => c.id === pc.id); if (!row!.online) break; await Bun.sleep(10); }
    expect(row).toMatchObject({ online: false, folders: ["site", "docs"] });
  });
  test("a Linux computer can pair", () => {
    expect(pairComputer({ code: createPairingCode(owner()).code, name: "Box", platform: "linux" })).not.toBeNull();
  });
  test("access lost any other way ends it on the channel's next check, within 5 seconds", async () => {
    const { pc, grant, s, turn_id } = await running();
    db.update(computerAccess).set({ validTo: new Date(Date.now() - 1000).toISOString() }).where(eq(computerAccess.id, grant.id)).run();
    const began = Date.now();
    await until(() => pc.frames.some((f) => f.t === "stop" && f.session_id === s.id), 5000);
    await turnFinished(turn_id);
    expect(Date.now() - began).toBeLessThan(5000);
  }, 10_000);
});

describe("per-command cards (slice 2)", () => {
  afterEach(() => __setComputerAskTimeoutForTests(null));
  const blocked = (command: string) => JSON.stringify({ type: "tool_execution_end", toolCallId: "t1", toolName: "bash", args: { command }, isError: true, result: { content: [{ type: "text", text: `MAIPAI_NEEDS_APPROVAL ${JSON.stringify({ tool: "bash", command })}` }] } });
  const said = (text: string) => JSON.stringify({ type: "message_update", assistantMessageEvent: { type: "text_delta", delta: text } });
  async function running(mode: "ask" | "auto_edit" | "plan" = "auto_edit", approval: "ask_each" | "no_ask" = "ask_each") {
    const boss = owner(); const adult = person(); const pc = await computer(boss);
    setCodingRuntime({ agent: fakeAgent().agent, sandbox: fakeSandbox().sandbox, computerAgent: createComputerCodingAgent(async (who) => mintSessionKeyFor(who)) });
    grantAccess(boss, pc.row(), { person_id: adult.id, level: "folders", folders: ["site"], approval });
    const s = createCodingSession(adult, { ...input({ environment_id: `computer:${pc.id}`, folder: "site" }), mode, ...(mode === "auto_edit" ? { confirm: "allow" as const } : {}) });
    const { turn_id } = submitTurn(adult, s.id, "go");
    await until(() => pc.frames.some((f) => f.t === "run"));
    const rounds = () => pc.frames.filter((f) => f.t === "run").length;
    // Pi cannot ask mid-run: a blocked command ends the round, Home asks, and the next round carries the one grant (or a decline).
    const ask = (command: string) => { pc.send({ t: "event", session_id: s.id, line: blocked(command) }); pc.send({ t: "done", session_id: s.id, exit: 0 }); };
    // A round that carries one more grant than the last one is a yes (the grant is the once); one that carries none more is a no.
    const answers = () => { let before = 0; return pc.frames.filter((f) => f.t === "run").slice(1).map((f, i) => { const n = (JSON.parse((f.env as Record<string, string>).MAIPAI_APPROVAL!).grants as unknown[]).length; const out = `${i + 1} ${n > before ? "once" : "reject"}`; before = n; return out; }); };
    const cards = () => listCodingMessages(adult.id, s.id).flatMap((m) => m.parts).filter((p) => p.type === "approval");
    const finish = async () => { pc.send({ t: "event", session_id: s.id, line: said("ok") }); pc.send({ t: "done", session_id: s.id, exit: 0 }); await turnFinished(turn_id); };
    return { boss, adult, pc, s, ask, answers, cards, finish, rounds };
  }
  test("a command gives a card with the computer, level, folder and whole command; a yes is once and nothing is remembered", async () => {
    const r = await running();
    r.ask("rm -rf build && make");
    await until(() => r.cards().length === 1);
    expect(r.cards()[0]).toMatchObject({ detail: "rm -rf build && make", where: { computer: "Studio", level: "folders", folder: "site" } });
    expect(r.cards()[0]).not.toHaveProperty("session_scope");
    answerHostRequest(r.adult, r.s.id, pendingRequestsFor(r.adult.id, r.s.id)[0]!.request_id, "allow", "session");
    await until(() => r.rounds() === 2);
    expect(r.answers()).toEqual(["1 once"]);
    // The next command is asked on its own; the first grant was for that one command.
    r.ask("rm -rf build");
    await until(() => r.cards().length === 2);
    expect(listAllowances(r.s.id)).toEqual([]);
    answerHostRequest(r.adult, r.s.id, pendingRequestsFor(r.adult.id, r.s.id)[0]!.request_id, "deny");
    await until(() => r.rounds() === 3);
    expect(r.answers()).toEqual(["1 once", "2 reject"]);
    await r.finish();
  });
  test("only the session's own person answers, and a frame cannot answer for them", async () => {
    const r = await running();
    r.ask("ls");
    await until(() => r.cards().length === 1);
    const [held] = pendingRequestsFor(r.adult.id, r.s.id);
    expect(() => answerHostRequest(r.boss, r.s.id, held!.request_id, "allow")).toThrow();
    // The retired answer frame does nothing.
    r.pc.send({ t: "answer", session_id: r.s.id, ask_id: "per_1", reply: "once" });
    await Bun.sleep(100);
    expect(r.rounds()).toBe(1);
    answerHostRequest(r.adult, r.s.id, held!.request_id, "deny");
    await until(() => r.rounds() === 2);
    await r.finish();
  });
  test("silence rejects", async () => {
    __setComputerAskTimeoutForTests(100);
    const r = await running();
    r.ask("ls");
    await until(() => r.rounds() === 2);
    expect(r.answers()).toEqual(["1 reject"]);
    await r.finish();
  });
  test("a grant that was taken away voids its open cards", async () => {
    const r = await running();
    r.ask("ls");
    await until(() => r.cards().length === 1);
    expect((await call(r.boss, "DELETE", `/api/code/computers/${r.pc.id}/access/${liveGrants(r.pc.id)[0]!.id}`)).status).toBe(200);
    expect(pendingRequestsFor(r.adult.id, r.s.id)).toEqual([]);
    await Bun.sleep(100);
    expect(r.answers().filter((a) => a.endsWith("once"))).toEqual([]);
  });
  test("a grant without asking changes files in auto edit with no card; a command still asks, as a computer's folder is outside content", async () => {
    const free = await running("auto_edit", "no_ask");
    expect(JSON.parse((free.pc.frames.find((f) => f.t === "run")!.env as Record<string, string>).MAIPAI_APPROVAL!)).toMatchObject({ allowWrites: true, allowCommands: false });
    expect(free.cards()).toEqual([]);
    free.ask("ls");
    await until(() => free.cards().length === 1);
    answerHostRequest(free.adult, free.s.id, pendingRequestsFor(free.adult.id, free.s.id)[0]!.request_id, "deny");
    await until(() => free.rounds() === 2);
    await free.finish();
  });
  test("a grant without asking still asks in ask mode", async () => {
    const asking = await running("ask", "no_ask");
    asking.ask("ls");
    await until(() => asking.cards().length === 1);
    answerHostRequest(asking.adult, asking.s.id, pendingRequestsFor(asking.adult.id, asking.s.id)[0]!.request_id, "deny");
    await until(() => asking.rounds() === 2);
    await asking.finish();
  });
  test("plan never runs anything", async () => {
    const plan = await running("plan", "no_ask");
    plan.ask("ls");
    await Bun.sleep(150);
    expect([plan.rounds(), plan.cards()]).toEqual([1, []]);
  });
});

describe("the audit (slice 3)", () => {
  const rows = () => db.select().from(computerAudit).all();
  async function ran() {
    const boss = owner(); const adult = person(); const pc = await computer(boss);
    grantAccess(boss, pc.row(), { person_id: adult.id, level: "folders", folders: ["site"] });
    const s = createCodingSession(adult, { ...input({ environment_id: `computer:${pc.id}`, folder: "site", title: "Secret surprise title" }), mode: "auto_edit", confirm: "allow" });
    const { turn_id } = submitTurn(adult, s.id, "go");
    await until(() => pc.frames.some((f) => f.t === "run"));
    const command = "make build TOKEN=ghp_abcdefghijklmnopqrstuvwxyz0123456789";
    pc.send({ t: "event", session_id: s.id, line: JSON.stringify({ type: "tool_execution_end", toolCallId: "t1", toolName: "bash", args: { command }, isError: true, result: { content: [{ type: "text", text: `MAIPAI_NEEDS_APPROVAL ${JSON.stringify({ tool: "bash", command })}` }] } }) });
    pc.send({ t: "done", session_id: s.id, exit: 0 });
    await until(() => pendingRequestsFor(adult.id, s.id).length);
    const view = await (await call(boss, "GET", "/api/code/computers/audit/all")).json() as { running: unknown[]; audit: unknown[] };
    answerHostRequest(adult, s.id, pendingRequestsFor(adult.id, s.id)[0]!.request_id, "allow");
    await until(() => pc.frames.filter((f) => f.t === "run").length === 2);
    pc.send({ t: "event", session_id: s.id, line: JSON.stringify({ type: "tool_execution_end", toolCallId: "t2", toolName: "bash", args: { command: "make build" }, result: { content: [{ type: "text", text: "ok" }], details: { exitCode: 0 } } }) });
    pc.send({ t: "event", session_id: s.id, line: JSON.stringify({ type: "message_update", assistantMessageEvent: { type: "text_delta", delta: "built" } }) });
    pc.send({ t: "done", session_id: s.id, exit: 0 });
    await turnFinished(turn_id);
    return { boss, adult, pc, s, view };
  }
  test("the hub writes a row for each decision, with command text on the ask only and credentials removed", async () => {
    await ran();
    expect(rows().map((r) => r.kind)).toEqual(["grant_changed", "started", "exit", "asked", "answered_yes", "started", "ran", "exit"]);
    expect(rows().filter((r) => r.command !== null).map((r) => r.kind)).toEqual(["asked"]);
    expect(JSON.stringify(rows())).not.toContain("ghp_abcdefgh");
  });
  test("UPDATE and DELETE fail; the retention job and a person's erasure still work", async () => {
    const { adult, pc } = await ran();
    expect(() => db.update(computerAudit).set({ command: "nothing happened" }).run()).toThrow(/append-only/);
    expect(() => db.delete(computerAudit).run()).toThrow(/append-only/);
    pruneComputerAudit();
    expect(rows().length).toBeGreaterThan(0);
    pruneComputerAudit(new Date(Date.now() + (AUDIT_DAYS + 1) * 86_400_000));
    expect(rows()).toEqual([]);
    recordComputerAudit({ computerId: pc.id, personId: adult.id, kind: "started" });
    eraseComputerAudit(adult.id);
    expect(rows()).toEqual([]);
    expect(() => { recordComputerAudit({ computerId: pc.id, personId: adult.id, kind: "started" }); db.delete(computerAudit).run(); }).toThrow(/append-only/);
  });
  test("an audit frame from a computer writes nothing", async () => {
    const boss = owner(); const pc = await computer(boss);
    pc.send({ t: "audit", session_id: "x", kind: "answered_yes", command: "forged" });
    pc.send({ t: "hello", protocol: 2, folders: ["marker"] });
    await until(() => pc.row().offeredFolders?.includes("marker"));
    expect(rows()).toEqual([]);
  });
  test("an admin sees person, level and command text and nothing else of the session; anyone else sees only their own", async () => {
    const { boss, adult, view } = await ran();
    expect(view.running).toMatchObject([{ person_id: adult.id, level: "folders", computer: "Studio" }]);
    expect(Object.keys(view.running[0] as object).sort()).toEqual(["computer", "computer_id", "level", "person", "person_id"]);
    expect(JSON.stringify(view)).toContain("make build");
    expect(JSON.stringify(view)).not.toContain("Secret surprise title");
    expect(JSON.stringify(view)).not.toContain("site");
    const other = person();
    expect((await call(other, "GET", "/api/code/computers/audit/all")).status).toBe(403);
    expect(await (await call(other, "GET", "/api/code/computers/audit")).json()).toEqual([]);
    const own = await (await call(adult, "GET", "/api/code/computers/audit")).json() as { kind: string }[];
    expect(own.map((r) => r.kind).sort()).toEqual(["answered_yes", "asked", "exit", "exit", "grant_changed", "ran", "started", "started"]);
    expect(await (await call(boss, "GET", "/api/code/computers/audit")).json()).toEqual([]);
  });
});
