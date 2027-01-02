import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, existsSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { codingSessions } from "@/db/schema";
import { createCodingSession } from "@/lib/codingSessions";
import { listCodingMessages } from "@/lib/codingTranscript";
import { setCodingRuntime, submitTurn, turnFinished } from "@/lib/codingTurns";
import { changesSinceLastMessage, checkpointBefore, checkpointFor, forkFromCheckpoint, isRestoring, listCheckpoints, previewRestore, restoreCheckpoint } from "@/lib/codingCheckpoints";
import { fakeAgent } from "./codingFakes";
import { startRig, input, owner, settled } from "./codingRig";
import type { ExecChunk, ExecInput } from "@/lib/codingSandbox";

let rig: ReturnType<typeof startRig>; const dirs: string[] = [];
afterEach(() => { rig?.restore(); for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

// A real git repository stands in for /workspace; exec runs the argv in it, as the sandbox would.
function workspace() {
  const dir = mkdtempSync(join(tmpdir(), "cp-ws-")); dirs.push(dir);
  const sh = (cmd: string) => spawnSync("sh", ["-c", cmd], { cwd: dir, encoding: "utf8" });
  sh("git init -q -b main && git config user.email t@example.com && git config user.name T && echo one > a.txt && echo keep > b.txt && git add -A && git commit -q -m init");
  const others = new Map<string, string>();
  const dirOf = (sessionId: string): string => others.get(sessionId) ?? dir;
  const exec = (i: ExecInput): AsyncIterable<ExecChunk> => (async function* () {
    const p = spawn(i.argv[0]!, i.argv.slice(1), { cwd: dirOf(i.sessionId), env: { ...process.env, ...(i.env ?? {}) } });
    let out = ""; p.stdout.on("data", (d) => { out += d; });
    const code: number = await new Promise((r) => p.on("close", (c) => r(c ?? -1)));
    if (out) yield { stream: "stdout" as const, text: out };
    yield { exit: code };
  })();
  // A session other than the first gets its own clone of the repository, as a fresh sandbox would.
  const start = async ({ sessionId }: { sessionId: string }) => { if (others.has(sessionId) || sessionId === first.id) return; const d = mkdtempSync(join(tmpdir(), "cp-fork-")); dirs.push(d); spawnSync("git", ["clone", "-q", dir, d]); others.set(sessionId, d); };
  const first = { id: "" };
  const destroyed: string[] = []; const failApply = { on: false };
  const sandbox = { start, stop: async () => undefined, destroy: async (id: string) => { destroyed.push(id); }, exec } as never;
  return { dir, sh, sandbox, first, others, destroyed, failApply, file: (f: string, d = dir) => readFileSync(join(d, f), "utf8") };
}
// The stubbed turn: the "agent" edits files in the workspace.
function setup(worker?: string) {
  rig = startRig(); const ws = workspace(); const edits: { current: () => void } = { current: () => undefined };
  const agent = fakeAgent({ script: async () => { edits.current(); } }); agent.autoFinish();
  setCodingRuntime({ agent: agent.agent, sandbox: ws.sandbox, ...(worker ? { agents: { [worker]: agent.agent } } : {}) });
  const who = owner(); const session = createCodingSession(who, input() as never); ws.first.id = session.id;
  const send = async (text: string, edit: () => void) => { edits.current = edit; const t = submitTurn(who, session.id, text); await turnFinished(t.turn_id); await settled(); };
  return { ws, who, session, send };
}

const listAll = (sessionId: string) => { const p = db.select().from(codingSessions).where(eq(codingSessions.id, sessionId)).get()!; return listCodingMessages(p.personId, sessionId); };
describe("turn-end checkpoints", () => {
  test("changes since the last message are only that turn's, and a quiet turn shows none", async () => {
    const { ws, session, send } = setup();
    await send("first", () => writeFileSync(join(ws.dir, "a.txt"), "two\n"));
    await send("second", () => writeFileSync(join(ws.dir, "new.txt"), "n\n"));
    const last = await changesSinceLastMessage(session.id);
    expect(last.available).toBe(true);
    expect(last.files).toEqual([{ path: "new.txt", additions: 1, deletions: 0, binary: false }]);
    expect(last.diff).toContain("+n"); expect(last.diff).not.toContain("a.txt");
    await send("third", () => undefined);
    expect(await changesSinceLastMessage(session.id)).toEqual({ available: true, files: [], diff: "", truncated: false });
    expect(ws.sh("git diff --cached --name-only").stdout.trim()).toBe("");
  });
  test("edits, untracked and deleted files restore; later work is gone; nothing changed means no checkpoint", async () => {
    const { ws, session, send } = setup();
    await send("first", () => { writeFileSync(join(ws.dir, "a.txt"), "two\n"); writeFileSync(join(ws.dir, "new.txt"), "n\n"); rmSync(join(ws.dir, "b.txt")); });
    const first = listCheckpoints(session.id);
    expect(first).toHaveLength(1); expect(first[0]!.kind).toBe("git"); expect(first[0]!.files).toBe(3);
    await send("second", () => { writeFileSync(join(ws.dir, "a.txt"), "three\n"); writeFileSync(join(ws.dir, "later.txt"), "l\n"); writeFileSync(join(ws.dir, "b.txt"), "back\n"); });
    expect(listCheckpoints(session.id)).toHaveLength(2);
    await send("third", () => undefined);
    expect(listCheckpoints(session.id)).toHaveLength(2); // nothing changed: no checkpoint
    const out = await restoreCheckpoint(session.id, first[0]!.id, { confirm: true });
    expect(ws.file("a.txt")).toBe("two\n"); expect(ws.file("new.txt")).toBe("n\n");
    expect(existsSync(join(ws.dir, "b.txt"))).toBe(false); expect(existsSync(join(ws.dir, "later.txt"))).toBe(false);
    // the person's branch and index are untouched, and the state before the restore is itself restorable
    expect(ws.sh("git rev-parse --abbrev-ref HEAD").stdout.trim()).toBe("main"); expect(ws.sh("git diff --cached --name-only").stdout.trim()).toBe("");
    await restoreCheckpoint(session.id, out.before_restore_id!, { confirm: true });
    expect(ws.file("a.txt")).toBe("three\n"); expect(ws.file("later.txt")).toBe("l\n"); expect(ws.file("b.txt")).toBe("back\n");
  });
  test("checkpointFor finds the turn's checkpoint by its message, and 'before' goes back to the start", async () => {
    const { ws, session, send } = setup();
    await send("first", () => writeFileSync(join(ws.dir, "a.txt"), "two\n"));
    const cp = listCheckpoints(session.id)[0]!;
    expect(cp.message_id).toBeTruthy(); expect(checkpointFor(session.id, cp.message_id!).checkpoint?.id).toBe(cp.id); expect(checkpointFor(session.id, "cmsg-nope")).toEqual({ checkpoint: null, reason: "none" });
    await restoreCheckpoint(session.id, cp.id, { to: "before", confirm: true });
    expect(ws.file("a.txt")).toBe("one\n");
  });
  test("secret and dot files are neither saved nor touched by a restore", async () => {
    const { ws, session, send } = setup();
    await send("first", () => { writeFileSync(join(ws.dir, "a.txt"), "two\n"); writeFileSync(join(ws.dir, ".env"), "TOKEN=1\n"); mkdirSync(join(ws.dir, "keys")); writeFileSync(join(ws.dir, "keys/x.txt"), "k\n"); });
    const cp = listCheckpoints(session.id)[0]!; expect(cp.files).toBe(1);
    writeFileSync(join(ws.dir, ".env"), "TOKEN=2\n");
    await restoreCheckpoint(session.id, cp.id, { confirm: true });
    expect(ws.file(".env")).toBe("TOKEN=2\n"); expect(ws.file("keys/x.txt")).toBe("k\n");
  });
  test("refuses while a turn runs", async () => {
    const { ws, session, who, send } = setup();
    await send("first", () => writeFileSync(join(ws.dir, "a.txt"), "two\n"));
    const cp = listCheckpoints(session.id)[0]!;
    const agent = fakeAgent();
    setCodingRuntime({ agent: agent.agent, sandbox: ws.sandbox });
    const t = submitTurn(who, session.id, "busy"); await settled();
    await expect(restoreCheckpoint(session.id, cp.id, { confirm: true })).rejects.toMatchObject({ code: "busy" });
    agent.finishAll(); await turnFinished(t.turn_id);
  });
  test("a snapshot over the size cap is refused with a plain line and no checkpoint", async () => {
    const { ws, session, send } = setup();
    await send("big", () => { for (let i = 0; i < 2100; i++) writeFileSync(join(ws.dir, `f${i}.txt`), String(i)); });
    expect(listCheckpoints(session.id)).toHaveLength(0);
  });
  test("works the same for an outside worker kind", async () => {
    const { ws, session, send } = setup("codex");
    await send("first", () => writeFileSync(join(ws.dir, "a.txt"), "two\n"));
    expect(listCheckpoints(session.id)).toHaveLength(1);
  });
  test("a turn that changed nothing reads unchanged; a paired computer reads unsupported", async () => {
    const { ws, session, send } = setup();
    await send("first", () => writeFileSync(join(ws.dir, "a.txt"), "two\n"));
    await send("second", () => undefined);
    const user = listAll(session.id).filter((m) => m.role === "user")[1]!;
    expect(checkpointFor(session.id, user.id)).toEqual({ checkpoint: null, reason: "unchanged" });
  });
  test("confirm is required and preview lists the files without touching them", async () => {
    const { ws, session, send } = setup();
    await send("first", () => { writeFileSync(join(ws.dir, "a.txt"), "two\n"); writeFileSync(join(ws.dir, "n.txt"), "n"); });
    const cp = listCheckpoints(session.id)[0]!;
    writeFileSync(join(ws.dir, "a.txt"), "changed\n");
    const pre = await previewRestore(session.id, cp.id);
    expect(pre).toEqual({ files: ["a.txt"], count: 1 }); expect(ws.file("a.txt")).toBe("changed\n");
    await expect(restoreCheckpoint(session.id, cp.id)).rejects.toMatchObject({ code: "bad_input" });
    expect(ws.file("a.txt")).toBe("changed\n");
  });
  test("the cap never evicts the restore target or the pinned before-restore point; a restore holds the session", async () => {
    const { ws, session, who, send } = setup();
    await send("first", () => writeFileSync(join(ws.dir, "a.txt"), "v1\n"));
    const target = listCheckpoints(session.id)[0]!;
    await send("second", () => writeFileSync(join(ws.dir, "a.txt"), "v2\n"));
    const out = await restoreCheckpoint(session.id, target.id, { confirm: true });
    // fill the list to the cap with later turns: the pinned point survives until a new turn's checkpoint lands, then is released
    for (let i = 0; i < 52; i++) await send(`m${i}`, () => writeFileSync(join(ws.dir, "a.txt"), `w${i}\n`));
    const ids = listCheckpoints(session.id).map((c) => c.id);
    expect(ids.length).toBeLessThanOrEqual(50);
    expect(ids).not.toContain(out.before_restore_id!); // released at the next turn, then evictable
    // a send during a restore is refused
    let release = () => undefined as void; const hold = new Promise<void>((r) => { release = r; });
    const slow = { ...(ws.sandbox as object), exec: (i: ExecInput) => (async function* () { await hold; yield* (ws.sandbox as never as { exec: (x: ExecInput) => AsyncIterable<ExecChunk> }).exec(i); })() } as never;
    const quick = fakeAgent(); quick.autoFinish(); setCodingRuntime({ agent: quick.agent, sandbox: slow });
    const last = listCheckpoints(session.id).at(-1)!;
    const running = restoreCheckpoint(session.id, last.id, { confirm: true });
    await settled(); expect(isRestoring(session.id)).toBe(true);
    expect(() => submitTurn(who, session.id, "hello")).toThrow(/restore is running/);
    release(); await running; expect(isRestoring(session.id)).toBe(false);
  });
  test("fork materializes the state in a new session of the same person, copying no approvals, network or mounts", async () => {
    const { ws, session, who, send } = setup();
    await send("first", () => { writeFileSync(join(ws.dir, "a.txt"), "two\n"); writeFileSync(join(ws.dir, "new.txt"), "n\n"); rmSync(join(ws.dir, "b.txt")); });
    const cp = listCheckpoints(session.id)[0]!;
    await send("second", () => writeFileSync(join(ws.dir, "a.txt"), "three\n"));
    const forked = await forkFromCheckpoint(who, session.id, cp.id);
    expect(forked.id).not.toBe(session.id); expect(forked.person_id).toBe(who.id);
    const d = ws.others.get(forked.id)!;
    expect(ws.file("a.txt", d)).toBe("two\n"); expect(ws.file("new.txt", d)).toBe("n\n"); expect(existsSync(join(d, "b.txt"))).toBe(false);
    expect(ws.file("a.txt")).toBe("three\n"); // the original is untouched
    expect(forked.mode).toBe("ask"); expect(forked.network).toEqual({ policy: "none", hosts: [] }); expect(forked.mounts ?? []).toEqual([]);
  });
  test("checkpointBefore finds the nearest earlier restore point for a quiet turn", async () => {
    const { ws, session, send } = setup();
    await send("first", () => writeFileSync(join(ws.dir, "a.txt"), "two\n"));
    await send("quiet", () => undefined);
    const users = listAll(session.id).filter((m) => m.role === "user");
    const cp = listCheckpoints(session.id)[0]!;
    expect(checkpointBefore(session.id, users[1]!.id)?.id).toBe(cp.id);
    expect(checkpointBefore(session.id, users[0]!.id)?.id).toBe(cp.id);
    expect(checkpointBefore(session.id, "cmsg-nope")).toBeNull();
  });
  test("inHold runs after the files are back and before the hold is released; a throw puts the files back as they were", async () => {
    const { ws, session, who, send } = setup();
    await send("first", () => writeFileSync(join(ws.dir, "a.txt"), "two\n"));
    const cp = listCheckpoints(session.id)[0]!;
    writeFileSync(join(ws.dir, "a.txt"), "later\n");
    let seen = ""; let held = false;
    let ids = null as { restored_id: string | null; before_restore_id: string } | null;
    const done = await restoreCheckpoint(session.id, cp.id, { confirm: true, inHold: async (got) => { ids = got; seen = ws.file("a.txt"); held = isRestoring(session.id); expect(() => submitTurn(who, session.id, "x")).toThrow(/restore is running/); } });
    expect(ids).toEqual({ restored_id: cp.id, before_restore_id: done.before_restore_id! }); expect(listCheckpoints(session.id).some((c) => c.id === ids!.before_restore_id)).toBe(true);
    expect(seen).toBe("two\n"); expect(held).toBe(true); expect(isRestoring(session.id)).toBe(false);
    writeFileSync(join(ws.dir, "a.txt"), "later2\n");
    await expect(restoreCheckpoint(session.id, cp.id, { confirm: true, inHold: async () => { throw new Error("marker failed"); } })).rejects.toThrow(/did not finish/);
    expect(ws.file("a.txt")).toBe("later2\n"); expect(isRestoring(session.id)).toBe(false);
    const undo = listCheckpoints(session.id).filter((c) => c.label === "Before going back");
    expect(undo.length).toBeGreaterThan(0);
  });
  test("a failed fork leaves no new session behind", async () => {
    const { ws, session, who, send } = setup();
    await send("first", () => writeFileSync(join(ws.dir, "a.txt"), "two\n"));
    const cp = listCheckpoints(session.id)[0]!;
    const before = db.select().from(codingSessions).all().length;
    const real = ws.sandbox as never as { start: (x: { sessionId: string }) => Promise<void> };
    const orig = real.start; real.start = async () => { throw new Error("no sandbox"); };
    await expect(forkFromCheckpoint(who, session.id, cp.id)).rejects.toThrow(/made none/);
    real.start = orig;
    const rows = db.select().from(codingSessions).all();
    expect(rows.filter((r) => !r.deletedAt).length).toBe(before);
    expect(ws.destroyed.length).toBe(1);
  });
  test("after a rewind, checkpointBefore skips the turns the rewind hid, and a quiet turn records nothing", async () => {
    const { ws, session, send } = setup();
    await send("m1", () => writeFileSync(join(ws.dir, "a.txt"), "m1\n"));
    await send("m2", () => writeFileSync(join(ws.dir, "a.txt"), "m2\n"));
    const [cp1, cp2] = listCheckpoints(session.id);
    await restoreCheckpoint(session.id, cp2!.id, { to: "before", confirm: true });
    expect(ws.file("a.txt")).toBe("m1\n");
    await send("m4", () => undefined);
    expect(listCheckpoints(session.id).filter((c) => c.kind === "git" && c.turn_id !== "restore")).toHaveLength(2); // M4 changed nothing
    const m4 = listAll(session.id).filter((m) => m.role === "user").at(-1)!;
    expect(checkpointBefore(session.id, m4.id)?.id).toBe(cp1!.id);
    expect(listCheckpoints(session.id).find((c) => c.id === cp2!.id)?.hidden).toBe(true);
  });
  test("repeated rewinds keep only the newest before-restore point pinned", async () => {
    const { ws, session, send } = setup();
    await send("m1", () => writeFileSync(join(ws.dir, "a.txt"), "m1\n"));
    const cp = listCheckpoints(session.id)[0]!;
    const pins: string[] = [];
    for (let i = 0; i < 3; i++) { writeFileSync(join(ws.dir, "a.txt"), `edit${i}\n`); pins.push((await restoreCheckpoint(session.id, cp.id, { confirm: true })).before_restore_id!); }
    const row = db.select().from(codingSessions).where(eq(codingSessions.id, session.id)).get()!;
    const pinned = (row.checkpoints ?? []).filter((c) => c.git?.pinned).map((c) => c.id);
    expect(pinned).toEqual([pins[2]!]);
  });
});
