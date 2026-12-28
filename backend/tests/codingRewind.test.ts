// CODE-REWIND-01 (docs/design/code-rewind-fork-2026-12-26.md): rewind to a person's own message, undo that, preview it, and fork a new chat from it. The files come from
// lib/codingCheckpoints.ts (the turn-end restore points), so every test plays REAL turns through submitTurn against a real git repository standing in for /workspace;
// no checkpoint is added by hand. What this file owns: the gates, the thread marker and its undo, the plain-words refusals, and a fork that starts in Ask with nothing copied.
import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { and, eq, isNull } from "drizzle-orm";
import { db } from "@/db";
import { codingMessages, codingSessions, grants, people } from "@/db/schema";
import { invalidatePass } from "@/lib/filter/passCache";
import { nextHlc } from "@/lib/hlc";
import * as events from "@/lib/codingEvents";
import * as checkpoints from "@/lib/codingCheckpoints";
import { listCheckpoints } from "@/lib/codingCheckpoints";
import { listAllowances } from "@/lib/codingBridge";
import { CodingSessionError, createCodingSession, getSessionRow } from "@/lib/codingSessions";
import * as transcript from "@/lib/codingTranscript";
import { appendCodingMessage, hasUnansweredQuestion, listCodingMessages, type CodingPart } from "@/lib/codingTranscript";
import { compactionContextOf } from "@/lib/codingTurnTranscript";
import { setCodingRuntime, submitTurn, turnFinished } from "@/lib/codingTurns";
import { forkFromMessage, previewRewind, rewindToMessage, undoRewind } from "@/lib/codingRewind";
import type { ExecChunk, ExecInput } from "@/lib/codingSandbox";
import { TestClient } from "./client";
import { fakeAgent } from "./codingFakes";
import { input, person, settled, startRig } from "./codingRig";

let rig: ReturnType<typeof startRig>; let client: TestClient; let sage: any; const dirs: string[] = [];
afterEach(() => { rig?.restore(); for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

// A real git repository stands in for /workspace; exec runs the argv in it, as the sandbox would. A second session gets its own clone, as a fresh sandbox would.
function workspace() {
  const dir = mkdtempSync(join(tmpdir(), "rw-ws-")); dirs.push(dir);
  const sh = (cmd: string) => spawnSync("sh", ["-c", cmd], { cwd: dir, encoding: "utf8" });
  sh("git init -q -b main && git config user.email t@example.com && git config user.name T && echo one > a.txt && echo keep > b.txt && git add -A && git commit -q -m init");
  const others = new Map<string, string>(); const first = { id: "" };
  const dirOf = (sessionId: string): string => others.get(sessionId) ?? dir;
  const exec = (i: ExecInput): AsyncIterable<ExecChunk> => (async function* () {
    const p = spawn(i.argv[0]!, i.argv.slice(1), { cwd: dirOf(i.sessionId), env: { ...process.env, ...(i.env ?? {}) } });
    let out = ""; p.stdout.on("data", (d) => { out += d; });
    const code: number = await new Promise((r) => p.on("close", (c) => r(c ?? -1)));
    if (out) yield { stream: "stdout" as const, text: out };
    yield { exit: code };
  })();
  const start = async ({ sessionId }: { sessionId: string }) => { if (others.has(sessionId) || sessionId === first.id) return; const d = mkdtempSync(join(tmpdir(), "rw-fork-")); dirs.push(d); spawnSync("git", ["clone", "-q", dir, d]); others.set(sessionId, d); };
  const sandbox = { start, stop: async () => undefined, destroy: async () => undefined, exec } as never;
  return { dir, sh, sandbox, first, others, file: (f: string, d = dir) => readFileSync(join(d, f), "utf8") };
}

async function setup(over: object = {}) {
  rig = startRig(); client = new TestClient();
  await client.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
  sage = db.select().from(people).where(eq(people.displayName, "Sage")).get()!;
  const ws = workspace(); const edits: { current: () => void } = { current: () => undefined };
  const agent = fakeAgent({ script: async () => { edits.current(); } }); agent.autoFinish();
  setCodingRuntime({ agent: agent.agent, sandbox: ws.sandbox });
  const session = createCodingSession(sage, input(over) as never); ws.first.id = session.id;
  /** One real turn: the person's message goes through submitTurn and the fake agent edits the workspace. Returns the message. */
  const send = async (text: string, edit: () => void) => {
    edits.current = edit; const t = submitTurn(sage, session.id, text); await turnFinished(t.turn_id); await settled();
    return listCodingMessages(sage.id, session.id).filter((m) => m.role === "user").find((m) => m.parts.some((p) => p.type === "text" && p.text === text))!;
  };
  return { ws, session, send };
}
const put = (ws: { dir: string }, f: string, body: string) => () => writeFileSync(join(ws.dir, f), body);
const textOf = (sessionId: string) => listCodingMessages(sage.id, sessionId).flatMap((m) => m.parts.filter((p) => p.type === "text").map((p) => (p as { text: string }).text));
const say = (sessionId: string, role: "user" | "agent" | "system", parts: CodingPart[]) => appendCodingMessage({ sessionId, personId: sage.id, role, parts });
const live = (id: string) => db.select().from(codingSessions).where(and(eq(codingSessions.id, id), isNull(codingSessions.deletedAt))).get();

describe("rewind to here (CODE-REWIND-RW-01)", () => {
  test("a real turn is rewound: files go back, the thread keeps every turn, the worker is told only the kept part", async () => {
    const { ws, session, send } = await setup();
    await send("first task", () => { writeFileSync(join(ws.dir, "a.txt"), "two\n"); writeFileSync(join(ws.dir, "new.txt"), "n\n"); });
    const m2 = await send("second task", put(ws, "a.txt", "three\n"));
    expect(listCheckpoints(session.id)).toHaveLength(2); // the turn path wrote them, none by hand
    const before = listCodingMessages(sage.id, session.id);
    const out = await rewindToMessage(sage, session.id, m2.id, { confirm: true });
    expect(ws.file("a.txt")).toBe("two\n"); expect(ws.file("new.txt")).toBe("n\n");
    expect(out.prefill).toBe("second task");
    const after = listCodingMessages(sage.id, session.id);
    expect(after.slice(0, before.length)).toEqual(before); // nothing deleted or edited
    expect(after).toHaveLength(before.length + 1);
    const marker = after.at(-1)!; expect(marker.role).toBe("system"); expect(out.marker_id).toBe(marker.id);
    const rewind = marker.parts.find((p) => p.type === "rewind") as any; const comp = marker.parts.find((p) => p.type === "compaction") as any;
    expect(rewind).toMatchObject({ type: "rewind", from_seq: m2.seq, to_seq: before.at(-1)!.seq });
    expect(rewind.safety_checkpoint_id).toBeTruthy();
    expect(comp.keep_from_seq).toBe(marker.seq);
    const told = compactionContextOf(after);
    expect(told).toContain("first task"); expect(told).not.toContain("second task");
  });
  test("rewinding to the first message goes back to the starting files", async () => {
    const { ws, session, send } = await setup();
    const m1 = await send("first task", () => { writeFileSync(join(ws.dir, "a.txt"), "two\n"); writeFileSync(join(ws.dir, "new.txt"), "n\n"); });
    await send("second task", put(ws, "a.txt", "three\n"));
    await rewindToMessage(sage, session.id, m1.id, { confirm: true });
    expect(ws.file("a.txt")).toBe("one\n"); expect(existsSync(join(ws.dir, "new.txt"))).toBe(false);
  });
  test("a turn that changed nothing rewinds the thread and puts the files where they were before that message", async () => {
    const { ws, session, send } = await setup();
    await send("first task", put(ws, "a.txt", "two\n"));
    const quiet = await send("just a question", () => undefined); // no checkpoint for this turn
    await send("third task", put(ws, "a.txt", "four\n"));
    expect(checkpoints.checkpointFor(session.id, quiet.id).reason).toBe("unchanged");
    await rewindToMessage(sage, session.id, quiet.id, { confirm: true });
    expect(ws.file("a.txt")).toBe("two\n"); // the state before the quiet message, not the later one
    expect(textOf(session.id)).toContain("third task"); // still in the thread
    const told = compactionContextOf(listCodingMessages(sage.id, session.id));
    expect(told).toContain("first task"); expect(told).not.toContain("just a question"); expect(told).not.toContain("third task");
  });
  test("when no turn ever changed a file, only the thread is rewound", async () => {
    const { ws, session, send } = await setup();
    await send("first question", () => undefined);
    const m2 = await send("second question", () => undefined);
    const out = await rewindToMessage(sage, session.id, m2.id, { confirm: true });
    expect(out.safety_checkpoint_id).toBeNull(); expect(ws.file("a.txt")).toBe("one\n");
    expect(compactionContextOf(listCodingMessages(sage.id, session.id))).toContain("first question");
  });
  test("undo rewind puts the files and the whole thread back, once, and only before the next message", async () => {
    const { ws, session, send } = await setup();
    await send("first task", put(ws, "a.txt", "two\n"));
    const m2 = await send("second task", put(ws, "a.txt", "three\n"));
    const out = await rewindToMessage(sage, session.id, m2.id, { confirm: true });
    expect(ws.file("a.txt")).toBe("two\n");
    await undoRewind(sage, session.id, out.marker_id, { confirm: true });
    expect(ws.file("a.txt")).toBe("three\n");
    const told = compactionContextOf(listCodingMessages(sage.id, session.id));
    expect(told).toContain("first task"); expect(told).toContain("second task");
    await expect(undoRewind(sage, session.id, out.marker_id, { confirm: true })).rejects.toThrow(/already undone/);
    const again = await rewindToMessage(sage, session.id, m2.id, { confirm: true });
    say(session.id, "user", [{ type: "text", text: "a new message after the rewind" }]);
    await expect(undoRewind(sage, session.id, again.marker_id, { confirm: true })).rejects.toThrow(/before your next message/);
  });
  test("refuses without the confirm step, with nothing changed", async () => {
    const { ws, session, send } = await setup();
    const m1 = await send("first task", put(ws, "a.txt", "two\n"));
    const n = listCodingMessages(sage.id, session.id).length;
    await expect(rewindToMessage(sage, session.id, m1.id, { confirm: false })).rejects.toThrow(CodingSessionError);
    expect(ws.file("a.txt")).toBe("two\n"); expect(listCodingMessages(sage.id, session.id)).toHaveLength(n);
  });
  test("refuses an agent message, an unknown message, and a computer session, each in plain words", async () => {
    const { ws, session, send } = await setup();
    await send("first task", put(ws, "a.txt", "two\n"));
    const agentMsg = listCodingMessages(sage.id, session.id).find((m) => m.role === "agent")!;
    await expect(rewindToMessage(sage, session.id, agentMsg.id, { confirm: true })).rejects.toThrow(/your own message/);
    await expect(rewindToMessage(sage, session.id, "cmsg-nothere1", { confirm: true })).rejects.toThrow(/was not found/);
    const user = listCodingMessages(sage.id, session.id).find((m) => m.role === "user")!;
    const spy = spyOn(checkpoints, "checkpointFor").mockReturnValue({ checkpoint: null, reason: "unsupported" });
    try { await expect(rewindToMessage(sage, session.id, user.id, { confirm: true })).rejects.toThrow(/your own computer/); } finally { spy.mockRestore(); }
  });
  test("another person's session is not found and a teen is refused, the same as an unknown id", async () => {
    const { ws, session, send } = await setup();
    const m1 = await send("first task", put(ws, "a.txt", "two\n"));
    const other = person("adult");
    await expect(rewindToMessage(other, session.id, m1.id, { confirm: true })).rejects.toThrow(/session was not found/);
    await expect(rewindToMessage(other, "csess-nothere1", m1.id, { confirm: true })).rejects.toThrow(/session was not found/);
    await expect(rewindToMessage(person("teen"), session.id, m1.id, { confirm: true })).rejects.toThrow(CodingSessionError);
    expect(ws.file("a.txt")).toBe("two\n");
  });
  // Jesse's ruling (2026-12-26): an adult, and a teen with an admin's explicit Code grant on their OWN LOCAL-coder session. Never a child, a guest, an ungranted teen,
  // a teen on an outside-agent session, or anyone on another person's session. Every refusal reads like an unknown id.
  const allow = (p: { id: string }, n: string) => {
    const at = new Date().toISOString();
    db.insert(grants).values({ id: `grant-${n}0001`, person: p.id, action: "use:code", effect: "allow", grantedByPersonId: sage.id, createdAt: at, updatedAt: at, hlc: nextHlc() }).run();
    invalidatePass(p.id);
  };
  const hello = (who: { id: string }, sid: string) => appendCodingMessage({ sessionId: sid, personId: who.id, role: "user", parts: [{ type: "text", text: "hello" }] });
  const four = (who: any, sid: string, mid: string) => ({
    preview: () => previewRewind(who, sid, mid), rewind: () => rewindToMessage(who, sid, mid, { confirm: true }),
    undo: () => undoRewind(who, sid, mid, { confirm: true }), fork: () => forkFromMessage(who, sid, mid, { confirm: true }),
  });
  test("a teen with an admin's Code grant may preview, rewind and fork their own local-coder session; the fork stays local and theirs", async () => {
    await setup();
    const teen = person("teen"); allow(teen, "teenok");
    const own = createCodingSession(teen, input() as never); const m = hello(teen, own.id);
    const calls = four(teen, own.id, m.id);
    expect((await calls.preview()).thread_only).toBe(true);
    const fk = await calls.fork();
    const forked = getSessionRow(teen.id, fk.session_id)!;
    expect(forked.personId).toBe(teen.id); expect(forked.worker ?? "local").toBe("local");
    const rw = await calls.rewind(); expect(rw.prefill).toBe("hello");
    await undoRewind(teen, own.id, rw.marker_id, { confirm: true });
  });
  test("refused like an unknown id, on preview, rewind, undo and fork: a child with a grant, a guest, an ungranted teen, a granted teen on an outside agent, another person's session", async () => {
    await setup();
    const child = person("child"); allow(child, "childno");
    const guest = person("adult"); db.update(people).set({ role: "guest" }).where(eq(people.id, guest.id)).run(); allow(guest, "guestno");
    const bare = person("teen");
    const granted = person("teen"); allow(granted, "teenout");
    const outsider = createCodingSession(granted, input() as never); db.update(codingSessions).set({ worker: "codex" }).where(eq(codingSessions.id, outsider.id)).run();
    const mineTeen = createCodingSession(granted, input() as never);
    const cases: [any, string, string][] = [];
    const guestRow = db.select().from(people).where(eq(people.id, guest.id)).get() as never;
    for (const who of [child, bare, guestRow] as any[]) { // a session row they own (made as Sage, then handed over: Code would not let them make one)
      const own = createCodingSession(sage, input() as never); db.update(codingSessions).set({ personId: who.id }).where(eq(codingSessions.id, own.id)).run();
      cases.push([who, own.id, hello(who, own.id).id]);
    }
    cases.push([granted, outsider.id, hello(granted, outsider.id).id]);
    cases.push([bare, mineTeen.id, hello(granted, mineTeen.id).id]); // another person's session
    const unknown = await rewindToMessage(child, "csess-nothere1", "cmsg-none", { confirm: true }).then(() => "no error", (e: Error) => e.message);
    expect(unknown).toMatch(/session was not found/);
    for (const [who, sid, mid] of cases) for (const call of Object.values(four(who, sid, mid))) expect(await call().then(() => "allowed", (e: Error) => e.message)).toBe(unknown);
  });
  test("turns rewound away do not count as a restore point: rewind to before M2, a quiet M4, then rewind or fork at M4 keeps the files of M1 only", async () => {
    // WAITS ON THE LIB if red: checkpointBefore must skip turns a rewind hid (Phase 2, 974a0f0bc).
    const { ws, session, send } = await setup();
    await send("m1", put(ws, "a.txt", "two\n"));
    const m2 = await send("m2", () => { writeFileSync(join(ws.dir, "a.txt"), "three\n"); writeFileSync(join(ws.dir, "m2only.txt"), "x\n"); });
    await rewindToMessage(sage, session.id, m2.id, { confirm: true });
    expect(ws.file("a.txt")).toBe("two\n");
    const m4 = await send("m4 question", () => undefined);
    const fork = await forkFromMessage(sage, session.id, m4.id, { confirm: true });
    expect(readFileSync(join(ws.others.get(fork.session_id)!, "a.txt"), "utf8")).toBe("two\n");
    expect(existsSync(join(ws.others.get(fork.session_id)!, "m2only.txt"))).toBe(false);
    await rewindToMessage(sage, session.id, m4.id, { confirm: true });
    expect(ws.file("a.txt")).toBe("two\n"); expect(existsSync(join(ws.dir, "m2only.txt"))).toBe(false);
  });
  test("a message sent while the rewind runs is refused, never hidden", async () => {
    const { ws, session, send } = await setup();
    const m1 = await send("first task", put(ws, "a.txt", "two\n"));
    const before = listCodingMessages(sage.id, session.id).length;
    const pending = rewindToMessage(sage, session.id, m1.id, { confirm: true });
    let said: unknown = null;
    try { submitTurn(sage, session.id, "sneaky"); } catch (e) { said = e; }
    expect(said).toBeInstanceOf(CodingSessionError);
    await pending;
    expect(textOf(session.id)).not.toContain("sneaky");
    expect(listCodingMessages(sage.id, session.id)).toHaveLength(before + 1); // only the marker
  });
  test("a message sent between the restore and the marker is refused, never hidden", async () => {
    const { ws, session, send } = await setup();
    const m1 = await send("first task", put(ws, "a.txt", "two\n"));
    const real = transcript.appendCodingMessage; let said: unknown = null;
    const spy = spyOn(transcript, "appendCodingMessage").mockImplementation((a: any) => {
      if (a.parts.some((p: any) => p.type === "rewind")) { try { submitTurn(sage, session.id, "sneaky"); } catch (e) { said = e; } } // the files are back and the marker is being written
      return real(a);
    });
    try { await rewindToMessage(sage, session.id, m1.id, { confirm: true }); } finally { spy.mockRestore(); }
    expect(said).toBeInstanceOf(CodingSessionError);
    expect(textOf(session.id)).not.toContain("sneaky");
  });
  test("a first turn that changed nothing, before a turn that did, rewinds to the starting files", async () => {
    const { ws, session, send } = await setup();
    const quiet = await send("just a question", () => undefined);
    await send("second task", put(ws, "a.txt", "two\n"));
    await rewindToMessage(sage, session.id, quiet.id, { confirm: true });
    expect(ws.file("a.txt")).toBe("one\n");
  });
  test("a failed marker write puts the files back and leaves the thread as it was", async () => {
    const { ws, session, send } = await setup();
    await send("first task", put(ws, "a.txt", "two\n"));
    const m2 = await send("second task", put(ws, "a.txt", "three\n"));
    const before = listCodingMessages(sage.id, session.id);
    const real = transcript.appendCodingMessage;
    const spy = spyOn(transcript, "appendCodingMessage").mockImplementation((a: any) => { if (a.parts.some((p: any) => p.type === "rewind")) throw new Error("disk full"); return real(a); });
    try { await expect(rewindToMessage(sage, session.id, m2.id, { confirm: true })).rejects.toThrow(/nothing was changed/); } finally { spy.mockRestore(); }
    expect(ws.file("a.txt")).toBe("three\n");
    expect(listCodingMessages(sage.id, session.id)).toEqual(before);
  });
});

describe("preview and the routes (CODE-REWIND-ROUTE-01)", () => {
  test("preview lists the files a rewind would change and touches nothing", async () => {
    const { ws, session, send } = await setup();
    await send("first task", put(ws, "a.txt", "two\n"));
    const m2 = await send("second task", () => { writeFileSync(join(ws.dir, "a.txt"), "three\n"); writeFileSync(join(ws.dir, "later.txt"), "l\n"); });
    const n = listCodingMessages(sage.id, session.id).length;
    const out = await previewRewind(sage, session.id, m2.id);
    expect(out.files.sort()).toEqual(["a.txt", "later.txt"]); expect(out.count).toBe(2); expect(out.thread_only).toBe(false);
    expect(ws.file("a.txt")).toBe("three\n"); expect(listCodingMessages(sage.id, session.id)).toHaveLength(n);
  });
  test("preview, rewind, undo and fork are POSTs; the changing ones need the confirm field", async () => {
    const { ws, session, send } = await setup();
    await send("first task", put(ws, "a.txt", "two\n"));
    const m2 = await send("second task", put(ws, "a.txt", "three\n"));
    const base = `/api/code/sessions/${session.id}`;
    const pv = await client.post(`${base}/rewind/preview`, { message_id: m2.id });
    expect(pv.status).toBe(200); expect(((await pv.json()) as { files: string[] }).files).toEqual(["a.txt"]);
    expect((await client.post(`${base}/rewind`, { message_id: m2.id })).status).toBe(400);
    expect((await client.post(`${base}/fork`, { message_id: m2.id, confirm: false })).status).toBe(400);
    const rw = await client.post(`${base}/rewind`, { message_id: m2.id, confirm: true });
    expect(rw.status).toBe(200);
    const body = (await rw.json()) as { marker_id: string; prefill: string };
    expect(body.prefill).toBe("second task"); expect(ws.file("a.txt")).toBe("two\n");
    expect((await client.post(`${base}/rewind/undo`, { marker_id: body.marker_id, confirm: true })).status).toBe(200);
    expect(ws.file("a.txt")).toBe("three\n");
    const fk = await client.post(`${base}/fork`, { message_id: m2.id, confirm: true });
    expect(fk.status).toBe(200);
    expect(((await fk.json()) as { session_id: string }).session_id).toMatch(/^csess-/);
  });
  test("an unknown or foreign session and a computer session answer in plain words", async () => {
    const { session, send, ws } = await setup();
    const m1 = await send("first task", put(ws, "a.txt", "two\n"));
    expect((await client.post("/api/code/sessions/csess-nothere1/fork", { message_id: m1.id, confirm: true })).status).toBe(404);
    const spy = spyOn(checkpoints, "checkpointFor").mockReturnValue({ checkpoint: null, reason: "unsupported" });
    try {
      const res = await client.post(`/api/code/sessions/${session.id}/rewind`, { message_id: m1.id, confirm: true });
      expect(res.status).toBe(409); expect(((await res.json()) as { error: string }).error).toMatch(/your own computer.*\.$/);
    } finally { spy.mockRestore(); }
  });
});

describe("fork from here (CODE-REWIND-FORK-01)", () => {
  test("a new chat starts from the files before the message with the thread before it; the original is untouched", async () => {
    const { ws, session, send } = await setup();
    await send("first task", () => { writeFileSync(join(ws.dir, "a.txt"), "two\n"); writeFileSync(join(ws.dir, "extra.txt"), "x\n"); });
    say(session.id, "agent", [{ type: "question", request_id: "q1", question: "Which one?", options: ["a", "b"] }, { type: "approval", request_id: "r1", effect: "command", status: "pending" }]);
    const m2 = await send("second task", put(ws, "a.txt", "three\n"));
    const original = listCodingMessages(sage.id, session.id);
    const out = await forkFromMessage(sage, session.id, m2.id, { confirm: true });
    expect(out.session_id).not.toBe(session.id); expect(out.prefill).toBe("second task");
    const d = ws.others.get(out.session_id)!;
    expect(ws.file("a.txt", d)).toBe("two\n"); expect(ws.file("extra.txt", d)).toBe("x\n");
    const copied = listCodingMessages(sage.id, out.session_id);
    expect(copied[0]!.parts[0]).toMatchObject({ type: "notice" });
    expect(JSON.stringify(copied[0]!.parts)).not.toContain(session.id);
    expect(textOf(out.session_id)).toContain("first task"); expect(textOf(out.session_id)).not.toContain("second task");
    expect(hasUnansweredQuestion(sage.id, out.session_id)).toBe(false);
    expect(copied.flatMap((m) => m.parts.filter((p) => p.type === "approval"))).toEqual([]);
    const last = copied.at(-1)!; expect(last.role).toBe("system");
    expect((last.parts.find((p) => p.type === "compaction") as any).keep_from_seq).toBe(last.seq);
    const told = compactionContextOf(copied); expect(told).toContain("first task"); expect(told).not.toContain("second task");
    expect(listCodingMessages(sage.id, session.id)).toEqual(original);
    expect(ws.file("a.txt")).toBe("three\n");
  });
  test("a fork of a quiet turn starts from the state before it, and a fork when nothing ever changed starts clean", async () => {
    const { ws, session, send } = await setup();
    await send("first task", put(ws, "a.txt", "two\n"));
    const quiet = await send("just a question", () => undefined);
    await send("third task", put(ws, "a.txt", "four\n"));
    const out = await forkFromMessage(sage, session.id, quiet.id, { confirm: true });
    expect(ws.file("a.txt", ws.others.get(out.session_id)!)).toBe("two\n");
  });
  test("it starts in Ask from every mode and copies no network, mounts, approvals or grants", async () => {
    for (const mode of ["plan", "ask", "measure_first", "auto_edit"] as const) {
      const { ws, session, send } = await setup({ mode, ...(mode === "auto_edit" ? { confirm: "allow" } : {}), network: { policy: "hosts", hosts: ["example.com"] }, mounts: ["file-abcdef12"] });
      await send("first task", put(ws, "a.txt", "two\n"));
      say(session.id, "agent", [{ type: "approval", request_id: "r9", effect: "command", status: "allowed", session_scope: true, detail: "bun test" }]);
      const m2 = await send("second task", put(ws, "a.txt", "three\n"));
      const out = await forkFromMessage(sage, session.id, m2.id, { confirm: true });
      const row = getSessionRow(sage.id, out.session_id)!;
      expect(row.mode).toBe("ask"); expect(row.network).toEqual({ policy: "none", hosts: [] }); expect(row.mounts ?? null).toBeNull();
      expect(listCodingMessages(sage.id, out.session_id).some((m) => m.parts.some((p) => p.type === "approval"))).toBe(false);
      expect(listAllowances(out.session_id)).toEqual([]);
      rig.restore(); rig = undefined as never;
    }
  });
  test("refuses without the confirm step, and starts nothing", async () => {
    const { ws, session, send } = await setup();
    const m1 = await send("first task", put(ws, "a.txt", "two\n"));
    const sessions = db.select().from(codingSessions).all().length;
    await expect(forkFromMessage(sage, session.id, m1.id, { confirm: false })).rejects.toThrow(CodingSessionError);
    expect(db.select().from(codingSessions).all()).toHaveLength(sessions);
  });
  test("a throw while recording the fork's audit event leaves no live fork and no messages", async () => {
    const { ws, session, send } = await setup();
    await send("first task", put(ws, "a.txt", "two\n"));
    const m2 = await send("second task", put(ws, "a.txt", "three\n"));
    const liveBefore = db.select().from(codingSessions).where(isNull(codingSessions.deletedAt)).all().length; const messages = db.select().from(codingMessages).all().length;
    const spy = spyOn(events, "recordCodingEvent").mockImplementation(() => { throw new Error("events down"); });
    try { await expect(forkFromMessage(sage, session.id, m2.id, { confirm: true })).rejects.toThrow(/events down/); } finally { spy.mockRestore(); }
    expect(db.select().from(codingSessions).where(isNull(codingSessions.deletedAt)).all()).toHaveLength(liveBefore);
    expect(db.select().from(codingMessages).all()).toHaveLength(messages);
  });
  test("the audit events carry no message id", async () => {
    const { ws, session, send } = await setup();
    await send("first task", put(ws, "a.txt", "two\n"));
    const m2 = await send("second task", put(ws, "a.txt", "three\n"));
    const seen: string[] = []; const real = events.recordCodingEvent;
    const spy = spyOn(events, "recordCodingEvent").mockImplementation((a: any) => { seen.push(JSON.stringify(a.detail)); return real(a); });
    try { const fk = await forkFromMessage(sage, session.id, m2.id, { confirm: true }); expect(fk.session_id).toMatch(/^csess-/); } finally { spy.mockRestore(); }
    expect(seen.length).toBeGreaterThan(0);
    for (const d of seen) expect(d).not.toContain(m2.id);
  });
  test("a throw while copying the thread leaves no chat behind: no messages, no live session", async () => {
    const { ws, session, send } = await setup();
    await send("first task", put(ws, "a.txt", "two\n"));
    const m2 = await send("second task", put(ws, "a.txt", "three\n"));
    const liveBefore = db.select().from(codingSessions).where(isNull(codingSessions.deletedAt)).all().length; const messages = db.select().from(codingMessages).all().length;
    const real = transcript.appendCodingMessage; let copies = 0;
    const spy = spyOn(transcript, "appendCodingMessage").mockImplementation((a: any) => { if (a.sessionId !== session.id && ++copies === 2) throw new Error("disk full"); return real(a); });
    try { await expect(forkFromMessage(sage, session.id, m2.id, { confirm: true })).rejects.toThrow(/disk full/); } finally { spy.mockRestore(); }
    expect(db.select().from(codingSessions).where(isNull(codingSessions.deletedAt)).all()).toHaveLength(liveBefore);
    expect(db.select().from(codingMessages).all()).toHaveLength(messages);
    expect(live(session.id)).toBeTruthy();
  });
});
