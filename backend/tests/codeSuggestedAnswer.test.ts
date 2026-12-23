// AV3: the agent can suggest one answer on a numbered question. The ask_person tool takes an optional "suggested" (1-based); the parser puts it on the
// question event when it is a whole number within range and drops it otherwise; the bridge writes it into the question part. Written first; fails until the pieces exist.
import { afterEach, describe, expect, test } from "bun:test";
import { createCodingSession } from "@/lib/codingSessions";
import { setCodingRuntime, submitTurn, turnFinished } from "@/lib/codingTurns";
import { ASK_PERSON_TOOL, createOpenCodeAgent, mapOpenCodeEvent } from "@/lib/codingOpencode";
import { listCodingMessages } from "@/lib/codingTranscript";
import type { ExecChunk, ExecInput, ExecSandbox } from "@/lib/codingSandbox";
import { input, owner, startRig } from "./codingRig";

let rig: ReturnType<typeof startRig>;
afterEach(() => rig?.restore());
async function* play(chunks: ExecChunk[]) { for (const c of chunks) yield c; }

/** A sandbox whose agent run plays the given stdout lines then exits 0; the setup script (`sh`) answers nothing. */
function execSandbox(lines: string): ExecSandbox {
  return {
    start: async () => undefined, stop: async () => undefined, destroy: async () => undefined,
    snapshot: async () => ({ id: "snap-1", files: 0 }), restoreCheckpoint: async () => undefined,
    exec: (i: ExecInput) => (i.argv[0] === "sh" ? play([{ exit: 0 }]) : play([{ stream: "stdout", text: lines }, { exit: 0 }])),
  };
}
const deps = (sandbox: ExecSandbox) => ({ sandbox, gatewayUrl: () => "http://192.0.2.1:3000/code/v1", canMintKeys: () => true, sessionKey: async () => "k" });

const askLine = (over: Record<string, unknown> = {}) => JSON.stringify({
  type: "tool_use",
  part: { tool: "ask_person", state: { status: "completed", input: { question: "Which branch should I fix?", options: ["main", "develop", "hotfix"], ...over } } },
}) + "\n";

describe("the suggested answer on a numbered question", () => {
  test("the ask_person tool takes an optional suggested argument", () => {
    expect(ASK_PERSON_TOOL).toContain("suggested");
    expect(ASK_PERSON_TOOL).not.toContain('"question", "options", "suggested"'); // optional: required stays question and options
  });
  test("a suggested inside the option range lands on the question event", () => {
    const mapped = mapOpenCodeEvent(JSON.parse(askLine({ suggested: 2 })));
    expect(mapped.events).toEqual([{ kind: "question", question: "Which branch should I fix?", options: ["main", "develop", "hotfix"], suggested: 2 }]);
  });
  test("no suggested argument gives no suggested field at all", () => {
    const mapped = mapOpenCodeEvent(JSON.parse(askLine()));
    expect(mapped.events).toEqual([{ kind: "question", question: "Which branch should I fix?", options: ["main", "develop", "hotfix"] }]);
    expect("suggested" in (mapped.events[0] as object)).toBe(false);
  });
  test("out of range or not a whole number is dropped", () => {
    for (const suggested of [0, 4, -1, 1.5, "x", null]) {
      const mapped = mapOpenCodeEvent(JSON.parse(askLine({ suggested })));
      expect(mapped.events).toEqual([{ kind: "question", question: "Which branch should I fix?", options: ["main", "develop", "hotfix"] }]);
      expect("suggested" in (mapped.events[0] as object)).toBe(false);
    }
    // The last option is in range.
    expect((mapOpenCodeEvent(JSON.parse(askLine({ suggested: 3 }))).events[0] as { suggested?: number }).suggested).toBe(3);
  });
  test("a turn through the driver stores the suggested answer on the question part", async () => {
    rig = startRig();
    const sandbox = execSandbox(askLine({ suggested: 2 }));
    setCodingRuntime({ agent: createOpenCodeAgent(deps(sandbox)), sandbox });
    const a = owner(); const s = createCodingSession(a, input({ mode: "auto_edit", confirm: "allow" }));
    const t = submitTurn(a, s.id, "go"); await turnFinished(t.turn_id); await new Promise((r) => setTimeout(r, 50));
    const parts = listCodingMessages(a.id, s.id).flatMap((m) => m.parts).filter((p) => p.type === "question");
    expect(parts).toHaveLength(1);
    expect(parts[0]).toMatchObject({ type: "question", question: "Which branch should I fix?", options: ["main", "develop", "hotfix"], suggested: 2 });
  });
});