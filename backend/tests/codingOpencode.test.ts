// CODE-AGENT-01 slice three: the OpenCode driver over a fake exec sandbox. The event shapes follow OpenCode's JSON run output as documented and are NOT checked
// against a real OpenCode here (opt-in at the bottom, MAIPAI_REAL_OPENCODE=1 with a real sandbox).
import { afterEach, describe, expect, test } from "bun:test";
import { CodingSessionError, createCodingSession, getCodingSession } from "@/lib/codingSessions";
import { __setBudgetMsForTests, setCodingRuntime, submitTurn, stopCodingSession, turnFinished, turnState } from "@/lib/codingTurns";
import { createOpenCodeAgent, mapOpenCodeEvent, openCodeConfig, type OpenCodeDeps } from "@/lib/codingOpencode";
import { listCodingMessages } from "@/lib/codingTranscript";
import { listCodingEvents } from "@/lib/codingEvents";
import { answerHostRequest, pendingRequestsFor } from "@/lib/codingBridge";
import type { ExecChunk, ExecInput, ExecSandbox } from "@/lib/codingSandbox";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { logsDir } from "@/lib/paths";
import { input, owner, settled, startRig } from "./codingRig";

let rig: ReturnType<typeof startRig>;
afterEach(() => rig?.restore());
const line = (o: unknown) => JSON.stringify(o) + "\n";
const bash = (command: string, exit = 0) => line({ type: "tool_use", part: { tool: "bash", state: { status: "completed", input: { command }, metadata: { exit }, time: { start: 100, end: 160 } } } });

/** A sandbox whose exec plays a script and records what it was asked. */
function execSandbox(script: (i: ExecInput) => AsyncIterable<ExecChunk>) {
  const execs: ExecInput[] = []; const events: string[] = [];
  const sandbox: ExecSandbox = {
    start: async ({ sessionId }) => { events.push(`start:${sessionId}`); }, stop: async () => undefined, destroy: async () => undefined,
    snapshot: async ({ label }) => { events.push(`snapshot:${label}`); return { id: `snap-${events.length}`, files: 2 }; },
    restoreCheckpoint: async ({ checkpointId }) => { events.push(`restore:${checkpointId}`); },
    // The Changes read after a turn (codingChanges.ts) is not an agent run: it runs `sh`, so it is not recorded here.
    exec: (i) => { if (i.argv[0] === "sh") return (async function* () { yield { exit: 1 }; })(); execs.push(i); return script(i); },
  };
  return { sandbox, execs, events };
}
const deps = (sandbox: ExecSandbox, over: Partial<OpenCodeDeps> = {}): OpenCodeDeps => ({ sandbox, gatewayUrl: () => "http://192.0.2.1:3000/code/v1", canMintKeys: () => true, sessionKey: async () => "session-key-for-test", ...over });
function wire(sbx: ReturnType<typeof execSandbox>, over: Partial<OpenCodeDeps> = {}) {
  setCodingRuntime({ agent: createOpenCodeAgent(deps(sbx.sandbox, over)), sandbox: sbx.sandbox });
}
/** The failure's reason code, which the log and the app tell apart (gateway_unreachable vs agent_exit). */
async function failureReason(chunks: ExecChunk[], gateway?: { ensure(): Promise<boolean>; release(): void }): Promise<unknown> {
  const sbx = execSandbox(() => play(chunks));
  setCodingRuntime({ agent: createOpenCodeAgent(deps(sbx.sandbox)), sandbox: sbx.sandbox, ...(gateway ? { gateway } : {}) });
  const a = owner(); const s = createCodingSession(a, input({ mode: "auto_edit", confirm: "allow" }));
  const t = submitTurn(a, s.id, "go"); await turnFinished(t.turn_id); await new Promise((r) => setTimeout(r, 50));
  const log = readFileSync(join(logsDir, "hub.log"), "utf8").split("\n").filter((l) => l.includes("turn_failed") && l.includes(`session=${s.id}`));
  return log.at(-1)?.match(/reason=(\w+)/)?.[1];
}
async function* play(chunks: ExecChunk[]) { for (const c of chunks) yield c; }

describe("event mapping", () => {
  test("text, bash, edit, plan, fetch and token events map; unknown and unfinished events give nothing", () => {
    expect(mapOpenCodeEvent({ type: "text", part: { text: "hi" } }).events).toEqual([{ kind: "text", text: "hi" }]);
    expect(mapOpenCodeEvent({ type: "tool_use", part: { tool: "bash", state: { status: "completed", input: { command: "ls" }, metadata: { exit: 2 }, time: { start: 1, end: 11 } } } }).events).toEqual([{ kind: "command", command: "ls", exit_code: 2, duration_ms: 10 }]);
    expect(mapOpenCodeEvent({ type: "tool_use", part: { tool: "edit", state: { status: "completed", input: { filePath: "a.ts" } } } }).events).toEqual([{ kind: "file_write", path: "a.ts" }]);
    expect(mapOpenCodeEvent({ type: "tool_use", part: { tool: "todowrite", state: { status: "completed", input: { todos: [{ content: "x", status: "completed" }, { content: "y", status: "pending" }] } } } }).events).toEqual([{ kind: "plan", items: [{ text: "x", done: true }, { text: "y", done: false }] }]);
    expect(mapOpenCodeEvent({ type: "tool_use", part: { tool: "webfetch", state: { status: "completed", input: {} } } }).events).toEqual([{ kind: "external_read" }]);
    expect(mapOpenCodeEvent({ type: "step_finish", part: { tokens: { input: 5, output: 3 } } }).tokens).toEqual({ input: 5, output: 3 });
    expect(mapOpenCodeEvent({ type: "tool_use", part: { tool: "bash", state: { status: "running", input: {} } } }).events).toEqual([]);
    expect(mapOpenCodeEvent({ type: "mystery", part: {} }).events).toEqual([]); expect(mapOpenCodeEvent(null).events).toEqual([]); expect(mapOpenCodeEvent("x").events).toEqual([]);
  });
  test("the config points at the gateway with the key and tier, turns permissions on and off, and always denies web fetches", () => {
    const c = JSON.parse(openCodeConfig({ gatewayUrl: "http://192.0.2.1:3000/code/v1", key: "k", tier: "boost", allowEdit: true, allowBash: false }));
    expect(c.provider.maipai.options).toMatchObject({ baseURL: "http://192.0.2.1:3000/code/v1", apiKey: "k", headers: { "x-maipai-coding-tier": "boost" } });
    expect(c.permission).toEqual({ edit: "allow", bash: "ask", webfetch: "deny" }); expect(c.autoupdate).toBe(false); expect(c.share).toBe("disabled");
  });
});

describe("the OpenCode config", () => {
  test("no separate title request, and the permissions are unchanged", () => {
    const cfg = JSON.parse(openCodeConfig({ gatewayUrl: "http://192.0.2.1:3100/code/v1", key: "k", tier: "standard", allowEdit: false, allowBash: false }));
    expect(cfg.agent.title.disable).toBe(true);
    expect(cfg.permission).toEqual({ edit: "ask", bash: "ask", webfetch: "deny" });
  });
  test("a tool that is not granted stays visible as \"ask\" (a denied tool is hidden from the model, which then prints the script instead of writing it); plan mode alone denies", () => {
    const base = { gatewayUrl: "http://192.0.2.1:3100/code/v1", key: "k", tier: "standard" as const, allowEdit: false, allowBash: false };
    expect(JSON.parse(openCodeConfig(base)).permission).toMatchObject({ edit: "ask", bash: "ask" });
    expect(JSON.parse(openCodeConfig({ ...base, readOnly: true })).permission).toEqual({ edit: "deny", bash: "deny", webfetch: "deny" });
    expect(JSON.parse(openCodeConfig({ ...base, readOnly: true, allowEdit: true })).permission.edit).toBe("allow");
  });
  test("the agent is told it works in a sandbox at /workspace and must write files, not print them", () => {
    const cfg = JSON.parse(openCodeConfig({ gatewayUrl: "http://192.0.2.1:3100/code/v1", key: "k", tier: "standard", allowEdit: false, allowBash: false }));
    expect(cfg.agent.build.prompt).toContain("/workspace");
    expect(cfg.agent.build.prompt).toMatch(/never paste/i);
  });
});

describe("a failed turn says why", () => {
  test("the agent exiting on its own is agent_exit; a refused or empty gateway connection is gateway_unreachable", async () => {
    rig = startRig();
    expect(await failureReason([{ stream: "stderr", text: "boom" }, { exit: 1 }])).toBe("agent_exit");
    expect(await failureReason([{ stream: "stderr", text: "Error: connect ECONNREFUSED 192.168.128.1:3100" }, { exit: 1 }])).toBe("gateway_unreachable");
    expect(await failureReason([{ stream: "stderr", text: "fetch failed" }, { exit: 1 }])).toBe("gateway_unreachable");
  });
  test("a turn whose gateway door will not open fails as gateway_unreachable before the agent runs, and the door is released after", async () => {
    rig = startRig(); let released = 0;
    expect(await failureReason([{ exit: 0 }], { ensure: async () => false, release: () => { released++; } })).toBe("gateway_unreachable");
    expect(released).toBe(1);
  });
});

describe("a turn through the driver", () => {
  test("auto edit runs opencode in the workspace, streams events into the transcript and trail, takes a checkpoint first, and records usage", async () => {
    rig = startRig();
    const sbx = execSandbox((i) => play(i.argv.at(-1)!.startsWith("Tell me") ? [{ exit: 0 }] : [
      { stream: "stdout", text: line({ type: "text", part: { text: "Fixing. " } }) + bash("npm test") },
      { stream: "stdout", text: line({ type: "tool_use", part: { tool: "edit", state: { status: "completed", input: { filePath: "src/a.ts" } } } }) },
      { stream: "stderr", text: "SECRET-IN-STDERR" },
      { stream: "stdout", text: line({ type: "step_finish", part: { tokens: { input: 40, output: 9 } } }) }, { exit: 0 },
    ]));
    wire(sbx);
    const a = owner(); const s = createCodingSession(a, input({ mode: "auto_edit", confirm: "allow", tier: "max" }));
    const t = submitTurn(a, s.id, "fix the bug"); await turnFinished(t.turn_id);
    expect(turnState(t.turn_id)).toBe("done");
    const exec = sbx.execs[0]!;
    expect(exec.argv.slice(0, 6)).toEqual(["opencode", "run", "--format", "json", "--model", "maipai/coding"]); expect(exec.argv.at(-1)).toBe("fix the bug"); expect(exec.argv).not.toContain("--continue");
    expect(exec.cwd).toBe("/workspace");
    const cfg = JSON.parse(exec.env!.OPENCODE_CONFIG_CONTENT!);
    expect(cfg.permission).toEqual({ edit: "allow", bash: "allow", webfetch: "deny" }); expect(cfg.provider.maipai.options.headers["x-maipai-coding-tier"]).toBe("standard"); // coding runs at Standard only now
    const parts = listCodingMessages(a.id, s.id)[1]!.parts; expect(parts.map((p) => p.type)).toEqual(["text", "tool", "tool"]);
    expect(JSON.stringify(listCodingMessages(a.id, s.id))).not.toContain("SECRET-IN-STDERR");
    expect(listCodingEvents(a.id, s.id).map((e) => e.kind)).toEqual(["command", "file_write"]);
    expect(sbx.events).toEqual([`start:${s.id}`, "snapshot:Before your message"]);
    expect(getCodingSession(a, s.id)).toMatchObject({ state: "idle", usage: { input_tokens: 40, output_tokens: 9 }, checkpoints: [{ label: "Before your message", files: 2 }] });
  });
  test("a run that stops on a tool result is asked once to say what happened", async () => {
    rig = startRig();
    const sbx = execSandbox((i) => play(i.argv.at(-1)!.startsWith("Tell me") ? [{ stream: "stdout", text: line({ type: "text", part: { text: "Done: the tests ran." } }) }, { exit: 0 }] : [{ stream: "stdout", text: bash("npm test") }, { exit: 0 }]));
    wire(sbx);
    const a = owner(); const s = createCodingSession(a, input({ mode: "auto_edit", confirm: "allow" }));
    const t = submitTurn(a, s.id, "run the tests"); await turnFinished(t.turn_id);
    expect(sbx.execs.length).toBe(2); expect(sbx.execs[1]!.argv).toContain("--continue");
    expect(listCodingMessages(a.id, s.id)[1]!.parts.map((p) => p.type)).toEqual(["tool", "text"]);
  });
  test("a second message continues the OpenCode session", async () => {
    rig = startRig(); const sbx = execSandbox(() => play([{ exit: 0 }])); wire(sbx);
    const a = owner(); const s = createCodingSession(a, input({ mode: "auto_edit", confirm: "allow" }));
    const t1 = submitTurn(a, s.id, "one"); await turnFinished(t1.turn_id); const t2 = submitTurn(a, s.id, "two"); await turnFinished(t2.turn_id);
    expect(sbx.execs[1]!.argv).toContain("--continue");
  });
  test("plan mode turns edits and commands off without asking", async () => {
    rig = startRig(); const sbx = execSandbox(() => play([{ exit: 0 }])); wire(sbx);
    const a = owner(); const plan = createCodingSession(a, input({ mode: "plan" }));
    const t1 = submitTurn(a, plan.id, "look"); await turnFinished(t1.turn_id);
    expect(JSON.parse(sbx.execs[0]!.env!.OPENCODE_CONFIG_CONTENT!).permission).toEqual({ edit: "deny", bash: "deny", webfetch: "deny" });
  });
  test("ask mode asks per action: the command the agent wanted is held, an allow runs another round with only that permission, a deny ends the turn", async () => {
    rig = startRig();
    const refused = (command: string) => line({ type: "tool_use", part: { tool: "bash", state: { status: "error", error: "The user has not granted permission to run this command", input: { command } } } });
    let round = 0;
    const sbx = execSandbox((i) => play(i.argv.at(-1)!.startsWith("Tell me") ? [{ exit: 0 }] : round++ === 0 ? [{ stream: "stdout", text: refused("npm install left-pad") }, { exit: 0 }] : [{ stream: "stdout", text: bash("npm install left-pad") }, { exit: 0 }]));
    wire(sbx);
    const a = owner(); const s = createCodingSession(a, input({ mode: "ask" }));
    const t = submitTurn(a, s.id, "add left-pad"); await settled();
    expect(JSON.parse(sbx.execs[0]!.env!.OPENCODE_CONFIG_CONTENT!).permission).toEqual({ edit: "ask", bash: "ask", webfetch: "deny" }); // nothing was asked up front
    const held = pendingRequestsFor(a.id, s.id); expect(held).toHaveLength(1); expect(held[0]!.effect).toBe("command");
    answerHostRequest(a, s.id, held[0]!.request_id, "allow"); await turnFinished(t.turn_id);
    expect(sbx.execs).toHaveLength(3); // the third closes the turn: it ended on a command
    expect(sbx.execs[1]!.argv).toContain("--continue"); expect(sbx.execs[1]!.argv.at(-1)).toBe("You now have the permission you asked for. What was refused did not happen: do it now, then continue the task.\n- run the command npm install left-pad");
    expect(JSON.parse(sbx.execs[1]!.env!.OPENCODE_CONFIG_CONTENT!).permission).toEqual({ edit: "ask", bash: "allow", webfetch: "deny" }); // only what was allowed
    expect(listCodingEvents(a.id, s.id).map((e) => e.kind)).toEqual(["approval", "command"]);
    // a deny ends it with one round
    round = 0; const s2 = createCodingSession(a, input({ mode: "ask", title: "Two" })); const t2 = submitTurn(a, s2.id, "again"); await settled();
    answerHostRequest(a, s2.id, pendingRequestsFor(a.id, s2.id)[0]!.request_id, "deny"); await turnFinished(t2.turn_id);
    expect(sbx.execs).toHaveLength(4); expect(turnState(t2.turn_id)).toBe("done");
  });
  test("a permission error is mapped to the blocked action; other errors are not", () => {
    expect(mapOpenCodeEvent({ type: "tool_use", part: { tool: "edit", state: { status: "error", error: "permission denied", input: { filePath: "a.ts" } } } }).blocked).toEqual({ effect: "file_write", detail: { path: "a.ts" } });
    expect(mapOpenCodeEvent({ type: "tool_use", part: { tool: "bash", state: { status: "error", error: "command not found", input: { command: "x" } } } }).blocked).toBeUndefined();
  });
  test("a non-zero exit fails the turn with a stopped-run and no text in the log", async () => {
    rig = startRig(); wire(execSandbox(() => play([{ stream: "stdout", text: bash("make", 1) }, { exit: 3 }])));
    const a = owner(); const s = createCodingSession(a, input({ mode: "auto_edit", confirm: "allow" }));
    const t = submitTurn(a, s.id, "x"); await turnFinished(t.turn_id);
    expect(turnState(t.turn_id)).toBe("failed"); expect(getCodingSession(a, s.id)!.state).toBe("failed");
    expect(listCodingMessages(a.id, s.id).at(-1)!.parts[0]).toEqual({ type: "stopped", reason: "error", code: "agent_exit" });
  });
  test("Stop kills the exec and the wall-clock budget does the same", async () => {
    rig = startRig(); let ended = 0;
    const sbx = execSandbox((i) => (async function* () { await new Promise<void>((r) => i.signal.addEventListener("abort", () => r())); ended += 1; })());
    wire(sbx);
    const a = owner(); const s = createCodingSession(a, input({ mode: "auto_edit", confirm: "allow" }));
    const t1 = submitTurn(a, s.id, "x"); await settled(); stopCodingSession(a, s.id); await turnFinished(t1.turn_id);
    expect(ended).toBe(1); expect(turnState(t1.turn_id)).toBe("cancelled");
    __setBudgetMsForTests(30);
    const t2 = submitTurn(a, s.id, "y"); await turnFinished(t2.turn_id);
    expect(ended).toBe(2); expect(listCodingEvents(a.id, s.id).at(-1)!.detail).toEqual({ reason: "wall_clock" });
  });
  test("with no gateway address, or no way to sign in, a message is refused before anything starts", async () => {
    rig = startRig(); const sbx = execSandbox(() => play([{ exit: 0 }]));
    const a = owner(); const s = createCodingSession(a, input());
    wire(sbx, { gatewayUrl: () => null });
    expect(() => submitTurn(a, s.id, "x")).toThrow(CodingSessionError); expect(() => submitTurn(a, s.id, "x")).toThrow(/gateway address/);
    wire(sbx, { canMintKeys: () => false }); expect(() => submitTurn(a, s.id, "x")).toThrow(/sign in/);
    expect(sbx.events).toEqual([]); expect(sbx.execs).toEqual([]);
  });
  test("a message too long for the command line fails the turn instead of being cut", async () => {
    rig = startRig(); const sbx = execSandbox(() => play([{ exit: 0 }])); wire(sbx);
    const a = owner(); const s = createCodingSession(a, input({ mode: "auto_edit", confirm: "allow" }));
    const t = submitTurn(a, s.id, "x".repeat(100_001)); await turnFinished(t.turn_id);
    expect(turnState(t.turn_id)).toBe("failed"); expect(sbx.execs).toEqual([]);
  });
});

// Opt-in: needs a real sandbox image with OpenCode and a gateway key. MAIPAI_REAL_OPENCODE=1.
describe.skipIf(process.env.MAIPAI_REAL_OPENCODE !== "1")("real OpenCode in a real sandbox (opt-in)", () => {
  test("is exercised by hand against a sandbox image that contains OpenCode", () => { expect(process.env.MAIPAI_SANDBOX_GATEWAY_URL).toBeTruthy(); });
});
