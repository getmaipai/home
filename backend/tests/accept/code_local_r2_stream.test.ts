// Local coder, row R2 (stream): a message through POST /{id}/messages reaches the Pi agent, and GET /{id}/stream carries what it did: text, a command with
// its output, a file write, and a `changes` part naming the edited file. GET /{id}/changes gives the real diff of that edit.
// The Stack is faked at its HTTP edge only: Pi's real JSON event lines travel through the real sandbox client, createPiAgent and mapPiEvent.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { db } from "@/db";
import { sessions } from "@/db/schema";
import { createPiAgent, mapPiEvent } from "@/lib/codingPi";
import { createStackSandbox } from "@/lib/codingSandbox";
import { ensureProjectsRoot } from "@/lib/codingImportRoots";
import { __setWorkspaceRootForTests, codingWorkspace, setSecretScanner } from "@/lib/codingShare";
import { setCodingRuntime, turnFinished } from "@/lib/codingTurns";
import { createStackClient } from "@/lib/stack/client";
import { TestClient } from "../client";
import { owner, startRig, isVersionCheck, versionResponse } from "../codingRig";
import type { PersonRow } from "@/types";

let rig: ReturnType<typeof startRig>; let root = "";
beforeEach(() => { rig = startRig(); root = mkdtempSync(join(tmpdir(), "code-local-r2-")); __setWorkspaceRootForTests(join(root, "ws")); setSecretScanner(async () => []); /* the secret scan is not under test and needs the gitleaks binary */ });
afterEach(() => { rig.restore(); __setWorkspaceRootForTests(null); setSecretScanner(null); rmSync(root, { recursive: true, force: true }); });

function clientFor(who: PersonRow): TestClient {
  const token = `t-${crypto.randomUUID()}`;
  db.insert(sessions).values({ id: token, personId: who.id, tokenHash: createHash("sha256").update(token).digest("hex"), createdAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 3_600_000).toISOString() }).run();
  const client = new TestClient(); client.setCookieForTests(token); return client;
}
const nd = (v: unknown) => `${JSON.stringify(v)}\n`;
const say = (delta: string) => nd({ type: "message_update", assistantMessageEvent: { type: "text_delta", delta } });
const started = (id: string, toolName: string, args: object) => nd({ type: "tool_execution_start", toolCallId: id, toolName, args });
const finished = (id: string, toolName: string, result: object, extra: object = {}) => nd({ type: "tool_execution_end", toolCallId: id, toolName, result, ...extra });

/** The Stack's HTTP edge for one machine: create, get, snapshot, exec. A Pi run (argv[3] is "pi") plays `pi`; any other exec is Home's Changes read. */
function fakeStack(opts: { pi: (sessionId: string) => string[]; numstat: () => string }) {
  const calls: string[] = [];
  const json = (status: number, value: unknown) => new Response(JSON.stringify(value), { status, headers: { "content-type": "application/json" } });
  const fetchFn = (async (url: string, init?: RequestInit) => {
    const path = new URL(url).pathname; const method = (init?.method ?? "GET").toUpperCase();
    calls.push(`${method} ${path}`);
    const parsed = init?.body ? JSON.parse(String(init.body)) : {};
    if (method === "GET") return json(404, { error: "No sandbox has this id." });
    if (method === "POST" && path === "/stack/v1/sandboxes") return json(201, { id: parsed.id, state: "running" });
    if (path.endsWith("/snapshots")) return json(201, { id: "snap-1", files: 0 });
    if (path.endsWith("/exec")) {
      const sessionId = decodeURIComponent(path.split("/")[4]!);
      if (isVersionCheck(parsed)) return versionResponse();
      const out = parsed.argv[3] === "pi" ? opts.pi(sessionId).join("") : opts.numstat();
      return new Response(`${JSON.stringify({ stream: "stdout", text: out })}\n${JSON.stringify({ exit: 0 })}\n`, { status: 200, headers: { "content-type": "application/x-ndjson" } });
    }
    return json(404, { error: "no" });
  }) as unknown as typeof fetch;
  return { fetchFn, calls };
}
function wire(stack: ReturnType<typeof fakeStack>) {
  const sandbox = createStackSandbox(() => createStackClient({ baseUrl: "http://127.0.0.1:1", fetch: stack.fetchFn }));
  setCodingRuntime({ agent: createPiAgent({ sandbox, gatewayUrl: () => "http://192.0.2.1:3000/code/v1", canMintKeys: () => true, sessionKey: async () => "k" }), sandbox });
}

type Frame = { seq: number; type: string; data: { role: string; parts: Array<Record<string, any>> } };
/** Reads NDJSON frames from a live stream until `done` says so (or the time runs out), then closes it. */
async function readFrames(response: Response, done: (frames: Frame[]) => boolean, ms = 4000): Promise<Frame[]> {
  const reader = response.body!.getReader(); const decoder = new TextDecoder(); let buffer = ""; const out: Frame[] = [];
  const end = Date.now() + ms;
  // One read stays pending across timeouts: abandoning a pending read and starting another would drop the chunk the abandoned one receives.
  let pending: Promise<Awaited<ReturnType<ReadableStreamDefaultReader<Uint8Array>["read"]>>> | null = null;
  while (Date.now() < end && !done(out)) {
    pending ??= reader.read();
    const next = await Promise.race([pending, new Promise<null>((resolve) => setTimeout(() => resolve(null), 100))]);
    if (!next) continue;
    pending = null;
    if (next.done) break;
    buffer += decoder.decode(next.value, { stream: true });
    let at: number; while ((at = buffer.indexOf("\n")) >= 0) { const text = buffer.slice(0, at).trim(); buffer = buffer.slice(at + 1); const frame = text ? JSON.parse(text) : null; if (frame?.type.startsWith("coding_message")) out.push(frame); }
  }
  await reader.cancel();
  return out;
}
const partsOf = (frames: Frame[], type: string) => frames.filter((f) => f.type.startsWith("coding_message")).flatMap((f) => f.data.parts).filter((p) => p.type === type);

describe("R2: what a turn does reaches the stream", () => {
  test("text, a command with its output, a file write and the changes part arrive live, and /changes holds the diff of that edit", async () => {
    const boss = owner(); const client = clientFor(boss);
    const source = join(ensureProjectsRoot(boss.id), "thermostat"); mkdirSync(source, { recursive: true });
    writeFileSync(join(source, "app.ts"), "export const target = 18;\n");
    const created = await (await client.post("/api/code/sessions", { title: "Fix the thermostat bug", repo: { kind: "hub_folder", path: "projects/thermostat", base_branch: "main", work_branch: "maipai/thermostat" }, environment_id: "cenv-default", mode: "auto_edit", confirm: "allow" })).json() as { id: string };
    const stack = fakeStack({
      pi: (sessionId) => {
        // The agent's edit lands in the session's own workspace, exactly where the diff is read from.
        writeFileSync(join(codingWorkspace(boss.id, sessionId), "app.ts"), "export const target = 21;\n");
        return [
          say("Looking at the file. "), started("t1", "bash", { command: "cat app.ts" }),
          finished("t1", "bash", { content: [{ type: "text", text: "export const target = 18;\n" }], details: { exitCode: 0 } }),
          started("t2", "write", { path: "app.ts" }), finished("t2", "write", { content: [{ type: "text", text: "ok" }] }),
          say("Changed the target to 21."),
          nd({ type: "message_end", message: { role: "assistant", usage: { input: 120, output: 30 } } }),
        ];
      },
      numstat: () => "1\t1\tapp.ts\n",
    });
    wire(stack);

    // The stream is open before the message is sent, so what follows is live, not a replay.
    const stream = await client.get(`/api/code/sessions/${created.id}/stream?after=0`);
    expect(stream.headers.get("content-type")).toContain("application/x-ndjson");
    const reading = readFrames(stream, (frames) => partsOf(frames, "changes").length > 0);
    const sent = await client.post(`/api/code/sessions/${created.id}/messages`, { text: "make it warmer" });
    expect(sent.status).toBe(202);
    const { turn_id } = await sent.json() as { turn_id: string };
    await turnFinished(turn_id);
    const frames = await reading;

    expect(frames[0]!.data).toMatchObject({ role: "user", parts: [{ type: "text", text: "make it warmer" }] });
    const text = partsOf(frames, "text").map((p) => p.text).join("");
    expect(text).toContain("Looking at the file.");
    expect(text).toContain("Changed the target to 21.");
    const command = partsOf(frames, "tool").find((p) => p.tool === "command")!;
    expect(command).toMatchObject({ summary: "cat app.ts", status: "done", exit_code: 0 });
    expect(command.output).toContain("export const target = 18;");
    expect(partsOf(frames, "tool").find((p) => p.tool === "file_write")).toMatchObject({ summary: "app.ts", status: "done" });
    expect(partsOf(frames, "changes")[0]).toMatchObject({ total: 1, files: [{ path: "app.ts", additions: 1, deletions: 1 }] });

    // Order: the person's message first, the command before the write, the changes part after both.
    const order = frames.flatMap((f) => f.data.parts.map((p) => (p.type === "tool" ? p.tool : p.type)));
    expect(order.indexOf("command")).toBeLessThan(order.indexOf("file_write"));
    expect(order.indexOf("file_write")).toBeLessThan(order.indexOf("changes"));

    // The diff itself comes from GET /{id}/changes: the stream's changes part carries counts per file, the route carries the lines.
    const changes = await (await client.get(`/api/code/sessions/${created.id}/changes`)).json() as { available: boolean; files: Array<{ path: string; additions: number; deletions: number }>; diff: string };
    expect(changes.available).toBe(true);
    expect(changes.files).toMatchObject([{ path: "app.ts", additions: 1, deletions: 1 }]);
    expect(changes.diff).toContain("-export const target = 18;");
    expect(changes.diff).toContain("+export const target = 21;");
    expect(readFileSync(join(source, "app.ts"), "utf8")).toBe("export const target = 18;\n"); // the person's own folder is untouched
  });

  test("a reconnect with the last seen seq gets only what came after, and the transcript route agrees with the stream", async () => {
    const boss = owner(); const client = clientFor(boss);
    const created = await (await client.post("/api/code/sessions", { title: "Ping", repo: { kind: "none", base_branch: "main", work_branch: "code/fix" }, environment_id: "cenv-default", mode: "plan" })).json() as { id: string };
    wire(fakeStack({ pi: () => [say("pong")], numstat: () => "" }));
    const first = await client.post(`/api/code/sessions/${created.id}/messages`, { text: "ping" });
    await turnFinished((await first.json() as { turn_id: string }).turn_id);
    const all = await readFrames(await client.get(`/api/code/sessions/${created.id}/stream?after=0`), (f) => partsOf(f, "text").some((p) => p.text === "pong"));
    const last = all.at(-1)!.seq;
    const second = await client.post(`/api/code/sessions/${created.id}/messages`, { text: "again" });
    await turnFinished((await second.json() as { turn_id: string }).turn_id);
    const later = await readFrames(await client.get(`/api/code/sessions/${created.id}/stream?after=${last}`), (f) => partsOf(f, "text").some((p) => p.text === "pong") && f.some((x) => x.data.role === "user"));
    expect(later.every((f) => f.seq > last)).toBe(true);
    expect(later.some((f) => f.data.parts.some((p) => p.text === "again"))).toBe(true);
    const stored = await (await client.get(`/api/code/sessions/${created.id}/messages`)).json() as Array<{ seq: number; parts: Array<{ type: string }> }>;
    // R6: a finished local turn leaves one usage line (turns and seconds) after the reader above has what it waited for; it is not part of this comparison.
    expect(stored.filter((m) => !m.parts.every((p) => p.type === "usage")).map((m) => m.seq)).toEqual([...new Set([...all, ...later].filter((f) => !f.data.parts.every((p) => p.type === "usage")).map((f) => f.seq))].sort((a, b) => a - b));
  });
});

describe("R2: Pi's own event lines through mapPiEvent", () => {
  test("a command's arguments come from its start line and its output and exit code from its end line", () => {
    const calls = new Map();
    expect(mapPiEvent(JSON.parse(started("c1", "bash", { command: "bun test" })), calls).events).toEqual([]);
    const { events } = mapPiEvent(JSON.parse(finished("c1", "bash", { content: [{ type: "text", text: "2 pass" }], details: { exitCode: 0 } })), calls);
    expect(events).toMatchObject([{ kind: "command", command: "bun test", exit_code: 0, output: "2 pass" }]);
    expect(calls.size).toBe(0);
  });
  test("a failed command keeps its failure, a write names its path, and the token line becomes usage", () => {
    expect(mapPiEvent(JSON.parse(finished("c2", "bash", { content: [{ type: "text", text: "boom" }] }, { isError: true, args: { command: "false" } }))).events).toMatchObject([{ kind: "command", command: "false", exit_code: 1, output: "boom" }]);
    expect(mapPiEvent(JSON.parse(finished("w1", "write", {}, { args: { path: "src/a.ts" } }))).events).toEqual([{ kind: "file_write", path: "src/a.ts" }]);
    expect(mapPiEvent(JSON.parse(nd({ type: "message_end", message: { role: "assistant", usage: { input: 5, output: 7 } } }))).tokens).toEqual({ input: 5, output: 7 });
  });
  test("an approval marker in a blocked tool result is a held request, not a command", () => {
    const blocked = mapPiEvent(JSON.parse(finished("b1", "bash", { content: [{ type: "text", text: `MAIPAI_NEEDS_APPROVAL ${JSON.stringify({ tool: "bash", command: "make build" })}` }] }, { isError: true })));
    expect(blocked.events).toEqual([]);
    expect(blocked.blocked).toMatchObject({ tool: "bash", effect: "command", key: "make build" });
  });
});
