// The agent's thinking is kept as its own `reasoning` part, in order with its words, redacted like everything else.
import { afterEach, expect, test } from "bun:test";
import { createCodingSession } from "@/lib/codingSessions";
import { submitTurn, turnFinished } from "@/lib/codingTurns";
import { listCodingMessages } from "@/lib/codingTranscript";
import { input, owner, settled, startRig } from "./codingRig";

let rig: ReturnType<typeof startRig>;
afterEach(() => rig?.restore());
const TOKEN = "github_pat_FINEGRAINEDSECRET0123456789";
const delta = (text: string, channel?: string) => ({ kind: "text_delta" as const, detail: { text, ...(channel ? { channel } : {}) } });

test("thinking is kept as a reasoning part, joined while it streams and apart from the reply", async () => {
  rig = startRig({ script: async (host) => {
    host.stream!(delta("Let me look. ", "reasoning")); host.stream!(delta(`The key is ${TOKEN}.`, "reasoning"));
    host.stream!(delta("Done.")); host.stream!(delta("One more check.", "reasoning"));
  } });
  const a = owner(); const s = createCodingSession(a, input());
  const sent = submitTurn(a, s.id, "fix it"); await settled(); rig.agent.finishAll(); await turnFinished(sent.turn_id);
  const parts = listCodingMessages(a.id, s.id).find((m) => m.role === "agent")!.parts as { type: string; text: string }[];
  expect(parts.map((p) => p.type)).toEqual(["reasoning", "text", "reasoning"]);
  expect(parts[0]!.text.startsWith("Let me look. The key is ")).toBe(true);
  expect(JSON.stringify(parts)).not.toContain(TOKEN);
  expect(parts[1]!.text).toBe("Done.");
});
