import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { TestClient } from "./client";
import { resetDb } from "./reset-db";
import { __resetLlmSupervisorForTests } from "@/lib/llmSupervisor";
import { __resetRateLimiterForTests } from "@/lib/rateLimiter";
import { __resetThrottleForTests } from "@/lib/secretThrottle";
import { __resetStackEngineForTests } from "@/lib/stackEngine";
import { IDENTITY_HEADERS } from "./stackFixture";

// FEEL-5: a greeting turn carries the companion's own recent greetings as data, so the model can open differently.
const streamed: string[] = [];
beforeEach(() => { resetDb(); __resetLlmSupervisorForTests(); __resetRateLimiterForTests(); __resetThrottleForTests(); streamed.length = 0; });
afterEach(() => { upstream?.stop(true); upstream = undefined; if (priorUpstream === undefined) delete process.env.MAIPAI_LLAMA_SERVER_URL; else process.env.MAIPAI_LLAMA_SERVER_URL = priorUpstream; __resetStackEngineForTests(); });

const REPLY = "Howdy partner.";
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


/** This turn's own message: earlier ones are replayed in the history. */
const newest = () => JSON.parse(streamed.at(-1)!).at(-1).content as string;
async function say(client: TestClient, text: string) {
  __resetRateLimiterForTests();
  const res = await client.post("/api/turn/stream", { text, spoken: true });
  await res.text();
}

describe("recent greetings reach the model", () => {
  test("a later greeting carries the earlier one; the first greeting and a plain question carry none", async () => {
    chatUpstream();
    const client = new TestClient();
    await client.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
    await say(client, "hello");
    expect(newest()).not.toContain("Greetings you gave this person recently");
    await say(client, "hello");
    expect(newest()).toContain("Greetings you gave this person recently");
    expect(newest()).toContain("Howdy partner.");
    await say(client, "what is the capital of Peru");
    expect(newest()).not.toContain("Greetings you gave this person recently");
  }, 20_000);
});
