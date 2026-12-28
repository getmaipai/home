// Local coder, row R10 (failures): for each way the local coder can fail, the sentence a person reads through the API says what went wrong and what to do next,
// with no resource words (memory, VRAM, GPU, slot, tier) and no model file names. The Stack and the computer's helper are faked at their edges; Home's routes,
// queue, Pi driver and failure copy are the real ones.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { websocket } from "hono/bun";
import { app } from "@/app";
import { db } from "@/db";
import { sessions } from "@/db/schema";
import { CODING_FAILURE_COPY, codingFailureLine } from "@/lib/codingFailureCopy";
import { createComputerCodingAgent } from "@/lib/codingComputerAgent";
import { __resetComputersForTests, channelOf, computerById, createPairingCode, pairComputer } from "@/lib/codingComputers";
import { noteModelCall } from "@/lib/codingModelTrouble";
import { createPiAgent } from "@/lib/codingPi";
import { mintSessionKeyFor } from "@/lib/codingRuntime";
import { createStackSandbox } from "@/lib/codingSandbox";
import { __setCodingReadinessForTests, readinessFrom } from "@/lib/codingReadiness";
import { __setWorkspaceRootForTests } from "@/lib/codingShare";
import { __setBudgetMsForTests, __setSessionCapForTests, setCodingRuntime, turnFinished, turnState } from "@/lib/codingTurns";
import { grantAccess } from "@/lib/computerAccess";
import { __resetRateLimiterForTests } from "@/lib/rateLimiter";
import { listCodingMessages } from "@/lib/codingTranscript";
import { createStackClient } from "@/lib/stack/client";
import { __setMissingCodingPieceForTests } from "@/lib/stackCodingPieces";
import { TestClient } from "../client";
import { owner, person, settled, startRig } from "../codingRig";
import type { PersonRow } from "@/types";

let rig: ReturnType<typeof startRig>; let root = ""; let home: ReturnType<typeof Bun.serve> | null = null;
const sockets: WebSocket[] = [];
beforeEach(() => { rig = startRig(); __resetComputersForTests(); __resetRateLimiterForTests(); root = mkdtempSync(join(tmpdir(), "code-local-r10-")); __setWorkspaceRootForTests(join(root, "ws")); });
afterEach(() => { for (const s of sockets.splice(0)) s.close(); home?.stop(true); home = null; __resetComputersForTests(); __setCodingReadinessForTests(null); __setMissingCodingPieceForTests(null); rig.restore(); __setWorkspaceRootForTests(null); rmSync(root, { recursive: true, force: true }); });

/** The bar for a failure sentence: no resource words, no raw model file names, and a next step the person can take. */
const RESOURCE_WORDS = /\b(memory|vram|gpu|ram|slots?|tiers?|gb|mb|gigabytes?|megabytes?)\b/i;
const MODEL_FILE_NAMES = /\.(gguf|safetensors|bin)\b|\b(q\d_k\w*|qwen[\w.-]*|maipai-coder[\w-]*)\b/i;
const NEXT_STEP = /\b(tap|ask|wait|check|try|update|wake|open|add|pick|remove|install|raise|send|set|press|restart|close|give|turn|start|finish|let)\b/i;
function barProblems(sentence: string): string[] {
  const out: string[] = [];
  if (RESOURCE_WORDS.test(sentence)) out.push("resource word");
  if (MODEL_FILE_NAMES.test(sentence)) out.push("raw model name");
  if (!NEXT_STEP.test(sentence)) out.push("no next step");
  if (sentence.trim().length < 20) out.push("too short to say what went wrong");
  return out;
}

function clientFor(who: PersonRow): TestClient {
  const token = `t-${crypto.randomUUID()}`;
  db.insert(sessions).values({ id: token, personId: who.id, tokenHash: createHash("sha256").update(token).digest("hex"), createdAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 3_600_000).toISOString() }).run();
  const client = new TestClient(); client.setCookieForTests(token); return client;
}
const nd = (v: unknown) => `${JSON.stringify(v)}\n`;
const say = (delta: string) => nd({ type: "message_update", assistantMessageEvent: { type: "text_delta", delta } });
interface Round { lines?: string[]; stderr?: string; exit?: number; hang?: boolean; version?: string; run?: (sessionId: string) => void }
function fakeStack(rounds: Round[]) {
  const queue = [...rounds]; let execs = 0;
  const json = (status: number, value: unknown) => new Response(JSON.stringify(value), { status, headers: { "content-type": "application/json" } });
  const fetchFn = (async (url: string, init?: RequestInit) => {
    const path = new URL(url).pathname; const method = (init?.method ?? "GET").toUpperCase();
    if (init?.signal?.aborted) throw new DOMException("The operation was aborted.", "AbortError");
    const parsed = init?.body ? JSON.parse(String(init.body)) : {};
    if (method === "GET") return json(404, { error: "No sandbox has this id." });
    if (method === "DELETE" || path.endsWith("/stop")) return json(200, { ok: true });
    if (method === "POST" && path === "/stack/v1/sandboxes") return json(201, { id: parsed.id, state: "running" });
    if (path.endsWith("/snapshots")) return json(201, { id: "snap-1", files: 0 });
    if (path.endsWith("/exec")) {
      const sessionId = decodeURIComponent(path.split("/")[4]!);
      if (parsed.argv.includes("--version")) {
        const round = queue[0] ?? {};
        return new Response(`${JSON.stringify({ stream: "stdout", text: `${round.version ?? "1.6.0"}\n` })}\n${JSON.stringify({ exit: 0 })}\n`, { status: 200, headers: { "content-type": "application/x-ndjson" } });
      }
      if (parsed.argv[3] !== "pi") return new Response(`${JSON.stringify({ exit: 0 })}\n`, { status: 200 });
      execs += 1; const round = queue.shift() ?? { hang: true };
      round.run?.(sessionId);
      const encoder = new TextEncoder();
      return new Response(new ReadableStream<Uint8Array>({
        start(controller) {
          for (const line of round.lines ?? []) controller.enqueue(encoder.encode(`${JSON.stringify({ stream: "stdout", text: line })}\n`));
          if (round.stderr) controller.enqueue(encoder.encode(`${JSON.stringify({ stream: "stderr", text: round.stderr })}\n`));
          if (!round.hang) { controller.enqueue(encoder.encode(`${JSON.stringify({ exit: round.exit ?? 0 })}\n`)); controller.close(); }
        },
      }), { status: 200, headers: { "content-type": "application/x-ndjson" } });
    }
    return json(404, { error: "no" });
  }) as unknown as typeof fetch;
  return { fetchFn, get execs() { return execs; } };
}
function wire(stack: ReturnType<typeof fakeStack>, computerAgent?: ReturnType<typeof createComputerCodingAgent>) {
  const sandbox = createStackSandbox(() => createStackClient({ baseUrl: "http://127.0.0.1:1", fetch: stack.fetchFn }));
  setCodingRuntime({ agent: createPiAgent({ sandbox, gatewayUrl: () => "http://192.0.2.1:3000/code/v1", canMintKeys: () => true, sessionKey: async () => "k" }), sandbox, ...(computerAgent ? { computerAgent } : {}) });
}
const until = async (check: () => unknown, ms = 3000) => { const end = Date.now() + ms; while (!(await check())) { if (Date.now() > end) throw new Error("timed out"); await Bun.sleep(5); } };
const make = async (client: TestClient, over: object = {}) => (await (await client.post("/api/code/sessions", { title: "Fix the thermostat bug", repo: { kind: "none", base_branch: "main", work_branch: "code/fix" }, environment_id: "cenv-default", mode: "ask", ...over })).json() as { id: string }).id;
const send = async (client: TestClient, id: string, text = "go") => client.post(`/api/code/sessions/${id}/messages`, { text });
const failureOf = async (client: TestClient, id: string) => (await (await client.get(`/api/code/sessions/${id}`)).json() as { session: { state: string; failure: string | null } }).session;

/** One turn that ends badly, read back through GET /{id}: the sentence a person sees under the failed session. */
async function failedTurn(round: Round) {
  const boss = owner(); const client = clientFor(boss); wire(fakeStack([round]));
  const id = await make(client); const sent = await send(client, id); expect(sent.status).toBe(202);
  await turnFinished(((await sent.json()) as { turn_id: string }).turn_id);
  return failureOf(client, id);
}

describe("R10: the model", () => {
  test("a model the engine refuses is told as a refusal with the admin step, and Retry", async () => {
    const seen = await failedTurn({ run: (sessionId) => noteModelCall(sessionId, 403), exit: 1 });
    expect(seen).toMatchObject({ state: "failed", failure: "The AI engine refused Home's request. Ask an admin to check the AI engine's connection in Settings, then tap Retry." });
    expect(barProblems(seen.failure!)).toEqual([]);
  });
  test("a model that fails while answering is told as a failure with Retry", async () => {
    const seen = await failedTurn({ run: (sessionId) => noteModelCall(sessionId, 503), exit: 1 });
    expect(seen.failure).toBe("The AI engine failed while answering. Check that it is running, then tap Retry.");
    expect(barProblems(seen.failure!)).toEqual([]);
  });
  test("a gateway the agent cannot reach reads as a wait-then-retry sentence", async () => {
    const seen = await failedTurn({ stderr: "fetch failed: ECONNREFUSED", exit: 1 });
    expect(seen.failure).toBe("The coding gateway is not ready. Wait a minute, then tap Retry. If it keeps happening, ask an admin to check Settings, AI and media, Coding.");
    expect(barProblems(seen.failure!)).toEqual([]);
  });
  test("a model that is not installed refuses the session and the message with the admin step", async () => {
    __setMissingCodingPieceForTests("The coding model is not installed. An admin can install it in Settings, AI and media, Coding.");
    const kid = person("adult"); const client = clientFor(kid);
    const created = await client.post("/api/code/sessions", { title: "x", repo: { kind: "none", base_branch: "main", work_branch: "code/fix" }, environment_id: "cenv-default" });
    expect(created.status).toBe(403);
    const said = (await created.json() as { error: string }).error;
    expect(said).toBe("The coding model is not installed. An admin can install it in Settings, AI and media, Coding.");
    expect(barProblems(said)).toEqual([]);
  });
  test("when the engine cannot be checked at create, an admin reads the detail and everyone else reads who to ask", async () => {
    __setCodingReadinessForTests(async () => readinessFrom({ ready: false, first_missing: { id: "model", ok: false, say: "The coding model cannot be checked until the engine answers." } as never }, { availability: "ready" }));
    const body = { title: "x", repo: { kind: "none", base_branch: "main", work_branch: "code/fix" }, environment_id: "cenv-default" };
    const admin = await clientFor(owner()).post("/api/code/sessions", body);
    expect(admin.status).toBe(409);
    const adminLine = (await admin.json() as { error: string }).error;
    expect(adminLine).toBe("Code is not ready. The coding model cannot be checked until the engine answers.");
    const other = await clientFor(person("adult")).post("/api/code/sessions", body);
    expect(other.status).toBe(409);
    const otherLine = (await other.json() as { error: string }).error;
    expect(otherLine).toBe("Code is not ready. Ask an admin to check it in Settings, AI and media, Coding.");
    // The adult reads that the model cannot be checked and not what is wrong with it: both still say what to do.
    expect(barProblems(otherLine)).toEqual([]);
  });
  // A model that is still downloading says what to do next: asserted through the API in tests/stackCodingPieces.test.ts.
  test("the household is busy: the waiting line says what it waits for and that it starts by itself", async () => {
    __setSessionCapForTests(1);
    const a = owner(); const b = person(); const ca = clientFor(a); const cb = clientFor(b);
    wire(fakeStack([{ hang: true }, { hang: true }]));
    const ida = await make(ca); const idb = await make(cb);
    const ta = ((await (await send(ca, ida)).json()) as { turn_id: string }).turn_id; await settled();
    const tb = ((await (await send(cb, idb)).json()) as { turn_id: string }).turn_id; await settled();
    const line = (await (await cb.get(`/api/code/sessions/${idb}`)).json() as { waiting: { line: string } }).waiting.line;
    expect(line).toBe("Too many code sessions are running at once. This one starts by itself when another finishes, or tap Cancel.");
    expect(barProblems(line)).toEqual([]);
    await ca.post(`/api/code/sessions/${ida}/stop`); await turnFinished(ta);
    await until(() => turnState(tb) === "running"); await cb.post(`/api/code/sessions/${idb}/stop`); await turnFinished(tb);
  });
});

describe("R10: a model that never answers", () => {
  // No error arrives, so nothing but the turn's own time budget ends it (codingTurns.ts:356, 30 minutes by default, `coding.person.message_minutes`).
  // Pi's single commands have their own 300 second limit (codingAgentDefaults.ts:10) but a stalled model call has none, so the budget is the only end.
  test("the turn's time budget ends it: the exec is closed, the session is idle, and the transcript says it ran out of time", async () => {
    const boss = owner(); const client = clientFor(boss);
    let closed = false;
    const stack = fakeStack([{ lines: [say("thinking")], hang: true }]);
    const inner = stack.fetchFn;
    wire({ ...stack, fetchFn: (async (url: string, init?: RequestInit) => { init?.signal?.addEventListener("abort", () => { closed = true; }); return inner(url, init); }) as unknown as typeof fetch });
    const id = await make(client); __setBudgetMsForTests(80);
    const turn = ((await (await send(client, id)).json()) as { turn_id: string }).turn_id;
    await turnFinished(turn);
    expect(closed).toBe(true);
    const parts = listCodingMessages(boss.id, id).flatMap((m) => m.parts);
    expect(parts.at(-1)).toEqual({ type: "stopped", reason: "error", code: "timed_out" });
    const seen = await failureOf(client, id);
    expect(seen.state).toBe("idle");
  });
  // The session wire carries a plain sentence only for an error stop (failureLineOf in lib/codingSessions.ts), so an API reader gets the code `wall_clock` and no
  // what-and-what-next sentence. Needed: in lib/codingFailureCopy.ts add
  //   timed_out: "The model took too long to answer, so the work was stopped. Tap Retry, or ask an admin to check the AI engine."
  // and make lib/codingTurns.ts:478 write { type: "stopped", reason: "error", code: "timed_out" } when stopReason is "wall_clock".
  test("a stalled model reads as a plain sentence with the next step through GET /api/code/sessions/{id}", async () => {
    const boss = owner(); const client = clientFor(boss); wire(fakeStack([{ lines: [say("thinking")], hang: true }]));
    const id = await make(client); __setBudgetMsForTests(80);
    const sent = await send(client, id); const turn = ((await sent.json()) as { turn_id: string }).turn_id;
    await turnFinished(turn);
    const seen = await failureOf(client, id);
    expect(seen.state).toBe("idle");
    expect(seen.failure).toBe("The model took too long to answer, so the work was stopped. Tap Retry, or ask an admin to check the AI engine.");
    expect(barProblems(seen.failure!)).toEqual([]);
  });
});

describe("R10: the agent's version and the work folder", () => {
  // The hub sandbox runs whatever Pi the image holds: no version check exists on that path (nothing reads CODE_AGENT_MANIFEST.pi against the machine). Needed in
  // lib/codingPi.ts before the first round: run `pi --version` once per machine and throw new CodingTurnError("agent_unverified") on a mismatch; the copy line already exists.
  test("the hub sandbox refuses a Pi of the wrong version with the agent_unverified sentence", async () => {
    const boss = owner(); const client = clientFor(boss); wire(fakeStack([{ version: "9.9.9", exit: 0 }]));
    const id = await make(client); const sent = await send(client, id);
    await turnFinished(((await sent.json()) as { turn_id: string }).turn_id);
    const seen = await failureOf(client, id);
    expect(seen).toMatchObject({ state: "failed", failure: CODING_FAILURE_COPY.agent_unverified });
    expect(barProblems(seen.failure!)).toEqual([]);
  });
  // Disk full: lib/codingLocalFailureCopy.ts finds "No space left on device" in the agent's output and gives it its own sentence (more cases in code_local_r10_more.test.ts).
  test("a full work folder reads as a plain sentence with the next step, not as the agent quitting", async () => {
    const seen = await failedTurn({ stderr: "ENOSPC: no space left on device", exit: 1 });
    expect(seen.failure).toBe("The session's work folder is full, so the agent could not save its work. Free up room on this computer or delete files from the session, then tap Retry.");
    expect(barProblems(seen.failure!)).toEqual([]);
  });
});

describe("R10: the agent", () => {
  test("an agent that quits says so and offers Retry", async () => {
    const seen = await failedTurn({ lines: [say("working")], exit: 1 });
    expect(seen).toMatchObject({ state: "failed", failure: "The coding agent quit unexpectedly. Tap Retry." });
    expect(barProblems(seen.failure!)).toEqual([]);
  });
  test("a turn the agent could not finish never shows a code, a path or the engine's own words", async () => {
    const seen = await failedTurn({ stderr: "/Users/willow/secret-repo/node_modules/x: segfault in qwen3-14b-q4_k_m.gguf", exit: 139 });
    expect(seen.failure).toBe(CODING_FAILURE_COPY.agent_exit);
    expect(seen.failure).not.toMatch(/secret-repo|segfault|gguf|agent_exit/);
  });
});

describe("R10: a paired computer", () => {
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
    return { id, frames, ws, send: (frame: object) => ws.send(JSON.stringify(frame)) };
  }
  async function onComputer(hello: Record<string, unknown> = {}) {
    const boss = owner(); const adult = person(); const pc = await computer(boss, hello);
    grantAccess(boss, computerById(pc.id)!, { person_id: adult.id, level: "folders", folders: ["site"], approval: "ask_each" });
    wire(fakeStack([]), createComputerCodingAgent(async (who) => mintSessionKeyFor(who)));
    const client = clientFor(adult);
    const created = await client.post("/api/code/sessions", { title: "On the Studio", repo: { kind: "none", base_branch: "main", work_branch: "code/fix" }, environment_id: `computer:${pc.id}`, folder: "site" });
    expect(created.status).toBe(201);
    return { pc, client, id: ((await created.json()) as { id: string }).id };
  }

  test("a computer that went offline before the message is named, with how to wake it", async () => {
    const { pc, client, id } = await onComputer();
    pc.ws.close(); await until(() => channelOf(pc.id) === null || channelOf(pc.id) === undefined);
    const res = await send(client, id);
    expect(res.status).toBe(403);
    const said = (await res.json() as { error: string }).error;
    expect(said).toBe("That computer is not connected. Wake it, check its MaiPai helper is running, then send again.");
    expect(barProblems(said)).toEqual([]);
  });
  test("a computer that drops while the agent runs fails the turn with a wake-and-retry sentence", async () => {
    const { pc, client, id } = await onComputer();
    const sent = await send(client, id); expect(sent.status).toBe(202);
    await until(() => pc.frames.some((f) => f.t === "run"));
    pc.ws.close();
    await turnFinished(((await sent.json()) as { turn_id: string }).turn_id);
    const seen = await failureOf(client, id);
    expect(seen).toMatchObject({ state: "failed", failure: "Your computer lost its connection to Home. Wake it, check its MaiPai helper is running, then tap Retry." });
    expect(barProblems(seen.failure!)).toEqual([]);
  });
  test("a helper too old to run Pi is refused before anything is queued, with the update step", async () => {
    const { pc, client, id } = await onComputer({ protocol: 1 });
    const res = await send(client, id);
    expect(res.status).toBe(403);
    const said = (await res.json() as { error: string }).error;
    expect(said).toBe("That computer's MaiPai helper is too old to run Pi. Update the helper there, then send again.");
    expect(barProblems(said)).toEqual([]);
    expect(pc.frames.filter((f) => f.t === "run")).toEqual([]);
  });
  test("a helper that could not verify the agent's version says to install it again", async () => {
    const { pc, client, id } = await onComputer();
    const sent = await send(client, id);
    await until(() => pc.frames.some((f) => f.t === "run"));
    pc.send({ t: "refused", session_id: id, reason: "agent_unverified" });
    await turnFinished(((await sent.json()) as { turn_id: string }).turn_id);
    const seen = await failureOf(client, id);
    expect(seen.failure).toBe("The computer's helper could not check its coding agent, so nothing ran. Install the agent again on that computer, then tap Retry.");
    expect(barProblems(seen.failure!)).toEqual([]);
  });
  test("a refusal from the helper reads as the sentence for its reason, never the code", async () => {
    const { pc, client, id } = await onComputer();
    const sent = await send(client, id);
    await until(() => pc.frames.some((f) => f.t === "run"));
    pc.send({ t: "refused", session_id: id, reason: "sandbox_missing" });
    await turnFinished(((await sent.json()) as { turn_id: string }).turn_id);
    const seen = await failureOf(client, id);
    expect(seen.failure).toBe(CODING_FAILURE_COPY.sandbox_missing);
    expect(seen.failure).not.toContain("sandbox_missing");
  });
});

describe("R10: every sentence a failed turn can show meets the bar", () => {
  const entries = Object.entries(CODING_FAILURE_COPY) as Array<[string, string]>;
  test("the unknown-code line reads as a plain sentence too", () => {
    expect(codingFailureLine("not_a_code")).toBe("The agent stopped because of a problem on this computer. Tap Retry, or ask an admin to check Settings, AI and media, Coding.");
    expect(barProblems(codingFailureLine("not_a_code"))).toEqual([]);
  });
  for (const [code, sentence] of entries) {
    test(`${code}: no resource words, no model file names, and a next step`, () => {
      expect(barProblems(sentence)).toEqual([]);
      if (code.includes("_")) expect(sentence).not.toContain(code);
    });
  }
});
