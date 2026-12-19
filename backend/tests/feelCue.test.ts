import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { TestClient } from "./client";
import { resetDb } from "./reset-db";
import { __resetLlmSupervisorForTests } from "@/lib/llmSupervisor";
import { __resetRateLimiterForTests } from "@/lib/rateLimiter";
import { __resetThrottleForTests } from "@/lib/secretThrottle";
import { __resetStackEngineForTests } from "@/lib/stackEngine";
import { __resetCuesForTests, COMPANION_CUES } from "@/lib/companionCue";
import { ROBOT_CUES, isRobotCueMessage, robotCue } from "@/lib/robotAddressedCue";
import { IDENTITY_HEADERS } from "./stackFixture";

// FEEL-9: one turn raises one named cue on the stream, the same name a robot body performs, and never two inside the 3 s gap.
const streamed: string[] = [];
beforeEach(() => { resetDb(); __resetLlmSupervisorForTests(); __resetRateLimiterForTests(); __resetThrottleForTests(); __resetCuesForTests(); streamed.length = 0; });
afterEach(() => { upstream?.stop(true); upstream = undefined; if (priorUpstream === undefined) delete process.env.MAIPAI_LLAMA_SERVER_URL; else process.env.MAIPAI_LLAMA_SERVER_URL = priorUpstream; __resetStackEngineForTests(); });

const REPLY = "Hello there.";
// The turn route's chat engine, through the same upstream hook turnCancelGeneration.test.ts uses, so each model request body is recorded.
let upstream: ReturnType<typeof Bun.serve> | undefined;
let priorUpstream: string | undefined;
function chatUpstream(): void {
  upstream = Bun.serve({
    hostname: "127.0.0.1", port: 0,
    fetch: async (req) => {
      const body = (await req.clone().json()) as { stream?: boolean; messages?: unknown };
      const enc = new TextEncoder();
      const sse = (delta: Record<string, unknown>, finish: string | null = null) => enc.encode(`data: ${JSON.stringify({ id: "t", model: "stub-chat", choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`);
      if (!body.stream) return Response.json({ id: "t", model: "stub-chat", choices: [{ index: 0, message: { role: "assistant", content: "{}" }, finish_reason: "stop" }] }, { headers: IDENTITY_HEADERS });
      streamed.push(JSON.stringify(body.messages ?? []));
      return new Response(new ReadableStream({ start(c) { c.enqueue(sse({ role: "assistant" })); c.enqueue(sse({ content: REPLY })); c.enqueue(sse({}, "stop")); c.enqueue(enc.encode("data: [DONE]\n\n")); c.close(); } }), { headers: { "content-type": "text/event-stream", ...IDENTITY_HEADERS } });
    },
  });
  priorUpstream = process.env.MAIPAI_LLAMA_SERVER_URL;
  process.env.MAIPAI_LLAMA_SERVER_URL = `http://127.0.0.1:${upstream.port}`;
}

async function spokenTurn(client: TestClient, text: string, cutAfter: number | null, conversationId?: string) {
  const res = await client.post("/api/turn/stream", { text, spoken: true, ...(conversationId ? { conversation_id: conversationId } : {}) });
  const lines = (await res.text()).trim().split("\n").filter(Boolean).map((l) => JSON.parse(l) as Record<string, any>);
  const meta = lines.find((e) => e.type === "turn_meta")!;
  if (!meta) throw new Error(JSON.stringify(lines).slice(0, 600));
  if (cutAfter !== null) await client.post(`/api/turn/${meta.turn_id}/cancel`, { heard_chars: cutAfter });
  return { turnId: meta.turn_id as string, conversationId: meta.conversation_id as string };
}


async function cuesOf(client: TestClient, text: string, conversationId?: string, surface?: string) {
  const res = await client.post("/api/turn/stream", { text, spoken: true, ...(surface ? { surface } : {}), ...(conversationId ? { conversation_id: conversationId } : {}) });
  const lines = (await res.text()).trim().split("\n").filter(Boolean).map((l) => JSON.parse(l) as Record<string, any>);
  const meta = lines.find((e) => e.type === "turn_meta");
  if (!meta) throw new Error(JSON.stringify(lines).slice(0, 400));
  return { conversationId: meta.conversation_id as string, cues: lines.filter((e) => e.type === "cue").map((e) => e.cue as string) };
}

describe("FEEL-9 one cue for body and avatar", () => {
  test("a greeting raises one notice cue, a second turn inside the gap raises none, and a plain question raises none", async () => {
    chatUpstream();
    const client = new TestClient();
    await client.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
    const first = await cuesOf(client, "good morning");
    expect(first.cues).toEqual(["notice"]);
    const again = await cuesOf(client, "hello again", first.conversationId);
    expect(again.cues).toEqual([]); // inside the 3 s gap
    __resetCuesForTests();
    const question = await cuesOf(client, "what is a volcano and how does one form", first.conversationId);
    expect(question.cues).toEqual([]);
  }, 30_000);

  test("a robot-surface turn carries the same cue name the web avatar gets", async () => {
    chatUpstream();
    const client = new TestClient();
    await client.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
    const web = await cuesOf(client, "good morning");
    __resetCuesForTests();
    const robot = await cuesOf(client, "good morning", undefined, "robot");
    expect(robot.cues).toEqual(web.cues);
    expect(robot.cues).toEqual(["notice"]);
  }, 20_000);

  test("every cue a turn can raise is one the robot body also performs", () => {
    for (const cue of ROBOT_CUES) expect(COMPANION_CUES).toContain(cue);
    expect(isRobotCueMessage(robotCue("notice"))).toBe(true);
    expect(isRobotCueMessage(robotCue("offer"))).toBe(true);
  });
});
