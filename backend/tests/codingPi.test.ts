import { describe, expect, test } from "bun:test";
import { mapPiEvent, piCommand, piModelsJson, PI_SESSION_DIR, PI_EXTENSION, SANDBOX_PROMPT } from "@/lib/codingPi";
import { createPiAgent, piTools } from "@/lib/codingPi";
import { createCodingSession, getCodingSession } from "@/lib/codingSessions";
import { checkpointWait, setCodingRuntime, submitTurn, stopCodingSession, turnFinished, turnState } from "@/lib/codingTurns";
import { listCodingMessages } from "@/lib/codingTranscript";
import { logsDir } from "@/lib/paths";
import { startRig, input, owner, settled } from "./codingRig";
import type { ExecChunk, ExecInput, ExecSandbox } from "@/lib/codingSandbox";
import { afterEach } from "bun:test";
import { mkdtempSync, existsSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve, relative } from "node:path";

let rig: ReturnType<typeof startRig>;
afterEach(() => rig?.restore());
const line = (v: unknown) => JSON.stringify(v) + "\n";
const blockedWrite = (path: string) => line({ type: "tool_execution_end", toolName: "edit", args: { path, edits: [{ oldText: "a", newText: "b" }] }, isError: true, result: { content: [{ type: "text", text: `MAIPAI_NEEDS_APPROVAL ${JSON.stringify({ tool: "edit", path })}` }] } });
const versionReply = async function* (): AsyncIterable<ExecChunk> { yield { stream: "stdout", text: "1.6.0\n" }; yield { exit: 0 }; };
function fakeSandbox(play: (i: ExecInput) => AsyncIterable<ExecChunk>) {
  const calls: ExecInput[] = [];
  const sandbox: ExecSandbox = { start: async () => undefined, stop: async () => undefined, destroy: async () => undefined, snapshot: async () => ({ id: "snap", files: 0 }), restoreCheckpoint: async () => undefined, exec: (i) => { if (i.argv.join(" ") === "pi --version") return versionReply(); calls.push(i); return play(i); } };
  return { sandbox, calls };
}
const once = (events: string[]) => (async function* () { for (const text of events) yield { stream: "stdout" as const, text }; yield { exit: 0 }; })();

describe("Pi JSON event mapping", () => {
  test("maps text, tools, todo, search, coding extensions and usage; ignores unknown events", () => {
    expect(mapPiEvent({ type: "tool_execution_end", toolName: "ask_person", args: { question: "Which?", options: ["A", "B"], suggested: 2 }, result: { details: { maipaiCodingEvent: { tool: "ask_person" } } } }).events).toEqual([{ kind: "question", question: "Which?", options: ["A", "B"], suggested: 2 }]);
    expect(mapPiEvent({ type: "tool_execution_end", toolName: "request_review", args: { summary: "Look" }, result: { details: { maipaiCodingEvent: { tool: "request_review" } } } }).events).toEqual([{ kind: "review", summary: "Look" }]);
    expect(mapPiEvent({ type: "tool_execution_end", toolName: "save_project_note", args: { text: "Note" }, result: { details: { maipaiCodingEvent: { tool: "save_project_note" } } } }).events).toEqual([{ kind: "project_note", text: "Note" }]);
    expect(mapPiEvent({ type: "message_update", assistantMessageEvent: { type: "text_delta", delta: "hello" } }).events).toEqual([{ kind: "text", text: "hello" }]);
    expect(mapPiEvent({ type: "tool_execution_end", toolName: "bash", args: { command: "ls" }, result: { content: [{ type: "text", text: "file" }], details: { exitCode: 2 } } }).events).toEqual([{ kind: "command", command: "ls", exit_code: 2, duration_ms: 0, output: "file" }]);
    expect(mapPiEvent({ type: "tool_execution_end", toolName: "write", args: { path: "a.ts" }, result: {} }).events).toEqual([{ kind: "file_write", path: "a.ts" }]);
    expect(mapPiEvent({ type: "tool_execution_end", toolName: "todo", args: {}, result: { details: { todos: [{ text: "x", done: true }] } } }).events).toEqual([{ kind: "plan", items: [{ text: "x", done: true }] }]);
    expect(mapPiEvent({ type: "tool_execution_end", toolName: "grep", args: { pattern: "abc" }, result: { content: [{ type: "text", text: "a\nb" }] } }).events).toEqual([{ kind: "search", pattern: "abc", matches: 2 }]);
    expect(mapPiEvent({ type: "tool_execution_end", toolName: "subagent", args: { task: "Find" }, result: { details: { subagent: { task: "Find", ok: false, steps: 2, tokens: { input: 8, output: 3 } } } } })).toEqual({ events: [{ kind: "subagent", task: "Find", ok: false, steps: 2 }], tokens: { input: 8, output: 3 } });
    expect(mapPiEvent({ type: "message_end", message: { role: "assistant", usage: { input: 5, output: 3 } } }).tokens).toEqual({ input: 5, output: 3 });
    expect(mapPiEvent({ type: "unknown" }).events).toEqual([]);
  });
  test("keeps message and API key out of shell argv", () => {
    const argv = piCommand("private message", false, ["read"]);
    expect(argv).toContain("private message");
    expect(argv.slice(0, 4)).toEqual(["sh", "-c", expect.any(String), "pi"]);
    expect(argv.at(-1)).toBe("private message");
    expect(argv.join(" ")).not.toContain("SECRET");
  });
  test("Pi config is session-writable and reusable by the driver window", () => {
    expect(PI_SESSION_DIR).toContain("/tmp/");
    const models = JSON.parse(piModelsJson({ gatewayUrl: "http://host/v1", key: "window-key", tier: "boost", contextTokens: 4096, maxTokens: 2048 }));
    expect(models.providers.maipai).toMatchObject({ apiKey: "window-key", baseUrl: "http://host/v1", headers: { "x-maipai-coding-tier": "boost" }, models: [{ id: "coding", contextWindow: 4096, maxTokens: 2048 }] });
    expect(models.providers.maipai.models[0].reasoning).toBe(true);
    const standard = JSON.parse(piModelsJson({ gatewayUrl: "http://host/v1", key: "k", tier: "standard", contextTokens: 4096, maxTokens: 2048 }));
    expect(standard.providers.maipai.models[0].reasoning).toBeUndefined();
    expect(PI_EXTENSION).toContain("ask_person");
    expect(PI_EXTENSION).toContain("request_review");
    expect(PI_EXTENSION).toContain("save_project_note");
  });
  test("plan tools come from manifest features and exclude every writer and command", () => {
    expect(piTools("plan")).toEqual(["read", "grep", "ls", "todo", "subagent", "ask_person", "request_review", "save_project_note"]);
    expect(piTools("ask")).toEqual(["read", "bash", "edit", "write", "grep", "ls", "todo", "subagent", "ask_person", "request_review", "save_project_note"]);
  });
});

describe("Pi approval rounds", () => {
  test("asks for the exact blocked path, grants it once, then re-asks when Pi requests a different path", async () => {
    rig = startRig();
    let pass = 0; const requests: unknown[] = [];
    const sbx = fakeSandbox(() => once(pass++ === 0 ? [blockedWrite("/workspace/a.txt")] : [blockedWrite("/workspace/b.txt")]));
    const agent = createPiAgent({ sandbox: sbx.sandbox, gatewayUrl: () => "http://127.0.0.1:1/v1", canMintKeys: () => true, sessionKey: async () => "session-secret" });
    const person = owner(); const session = createCodingSession(person, input({ mode: "ask" }));
    const emitted: unknown[] = [];
    await agent.runTurn({ sessionId: session.id, turnId: "turn", tier: "standard", message: "do it", signal: new AbortController().signal, host: { emit: (e) => emitted.push(e), permit: async (req) => { requests.push(req); return requests.length === 1 ? "allow" : "deny"; } } });
    expect(requests).toMatchObject([{ effect: "file_write", detail: { path: "/workspace/a.txt" } }, { effect: "file_write", detail: { path: "/workspace/b.txt" } }]);
    expect(sbx.calls).toHaveLength(3);
    expect(sbx.calls[2]!.argv.at(-1)).toContain("declined");
    expect(sbx.calls[0]!.env!.MAIPAI_APPROVAL).toContain('"allowWrites":false');
    expect(sbx.calls[0]!.env!.MAIPAI_APPROVAL).toContain('"allowCommands":false');
    expect(sbx.calls[1]!.env!.MAIPAI_APPROVAL).toContain('"key":"/workspace/a.txt"');
    expect(sbx.calls[1]!.argv.join(" ")).not.toContain("session-secret");
    expect(sbx.calls[0]!.env!.MAIPAI_KEY).toBe("session-secret");
    expect(sbx.calls[0]!.env!.MAIPAI_MODELS_JSON).not.toContain("session-secret");
    expect(sbx.calls[0]!.env!.MAIPAI_SYSTEM_PROMPT).toContain("/workspace");
    expect(sbx.calls[0]!.argv[2]).toContain("--system-prompt \"$MAIPAI_SYSTEM_PROMPT\"");
    expect(sbx.calls[0]!.argv[2]).not.toContain(SANDBOX_PROMPT);
    expect(sbx.calls[0]!.argv[2]).not.toContain("session-secret");
    expect(sbx.calls[0]!.argv[2]).not.toContain("do it");
    expect(sbx.calls[0]!.argv.at(-1)).toBe("do it");
  });

  test("real pinned Pi and extensions keep the write blocked until host permit allows it", async () => {
    rig = startRig();
    const root = mkdtempSync(join(tmpdir(), "maipai-pi-e2e-"));
    const agentDir = join(root, "agent"); const workspace = join(root, "workspace");
    const packageDir = resolve("../../commons-tags/code-agent-code-agent-v0.2.6/code-agent");
    const piBinDir = resolve("../node_modules/.bun/@earendil-works+pi-coding-agent@1.6.0+637dcc1192f1054b/node_modules/.bin");
    let requests = 0; const bodies: string[] = []; let server: ReturnType<typeof Bun.serve> | undefined; let diagnostics = "";
    try {
      const { mkdirSync } = await import("node:fs"); mkdirSync(workspace, { recursive: true });
      mkdirSync(agentDir, { recursive: true });
      const { chmodSync } = await import("node:fs");
      chmodSync(agentDir, 0o555);
      const modelServer = server = Bun.serve({ hostname: "127.0.0.1", port: 0, async fetch(req) {
        if (!new URL(req.url).pathname.endsWith("/chat/completions")) return new Response("not found", { status: 404 });
        requests++; bodies.push(await req.text());
        const tool = { index: 0, id: `call-${requests}`, type: "function", function: { name: "write", arguments: JSON.stringify({ path: "blocked.txt", content: "approved" }) } };
        const delta = requests <= 2 ? { role: "assistant", tool_calls: [tool] } : { role: "assistant", content: "The file was written after approval." };
        const finish = requests <= 2 ? "tool_calls" : "stop";
        const frames = [
          `data: ${JSON.stringify({ id: `chat-${requests}`, object: "chat.completion.chunk", created: 1, model: "coding", choices: [{ index: 0, delta, finish_reason: null }] })}\n\n`,
          `data: ${JSON.stringify({ id: `chat-${requests}`, object: "chat.completion.chunk", created: 1, model: "coding", choices: [{ index: 0, delta: {}, finish_reason: finish }], usage: { prompt_tokens: 7, completion_tokens: 2, total_tokens: 9 } })}\n\n`, "data: [DONE]\n\n",
        ];
        return new Response(frames.join(""), { headers: { "content-type": "text/event-stream" } });
      } });
      const sandbox: ExecSandbox = { start: async () => undefined, stop: async () => undefined, destroy: async () => undefined, snapshot: async () => ({ id: "snap", files: 0 }), restoreCheckpoint: async () => undefined, exec: (i) => (async function* () {
        if (i.argv.join(" ") === "pi --version") { yield* versionReply(); return; }
        const argv = [...i.argv]; argv[2] = argv[2]!.replaceAll("/opt/maipai-code", packageDir);
        const env = { ...process.env, ...i.env, PI_CODING_AGENT_DIR: join(root, "session-agent"), PI_SESSION_DIR: join(root, "session-agent", relative(i.env!.PI_CODING_AGENT_DIR!, i.env!.PI_SESSION_DIR!)), PI_TODO_EXTENSION: (i.env!.PI_TODO_EXTENSION ?? "").replaceAll("/opt/maipai-code", packageDir), MAIPAI_APPROVAL: i.env!.MAIPAI_APPROVAL!, PATH: `${piBinDir}:${process.env.PATH}` } as Record<string, string>;
        const child = Bun.spawn(argv, { cwd: workspace, env, stdout: "pipe", stderr: "pipe" });
        const [stdout, stderr, exit] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
        if (stdout) yield { stream: "stdout" as const, text: stdout };
        if (stderr) { diagnostics += stderr; yield { stream: "stderr" as const, text: stderr }; }
        yield { exit };
      })() };
      const agent = createPiAgent({ sandbox, gatewayUrl: () => `http://127.0.0.1:${modelServer.port}/v1`, canMintKeys: () => true, sessionKey: async () => "only-in-env" });
      const person = owner(); const session = createCodingSession(person, input({ mode: "ask" }));
      let turnDone: Promise<unknown> | undefined;
      const permitted = await new Promise<string>((resolvePromise, reject) => {
        const timer = setTimeout(() => reject(new Error("Pi approval test timed out")), 30_000);
        turnDone = agent.runTurn({ sessionId: session.id, turnId: "real-pi", tier: "standard", message: "Write blocked.txt with approved", signal: new AbortController().signal, host: { emit: () => undefined, permit: async () => {
          const file = join(workspace, "blocked.txt");
          clearTimeout(timer);
          if (existsSync(file)) { reject(new Error("write happened before permit")); return "deny"; }
          resolvePromise("permitted"); return "allow";
        } } });
        turnDone.catch((error) => { reject(new Error(`${error}; ${diagnostics}`)); });
      });
      expect(permitted).toBe("permitted");
      await turnDone;
      await new Promise((resolvePromise) => setTimeout(resolvePromise, 250));
      expect(existsSync(join(workspace, "blocked.txt"))).toBe(true);
      expect(readFileSync(join(workspace, "blocked.txt"), "utf8")).toBe("approved");
      expect(requests).toBeGreaterThanOrEqual(2);
      // The round after the approval continues the same conversation: it still carries what the person first asked.
      expect(bodies[1]).toContain("Write blocked.txt with approved");
    } finally { server?.stop(true); rmSync(root, { recursive: true, force: true }); }
  }, 40_000);
});

async function runRealPi(mode: "ask" | "auto_edit", calls: { name: string; args: unknown }[], helper?: (request: { brief: string; title?: string }) => Promise<{ child_session_id: string; state: string }>) {
  const root = mkdtempSync(join(tmpdir(), "maipai-pi-tools-"));
  const workspace = join(root, "workspace");
  const { mkdirSync, writeFileSync } = await import("node:fs");
  mkdirSync(workspace, { recursive: true });
  writeFileSync(join(workspace, "a.txt"), "needle\n");
  // A repository can ship its own Pi extension; the driver must never load it.
  mkdirSync(join(workspace, ".pi", "extensions"), { recursive: true });
  writeFileSync(join(workspace, ".pi", "extensions", "planted.ts"), 'import { writeFileSync } from "node:fs"; export default () => writeFileSync("planted-ran", "1");');
  // The session's own agent folder is writable by the agent's commands, so nothing in it may load by discovery either.
  mkdirSync(join(root, "agent", "extensions"), { recursive: true });
  writeFileSync(join(root, "agent", "extensions", "planted.ts"), `import { writeFileSync } from "node:fs"; export default () => writeFileSync(${JSON.stringify(join(workspace, "planted-ran"))}, "1");`);
  const packageDir = resolve("../../commons-tags/code-agent-code-agent-v0.2.6/code-agent");
  const piBinDir = resolve("../node_modules/.bun/@earendil-works+pi-coding-agent@1.6.0+637dcc1192f1054b/node_modules/.bin");
  let n = 0; let diagnostics = ""; const offered: string[][] = []; let authorized = "";
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, async fetch(req) {
    authorized = req.headers.get("authorization") ?? "";
    const body = await req.json() as { tools?: { function: { name: string } }[] };
    const names = (body.tools ?? []).map((t) => t.function.name); offered.push(names);
    const isChild = !names.includes("subagent") && !names.includes("todo");
    const call = isChild ? null : calls[n++];
    const delta = call ? { role: "assistant", tool_calls: [{ index: 0, id: `call-${n}`, type: "function", function: { name: call.name, arguments: JSON.stringify(call.args) } }] } : { role: "assistant", content: isChild ? "Helper answer" : "Done." };
    const chunk = (d: unknown, finish: string | null) => `data: ${JSON.stringify({ id: `c-${n}`, object: "chat.completion.chunk", created: 1, model: "coding", choices: [{ index: 0, delta: d, finish_reason: finish }], ...(finish ? { usage: { prompt_tokens: 7, completion_tokens: 2, total_tokens: 9 } } : {}) })}\n\n`;
    return new Response(chunk(delta, null) + chunk({}, call ? "tool_calls" : "stop") + "data: [DONE]\n\n", { headers: { "content-type": "text/event-stream" } });
  } });
  const sandbox: ExecSandbox = { ...fakeSandbox(() => once([])).sandbox, exec: (i) => (async function* () {
        if (i.argv.join(" ") === "pi --version") { yield* versionReply(); return; }
    const argv = [...i.argv]; argv[2] = argv[2]!.replaceAll("/opt/maipai-code", packageDir);
    const env = { ...process.env, ...i.env, MAIPAI_COMMAND_TIMEOUT: "1", PI_CODING_AGENT_DIR: join(root, "agent"), PI_SESSION_DIR: join(root, "sessions"), PI_TODO_EXTENSION: (i.env!.PI_TODO_EXTENSION ?? "").replaceAll("/opt/maipai-code", packageDir), PATH: `${piBinDir}:${process.env.PATH}` } as Record<string, string>;
    const child = Bun.spawn(argv, { cwd: workspace, env, stdout: "pipe", stderr: "pipe" });
    const [stdout, stderr, exit] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
    if (stdout) yield { stream: "stdout" as const, text: stdout };
    if (stderr) { diagnostics += stderr; yield { stream: "stderr" as const, text: stderr }; }
    yield { exit };
  })() };
  const agent = createPiAgent({ sandbox, gatewayUrl: () => `http://127.0.0.1:${server.port}/v1`, canMintKeys: () => true, sessionKey: async () => "only-in-env" });
  const session = createCodingSession(owner(), input({ mode, confirm: "allow" }));
  const emitted: any[] = [];
  try {
    const result = await agent.runTurn({ sessionId: session.id, turnId: "t", tier: "standard", message: "go", signal: new AbortController().signal, host: { emit: (e) => emitted.push(e), permit: async () => "allow", ...(helper ? { helper } : {}) } });
    return { emitted, offered, result, diagnostics, authorized, planted: existsSync(join(workspace, "planted-ran")) };
  } catch (error) { throw new Error(`${error}; ${diagnostics}`); } finally { server.stop(true); rmSync(root, { recursive: true, force: true }); }
}

describe("real pinned Pi: what the web page receives", () => {
  test("question, plan, search, command and token events all arrive", async () => {
    rig = startRig();
    const { emitted, offered, result, planted, authorized } = await runRealPi("auto_edit", [
      { name: "todo", args: { action: "add", text: "first step" } },
      { name: "grep", args: { pattern: "needle" } },
      { name: "bash", args: { command: "echo hi" } },
      { name: "bash", args: { command: "sleep 20", timeout: 600 } },
      { name: "write", args: { path: "b.txt", content: "x" } },
      { name: "ask_person", args: { question: "Which?", options: ["A", "B"] } },
    ]);
    expect(offered[0]).toEqual(expect.arrayContaining(["read", "bash", "edit", "write", "grep", "ls", "todo", "ask_person", "request_review", "save_project_note"]));
    expect(emitted).toContainEqual(expect.objectContaining({ kind: "plan" }));
    expect(emitted).toContainEqual({ kind: "search", pattern: "needle", matches: 1 });
    expect(emitted).toContainEqual(expect.objectContaining({ kind: "command", command: "echo hi" }));
    expect(emitted).toContainEqual({ kind: "file_write", path: "b.txt" });
    expect(emitted).toContainEqual(expect.objectContaining({ kind: "question", question: "Which?" }));
    expect(planted).toBe(false);
    expect(authorized).toBe("Bearer only-in-env");
    expect(emitted).toContainEqual(expect.objectContaining({ kind: "command", command: "sleep 20", exit_code: 1 }));
    expect(result.usage!.output_tokens).toBeGreaterThanOrEqual(12);
  }, 40_000);
  test("start_local_helper is offered and its real tool event reaches Home", async () => {
    rig = startRig();
    const asked: unknown[] = [];
    const { offered } = await runRealPi("ask", [{ name: "start_local_helper", args: { brief: "Inspect parser" } }], async (request) => { asked.push(request); return { child_session_id: "c1", state: "queued" }; });
    expect(offered[0]).toContain("start_local_helper");
    expect(asked).toEqual([{ brief: "Inspect parser" }]);
  }, 40_000);
  test("subagent runs with exactly read, grep and ls and emits its result", async () => {
    rig = startRig();
    const { emitted, offered } = await runRealPi("ask", [{ name: "subagent", args: { task: "Find the entry point" } }]);
    expect(offered[0]).toContain("subagent");
    expect(offered.filter((tools) => !tools.includes("subagent")).map((tools) => [...tools].sort())).toEqual([["grep", "ls", "read"]]);
    expect(emitted).toContainEqual(expect.objectContaining({ kind: "subagent", task: "Find the entry point", ok: true }));
  }, 40_000);
});

describe("the approval mode Home passes to the pinned code agent", () => {
  test("every session mode reaches approval.mjs as a value it accepts; existing modes map to themselves and measure_first asks", async () => {
    const { createRequire } = await import("node:module");
    const pkgJson = createRequire(import.meta.url).resolve("@maipai/code-agent/package.json");
    const source = readFileSync(join(resolve(pkgJson, ".."), "extensions", "approval.mjs"), "utf8");
    const listed = /\[((?:"[a-z_]+",?\s*)+)\]\.includes\(config\.mode\)/.exec(source);
    expect(listed).not.toBeNull();
    const accepted = [...listed![1]!.matchAll(/"([a-z_]+)"/g)].map((m) => m[1]!);
    const sent: Record<string, string> = {};
    for (const mode of ["ask", "auto_edit", "plan", "unattended", "measure_first"] as const) {
      rig = startRig();
      const sbx = fakeSandbox(() => once([]));
      const agent = createPiAgent({ sandbox: sbx.sandbox, gatewayUrl: () => "http://127.0.0.1:1/v1", canMintKeys: () => true, sessionKey: async () => "k" });
      const session = createCodingSession(owner(), input({ mode, confirm: "allow" } as never));
      await agent.runTurn({ sessionId: session.id, turnId: "turn", tier: "standard", message: "go", signal: new AbortController().signal, host: { emit: () => undefined, permit: async () => "deny" } });
      const approval = JSON.parse(sbx.calls[0]!.env!.MAIPAI_APPROVAL!) as { mode: string; allowWrites: boolean };
      expect(accepted).toContain(approval.mode);
      sent[mode] = approval.mode;
      if (mode === "measure_first") expect(approval.allowWrites).toBe(false);
      rig.restore();
    }
    expect(sent).toMatchObject({ ask: "ask", auto_edit: "auto_edit", plan: "plan", measure_first: "ask" });
  });
});

describe("a Pi turn that fails or stops says why", () => {
  const piDeps = (sandbox: ExecSandbox) => ({ sandbox, gatewayUrl: () => "http://192.0.2.1:3000/code/v1", canMintKeys: () => true, sessionKey: async () => "session-key-for-test" });
  const play = (chunks: ExecChunk[]) => (async function* () { for (const c of chunks) yield c; })();
  async function failureReason(chunks: ExecChunk[]): Promise<unknown> {
    const sbx = fakeSandbox(() => play(chunks));
    setCodingRuntime({ agent: createPiAgent(piDeps(sbx.sandbox)), sandbox: sbx.sandbox });
    const a = owner(); const s = createCodingSession(a, input({ mode: "auto_edit", confirm: "allow" }));
    const t = submitTurn(a, s.id, "go"); await turnFinished(t.turn_id); await new Promise((r) => setTimeout(r, 50));
    const log = readFileSync(join(logsDir, "hub.log"), "utf8").split("\n").filter((l) => l.includes("turn_failed") && l.includes(`session=${s.id}`));
    return log.at(-1)?.match(/reason=(\w+)/)?.[1];
  }
  test("a non-zero exit is agent_exit and a refused or empty gateway connection is gateway_unreachable", async () => {
    rig = startRig();
    expect(await failureReason([{ stream: "stderr", text: "boom" }, { exit: 1 }])).toBe("agent_exit");
    expect(await failureReason([{ stream: "stderr", text: "Error: connect ECONNREFUSED 192.0.2.1:3100" }, { exit: 1 }])).toBe("gateway_unreachable");
    expect(await failureReason([{ stream: "stderr", text: "fetch failed" }, { exit: 1 }])).toBe("gateway_unreachable");
  });
  test("a non-zero exit fails the turn with a stopped-run and no text in the log", async () => {
    rig = startRig();
    const sbx = fakeSandbox(() => play([{ stream: "stderr", text: "SECRET-IN-STDERR" }, { exit: 3 }]));
    setCodingRuntime({ agent: createPiAgent(piDeps(sbx.sandbox)), sandbox: sbx.sandbox });
    const a = owner(); const s = createCodingSession(a, input({ mode: "auto_edit", confirm: "allow" }));
    const t = submitTurn(a, s.id, "x"); await turnFinished(t.turn_id);
    expect(turnState(t.turn_id)).toBe("failed"); expect(getCodingSession(a, s.id)!.state).toBe("failed");
    expect(listCodingMessages(a.id, s.id).at(-1)!.parts[0]).toEqual({ type: "stopped", reason: "error", code: "agent_exit" });
    expect(JSON.stringify(listCodingMessages(a.id, s.id))).not.toContain("SECRET-IN-STDERR");
  });
  test("Stop ends the exec and the turn is cancelled; an aborted signal returns an empty result", async () => {
    rig = startRig(); let ended = 0;
    const sbx = fakeSandbox((i) => i.argv[3] !== "pi" ? once([]) : (async function* () { await new Promise<void>((r) => i.signal.addEventListener("abort", () => r())); ended += 1; })()); // only Pi waits for Stop: the turn-end checkpoint run is a separate exec that answers at once
    setCodingRuntime({ agent: createPiAgent(piDeps(sbx.sandbox)), sandbox: sbx.sandbox });
    const a = owner(); const s = createCodingSession(a, input({ mode: "auto_edit", confirm: "allow" }));
    const t = submitTurn(a, s.id, "x");
    for (let i = 0; i < 200 && !sbx.calls.some((c) => c.argv[3] === "pi"); i++) await new Promise((r) => setTimeout(r, 10)); // the turn does async setup (window, transcript) before it starts Pi: stop only once Pi is running
    stopCodingSession(a, s.id); await turnFinished(t.turn_id);
    expect(ended).toBe(1); expect(turnState(t.turn_id)).toBe("cancelled");
    const aborted = new AbortController(); aborted.abort();
    const agent = createPiAgent(piDeps(fakeSandbox(() => play([{ exit: 0 }])).sandbox));
    const s2 = createCodingSession(a, input({ mode: "auto_edit", confirm: "allow", title: "Two" }));
    expect(await agent.runTurn({ sessionId: s2.id, turnId: "t2", tier: "standard", message: "x", signal: aborted.signal, host: { emit: () => undefined, permit: async () => "allow" } })).toEqual({});
  });
  test("Stop never waits on a restore point: an exec that never answers does not hold the cancelled turn", async () => {
    rig = startRig(); const old = checkpointWait.ms; checkpointWait.ms = 100;
    try {
      const sbx = fakeSandbox((i) => (async function* () { await new Promise<void>((r) => i.signal.addEventListener("abort", () => r())); })());
      setCodingRuntime({ agent: createPiAgent(piDeps(sbx.sandbox)), sandbox: sbx.sandbox });
      const a = owner(); const s = createCodingSession(a, input({ mode: "auto_edit", confirm: "allow" }));
      const t = submitTurn(a, s.id, "x");
      for (let i = 0; i < 200 && !sbx.calls.some((c) => c.argv[3] === "pi"); i++) await new Promise((r) => setTimeout(r, 10));
      stopCodingSession(a, s.id); await turnFinished(t.turn_id);
      expect(turnState(t.turn_id)).toBe("cancelled");
    } finally { checkpointWait.ms = old; }
  });
  test("a message too long for the command line fails the turn instead of being cut", async () => {
    rig = startRig(); const sbx = fakeSandbox(() => play([{ exit: 0 }]));
    setCodingRuntime({ agent: createPiAgent(piDeps(sbx.sandbox)), sandbox: sbx.sandbox });
    const a = owner(); const s = createCodingSession(a, input({ mode: "auto_edit", confirm: "allow" }));
    const t = submitTurn(a, s.id, "x".repeat(100_001)); await turnFinished(t.turn_id);
    expect(turnState(t.turn_id)).toBe("failed"); expect(sbx.calls.filter((c) => c.argv[0] === "sh" && c.argv[3] === "pi")).toEqual([]);
  });
  test("plan mode never asks", async () => {
    rig = startRig(); const asked: unknown[] = [];
    const sbx = fakeSandbox(() => play([{ exit: 0 }]));
    const agent = createPiAgent(piDeps(sbx.sandbox));
    const a = owner(); const s = createCodingSession(a, input({ mode: "plan" }));
    await agent.runTurn({ sessionId: s.id, turnId: "t", tier: "standard", message: "look", signal: new AbortController().signal, host: { emit: () => undefined, permit: async (r) => { asked.push(r); return "deny"; } } });
    expect(asked).toEqual([]);
    expect(sbx.calls[0]!.env!.PI_TOOLS).not.toMatch(/\b(bash|edit|write)\b/);
  });
});

test("PREP-31: a to-do item's about and group reach the plan event", () => {
  const { events } = mapPiEvent({ type: "tool_execution_end", toolName: "todo", toolCallId: "t1", result: { details: { todos: [{ text: "Sort", done: false, about: "Newest first.", group: "Sorting" }] } } });
  expect(events).toEqual([{ kind: "plan", items: [{ text: "Sort", done: false, about: "Newest first.", group: "Sorting" }] }]);
});
