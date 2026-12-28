import { afterEach, describe, expect, test } from "bun:test";
import { createPiAgent } from "@/lib/codingPi";
import { createCodingSession } from "@/lib/codingSessions";
import { startRig, input, owner } from "./codingRig";
import type { ExecChunk, ExecInput, ExecSandbox } from "@/lib/codingSandbox";

let rig: ReturnType<typeof startRig>;
afterEach(() => rig?.restore());
const line = (value: unknown) => JSON.stringify(value) + "\n";

describe("Pi local helper request bridge", () => {
  test("valid request starts a child through Home and resumes Pi with only id and state", async () => {
    rig = startRig();
    const calls: ExecInput[] = [];
    let round = 0;
    const sandbox: ExecSandbox = { start: async () => undefined, stop: async () => undefined, destroy: async () => undefined, snapshot: async () => ({ id: "s", files: 0 }), restoreCheckpoint: async () => undefined,
      exec: (input) => { calls.push(input); const n = round++; return (async function* () { if (n === 0) yield { stream: "stdout", text: line({ type: "tool_execution_end", toolName: "start_local_helper", result: { content: [{ type: "text", text: JSON.stringify({ type: "helper_request", marker: "MAIPAI_START_HELPER", brief: "Inspect parser", title: "Parser review" }) }] } }) }; yield { exit: 0 }; })(); } };
    const agent = createPiAgent({ exec: (round) => sandbox.exec({ sessionId: round.sessionId, argv: round.argv, cwd: round.cwd, env: round.env, signal: round.signal }), gatewayUrl: () => "http://127.0.0.1/v1", canMintKeys: () => true, sessionKey: async () => "key" });
    const person = owner(); const parent = createCodingSession(person, input({ mode: "ask", worker: "local" }));
    const seen: unknown[] = [];
    await agent.runTurn({ sessionId: parent.id, turnId: "t", tier: "standard", message: "Delegate this", signal: new AbortController().signal,
      host: { emit: () => undefined, permit: async () => "deny", helper: async (request: { brief: string; title?: string }) => { seen.push(request); return { child_session_id: "child-from-home", state: "queued" }; } } as never });
    expect(seen).toEqual([{ brief: "Inspect parser", title: "Parser review" }]);
    expect(calls).toHaveLength(2);
    expect(calls[1]!.argv.at(-1)).toContain("child-from-home");
    expect(calls[1]!.argv.at(-1)).toContain("queued");
    expect(calls[1]!.argv.at(-1)).not.toContain("Inspect parser");
  });
});
