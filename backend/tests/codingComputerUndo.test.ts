// A session on a paired computer: a restore point around the turn, a change list with its diff, the test result, and an undo that
// takes back only what the session changed. The fake helper here runs the real folder operations against a real git repository.
import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { websocket } from "hono/bun";
import { createHash } from "node:crypto";
import { app } from "@/app";
import { db } from "@/db";
import { sessions } from "@/db/schema";
import { __resetComputersForTests, computerById, createPairingCode, pairComputer } from "@/lib/codingComputers";
import { answerHostRequest, pendingRequestsFor } from "@/lib/codingBridge";
import { grantAccess } from "@/lib/computerAccess";
import { historyAsksOpen as afterTurnsRunning } from "@/lib/codingComputerHistory";
import { createComputerCodingAgent } from "@/lib/codingComputerAgent";
import { createCodingSession, getCodingSession, updateSession } from "@/lib/codingSessions";
import { previewUndo, setCodingRuntime, stopCodingSession, submitTurn, turnFinished, undoToCheckpoint } from "@/lib/codingTurns";
import { mintSessionKeyFor } from "@/lib/codingRuntime";
import { folderOp, type FolderAsk } from "../../helper/src/history";
import { fakeAgent } from "./codingFakes";
import { input, owner, startRig } from "./codingRig";

let rig: ReturnType<typeof startRig> | undefined;
let home: ReturnType<typeof Bun.serve> | undefined;
const sockets: WebSocket[] = [];
const temps: string[] = [];
afterEach(() => {
  for (const s of sockets.splice(0)) s.close();
  home?.stop(true); home = undefined;
  rig?.restore();
  __resetComputersForTests();
  for (const d of temps.splice(0)) rmSync(d, { recursive: true, force: true });
});

const until = async (check: () => unknown) => { for (let i = 0; i < 1000; i++) { if (check()) return; await new Promise((r) => setTimeout(r, 5)); } throw new Error("timed out"); };
const git = (cwd: string, ...args: string[]) => Bun.spawnSync(["git", "-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { cwd });
const plain = async (argv: string[], opts: { cwd: string; env: Record<string, string> }) => {
  const p = Bun.spawn(argv, { cwd: opts.cwd, env: { PATH: process.env.PATH!, ...opts.env }, stdout: "pipe", stderr: "ignore" });
  const out = await new Response(p.stdout).text();
  return { exit: await p.exited, out };
};
const cookie = (personId: string) => { const token = `t-${crypto.randomUUID()}`; db.insert(sessions).values({ id: token, personId, tokenHash: createHash("sha256").update(token).digest("hex"), createdAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 3_600_000).toISOString() }).run(); return `session=${token}`; };

/** A repository with the person's own file, and a computer whose turn runs `work` in it. */
type Opts = { approval?: "ask_each" | "no_ask"; hold?: boolean; blocked?: string; silent?: "snapshot" | "test" };
async function setup(work: (dir: string) => void, opts: Opts = {}) {
  const dir = mkdtempSync(join(tmpdir(), "mph-undo-")); temps.push(dir);
  git(dir, "init", "-q");
  writeFileSync(join(dir, "app.txt"), "one\n");
  writeFileSync(join(dir, "mine.txt"), "mine\n");
  writeFileSync(join(dir, "package.json"), JSON.stringify({ scripts: { test: "echo 3 pass 0 fail" } }));
  git(dir, "add", "-A"); git(dir, "commit", "-qm", "start");
  rig = startRig();
  setCodingRuntime({ agent: fakeAgent().agent, sandbox: rig.sandbox.sandbox, computerAgent: createComputerCodingAgent(async (who) => mintSessionKeyFor(who)) });
  const p = owner();
  const paired = pairComputer({ code: createPairingCode(p).code, name: "Studio", platform: "macos" })!;
  home = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: (req, server) => app.fetch(req, server), websocket });
  const ws = new WebSocket(`ws://127.0.0.1:${home.port}/api/code/computers/channel`, { headers: { "x-api-key": paired.key } } as never);
  sockets.push(ws);
  const frames: Array<{ t: string; op?: string }> = [];
  let blocked = opts.blocked;
  ws.onmessage = async (m) => {
    const frame = JSON.parse(String(m.data));
    frames.push(frame);
    if (frame.t === "run") {
      work(dir);
      if (blocked) ws.send(JSON.stringify({ t: "event", session_id: frame.session_id, line: JSON.stringify({ type: "tool_execution_end", toolCallId: "t1", toolName: "bash", args: { command: blocked }, isError: true, result: { content: [{ type: "text", text: `MAIPAI_NEEDS_APPROVAL ${JSON.stringify({ tool: "bash", command: blocked })}` }] } }) }));
      blocked = undefined;
      if (!opts.hold) ws.send(JSON.stringify({ t: "done", session_id: frame.session_id, exit: 0 }));
    }
    if (frame.t === "folder" && frame.op === opts.silent) return;
    if (frame.t === "folder") ws.send(JSON.stringify({ t: "folder_result", id: frame.id, session_id: frame.session_id, ...(await folderOp(dir, frame as FolderAsk, plain)) }));
  };
  await new Promise<void>((resolve) => { ws.onopen = () => resolve(); });
  ws.send(JSON.stringify({ t: "hello", protocol: 3, folders: ["site"] }));
  await until(() => computerById(paired.computer_id)!.offeredFolders?.length);
  grantAccess(p, computerById(paired.computer_id)!, { person_id: p.id, level: "folders", folders: ["site"], approval: opts.approval ?? "no_ask" });
  const s = createCodingSession(p, input({ environment_id: `computer:${paired.computer_id}` }));
  const turn = async () => { const { turn_id } = submitTurn(p, s.id, "go"); await turnFinished(turn_id); };
  const get = (path: string) => app.request(`https://localhost/api/code/sessions/${s.id}/${path}`, { headers: { host: "localhost", cookie: cookie(p.id) } }, { server: { requestIP: () => ({ address: "127.0.0.1", family: "IPv4", port: 1 }) } });
  return { p, s, dir, turn, get, frames, point: () => getCodingSession(p, s.id)!.checkpoints!.at(-1)!.id };
}
const read = (dir: string, name: string) => readFileSync(join(dir, name), "utf8");

describe("a session on a paired computer can be reviewed and undone", () => {
  test("a turn leaves a restore point, a change list with its diff and the test result", async () => {
    const { p, s, turn, get } = await setup((dir) => writeFileSync(join(dir, "app.txt"), "two\n"));
    await turn();
    const session = getCodingSession(p, s.id)!;
    expect(session.checkpoints).toHaveLength(1);
    expect(session.changes).toEqual({ files: 1, additions: 1, deletions: 1 });
    expect(session.tests).toMatchObject({ exit: 0, summary: "3 pass 0 fail" });
    const res = await get("changes");
    expect(res.status).toBe(200);
    expect(((await res.json()) as { diff: string }).diff).toContain("+two");
  });
  const tested = (frames: Array<{ t: string; op?: string }>) => frames.filter((f) => f.t === "folder" && f.op === "test").length;
  const write = (dir: string) => writeFileSync(join(dir, "app.txt"), "two\n");
  test("a grant that asks before commands runs no test and keeps no old result", async () => {
    const { p, s, turn, frames } = await setup(write, { approval: "ask_each" });
    updateSession(s.id, { tests: { exit: 0, summary: "old", command: "bun run test" } });
    await turn();
    expect(tested(frames)).toBe(0);
    expect(getCodingSession(p, s.id)!.tests ?? null).toBeNull();
    expect(getCodingSession(p, s.id)!.checkpoints).toHaveLength(1);
  });
  test("a stopped turn keeps its restore point and runs no test", async () => {
    const { p, s, frames } = await setup(write, { hold: true });
    const { turn_id } = submitTurn(p, s.id, "go");
    await until(() => frames.some((f) => f.t === "run"));
    await new Promise((r) => setTimeout(r, 20));
    stopCodingSession(p, s.id, { keepQueue: false });
    await turnFinished(turn_id);
    await until(() => getCodingSession(p, s.id)!.checkpoints?.length);
    expect(tested(frames)).toBe(0);
  });
  test("a turn where something was refused runs no test", async () => {
    const { p, s, frames } = await setup(write, { blocked: "make deploy" });
    const { turn_id } = submitTurn(p, s.id, "go");
    await until(() => pendingRequestsFor(p.id, s.id).length);
    answerHostRequest(p, s.id, pendingRequestsFor(p.id, s.id)[0]!.request_id, "deny");
    await turnFinished(turn_id);
    expect(getCodingSession(p, s.id)!.checkpoints).toHaveLength(1);
    expect(tested(frames)).toBe(0);
  });
  for (const silent of ["snapshot", "test"] as const) {
    test(`Stop ends the wait for a computer that does not answer the ${silent} ask`, async () => {
      const { p, s, frames } = await setup(write, { silent });
      const { turn_id } = submitTurn(p, s.id, "go");
      await until(() => frames.some((f) => f.t === "folder" && f.op === silent));
      stopCodingSession(p, s.id, { keepQueue: false });
      await turnFinished(turn_id);
      await until(() => !afterTurnsRunning());
      expect(frames.filter((f) => f.t === "folder" && f.op === "test")).toHaveLength(silent === "test" ? 1 : 0);
    }, 3000);
  }
  test("undo shows what would change, then takes back only the session's files", async () => {
    const { p, s, dir, turn, point } = await setup((d) => { writeFileSync(join(d, "app.txt"), "two\n"); writeFileSync(join(d, "new.txt"), "new\n"); });
    writeFileSync(join(dir, "mine.txt"), "my own edit before\n");
    await turn();
    writeFileSync(join(dir, "other.txt"), "my own file after\n");
    expect((await previewUndo(p, s.id, point())).files.sort()).toEqual(["app.txt", "new.txt"]);
    expect(read(dir, "app.txt")).toBe("two\n");
    await undoToCheckpoint(p, s.id, point());
    expect(read(dir, "app.txt")).toBe("one\n");
    expect(existsSync(join(dir, "new.txt"))).toBe(false);
    expect(read(dir, "mine.txt")).toBe("my own edit before\n");
    expect(read(dir, "other.txt")).toBe("my own file after\n");
    // The safety copy: undoing the undo brings the session's work back.
    await undoToCheckpoint(p, s.id, point());
    expect(read(dir, "app.txt")).toBe("two\n");
    expect(read(dir, "new.txt")).toBe("new\n");
  });
  test("a file the person edited after the session is left alone", async () => {
    const { p, s, dir, turn, point } = await setup((d) => writeFileSync(join(d, "app.txt"), "two\n"));
    await turn();
    writeFileSync(join(dir, "app.txt"), "my fix\n");
    expect((await previewUndo(p, s.id, point())).count).toBe(0);
    await undoToCheckpoint(p, s.id, point());
    expect(read(dir, "app.txt")).toBe("my fix\n");
  });
  test("undo is refused while a turn runs", async () => {
    const { p, s, turn, point } = await setup((d) => writeFileSync(join(d, "app.txt"), "two\n"));
    await turn();
    const first = point();
    const next = submitTurn(p, s.id, "again");
    await expect(undoToCheckpoint(p, s.id, first)).rejects.toThrow(/still working/i);
    await turnFinished(next.turn_id);
  });
});
