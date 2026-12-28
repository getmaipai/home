// R10: the local coder's own failures read as "what went wrong, then what to do" through the one failure-copy path the API uses (session.failure), with no raw model
// names or resource words: a stalled agent, a full work folder, a wrong agent version, and an old run that could not be ended.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { codingFailureLine, CODING_FAILURE_COPY } from "@/lib/codingFailureCopy";
import { agentVersionLine, fullFolderInLine, fullFolderInText, LOCAL_FAILURE_COPY } from "@/lib/codingLocalFailureCopy";
import { __setIdleWatchForTests, type IdleScheduler } from "@/lib/codingLocalWatch";
import { createCodingSession, getCodingSession } from "@/lib/codingSessions";
import { createPiAgent } from "@/lib/codingPi";
import { __resetNetworkRepliesForTests, createStackSandbox } from "@/lib/codingSandbox";
import { __setWorkspaceRootForTests } from "@/lib/codingShare";
import { setCodingRuntime, submitTurn, turnFinished, turnState } from "@/lib/codingTurns";
import { idleWatched } from "@/lib/codingLocalWatch";
import { listCodingMessages } from "@/lib/codingTranscript";
import { fakeAgent } from "../codingFakes";
import { input, owner, settled, startRig, versionResponse } from "../codingRig";

let rig: ReturnType<typeof startRig>; let root = "";
beforeEach(() => { rig = startRig(); root = mkdtempSync(join(tmpdir(), "code-r10-")); __setWorkspaceRootForTests(join(root, "coding")); __resetNetworkRepliesForTests(); });
afterEach(() => { __setIdleWatchForTests(null); setCodingRuntime(null); rig.restore(); __setWorkspaceRootForTests(null); rmSync(root, { recursive: true, force: true }); });

const RESOURCE_WORDS = /\b(GPU|VRAM|RAM|memory|disk|CPU|token|tokens|Qwen|Gemma|Llama|GPT|Claude|model|quantized|context window)\b/i;
describe("every local line says what went wrong, then what to do", () => {
  for (const [code, line] of Object.entries(LOCAL_FAILURE_COPY)) {
    test(`${code}: plain, one step, no model names or resource words, and the one map returns it`, () => {
      expect(codingFailureLine(code)).toBe(line);
      expect(line).toMatch(/^[A-Z][^.]+\. .*(Tap Retry|tap Retry|Ask an admin)/);
      expect(line).not.toMatch(RESOURCE_WORDS); expect(line).not.toMatch(/\u2014|!|\?/);
      expect(line.length).toBeLessThan(260);
    });
  }
  test("the old lines are unchanged, and an unknown code still reads as the generic line", () => {
    expect(codingFailureLine("agent_exit")).toBe(CODING_FAILURE_COPY.agent_exit);
    expect(codingFailureLine("never_heard_of_it")).toBe(codingFailureLine(null)); expect(codingFailureLine("")).toBe(codingFailureLine(undefined));
  });
  test("the version line names the two numbers and the step", () => {
    const line = agentVersionLine("1.5.0", "1.6.0");
    expect(line).toContain("1.5.0"); expect(line).toContain("1.6.0"); expect(line).toContain("Ask an admin"); expect(line).not.toMatch(RESOURCE_WORDS);
  });
});

describe("a stalled agent, through the session's own failure line", () => {
  test("the idle watchdog's turn failure reads as its own sentence in the session view, not the generic line", async () => {
    const timers = new Set<() => void>(); const scheduler: IdleScheduler = { set(fn) { timers.add(fn); return () => { timers.delete(fn); }; } };
    __setIdleWatchForTests({ ms: 600_000, scheduler });
    const a = owner(); const s = createCodingSession(a, input({ title: "Stalls" }));
    const agent = fakeAgent({ script: async (host) => { host.emit({ kind: "text", text: "Reading the code." }); } }); setCodingRuntime({ agent: idleWatched(agent.agent), sandbox: rig.sandbox.sandbox });
    const t = submitTurn(a, s.id, "go"); await settled(); for (const fire of [...timers]) fire(); await turnFinished(t.turn_id);
    expect(turnState(t.turn_id)).toBe("failed");
    expect(getCodingSession(a, s.id)!.failure).toBe(LOCAL_FAILURE_COPY.agent_idle);
    expect(getCodingSession(a, s.id)!.failure).not.toBe(codingFailureLine(null));
  });
});

describe("a full work folder is its own failure, not 'the agent quit'", () => {
  const stackWith = (exec: string) => createStackSandbox(() => ({ sandboxCall: async (method: string, path: string, init?: { body?: unknown }) => {
    if (path.endsWith("/exec")) return String(JSON.stringify(init)).includes("--version") ? versionResponse() : new Response(exec, { status: 200 });
    if (path.endsWith("/snapshots")) return new Response(JSON.stringify({ id: "snap-1", files: 0 }), { status: 201 });
    if (method === "GET") return new Response("{}", { status: 404 });
    if (method === "POST" && path === "/stack/v1/sandboxes") return new Response('{"state":"running","network":{"policy":"none","state":"enforced","hosts":[]}}', { status: 201 });
    return new Response("{}", { status: 200 });
  } }) as never);
  const run = async (exec: string) => {
    const a = owner(); const s = createCodingSession(a, input({ title: "Writes" })); const sbx = stackWith(exec);
    setCodingRuntime({ agent: createPiAgent({ sandbox: sbx, gatewayUrl: () => "http://192.0.2.1:3000/code/v1", canMintKeys: () => true, sessionKey: async () => "k" }), sandbox: sbx });
    const t = submitTurn(a, s.id, "write the file"); await turnFinished(t.turn_id);
    return { a, s, state: turnState(t.turn_id), code: (listCodingMessages(a.id, s.id).flatMap((m) => m.parts).filter((p) => p.type === "stopped").at(-1) as { code?: string } | undefined)?.code };
  };
  const lines = (...all: object[]) => all.map((o) => JSON.stringify(o)).join("\n") + "\n";
  test("ENOSPC on the agent's error output with a failing exit", async () => {
    const r = await run(lines({ stream: "stderr", text: "Error: ENOSPC: no space left on device, write\n" }, { exit: 1 }));
    expect(r.state).toBe("failed"); expect(r.code).toBe("folder_full"); expect(getCodingSession(r.a, r.s.id)!.failure).toBe(LOCAL_FAILURE_COPY.folder_full);
  });
  test("a failed tool result that says no space is left ends the turn the same way when the round then fails", async () => {
    const event = JSON.stringify({ type: "tool_execution_end", toolCallId: "t1", toolName: "write", isError: true, result: { content: [{ type: "text", text: "No space left on device" }] } });
    const r = await run(lines({ stream: "stdout", text: `${event}\n` }, { exit: 1 }));
    expect(r.state).toBe("failed"); expect(r.code).toBe("folder_full");
    // Review fix: an agent that hit a full folder, made room and finished well is not failed.
    expect((await run(lines({ stream: "stdout", text: `${event}\n` }, { exit: 0 }))).state).toBe("done");
  });
  test("the same words in a result that did not fail, or in a different error, do not", async () => {
    const fine = JSON.stringify({ type: "tool_execution_end", toolCallId: "t1", toolName: "read", isError: false, result: { content: [{ type: "text", text: "handles ENOSPC by retrying" }] } });
    expect((await run(lines({ stream: "stdout", text: `${fine}\n` }, { exit: 0 }))).state).toBe("done");
    expect((await run(lines({ stream: "stderr", text: "something else broke\n" }, { exit: 1 }))).code).toBe("agent_exit");
  });
  test("the detectors", () => {
    expect(fullFolderInText("write failed: ENOSPC")).toBe(true); expect(fullFolderInText("No space left on device")).toBe(true); expect(fullFolderInText("all fine")).toBe(false);
    const end = (isError: boolean, text: string, args: Record<string, string> = {}): string => JSON.stringify({ type: "tool_execution_end", toolCallId: "t1", toolName: "write", args, isError, result: { content: [{ type: "text", text }] } });
    expect(fullFolderInLine(end(true, "ENOSPC: no space left on device, write"))).toBe(true);
    expect(fullFolderInLine(end(false, "ENOSPC"))).toBe(false);
    // Review fix: a failed command that only mentions the words in its arguments is not a full folder.
    expect(fullFolderInLine(end(true, "exit 1", { command: "grep -r 'No space left on device' logs" }))).toBe(false);
    expect(fullFolderInLine('{"isError": true,"text":"ENOSPC"}')).toBe(false);
  });
});
