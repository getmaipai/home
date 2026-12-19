import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { TestClient } from "./client";
import { resetDb } from "./reset-db";
import { __resetLlmSupervisorForTests } from "@/lib/llmSupervisor";
import { __resetRateLimiterForTests } from "@/lib/rateLimiter";
import { __resetThrottleForTests } from "@/lib/secretThrottle";
import { __resetStackEngineForTests } from "@/lib/stackEngine";
import { IDENTITY_HEADERS } from "./stackFixture";

// FEEL-7: a short spoken question gets a one-sentence plan, a longer one keeps two, through the real turn route.
const streamed: string[] = [];
beforeEach(() => { resetDb(); __resetLlmSupervisorForTests(); __resetRateLimiterForTests(); __resetThrottleForTests(); streamed.length = 0; });
afterEach(() => { upstream?.stop(true); upstream = undefined; if (priorUpstream === undefined) delete process.env.MAIPAI_LLAMA_SERVER_URL; else process.env.MAIPAI_LLAMA_SERVER_URL = priorUpstream; __resetStackEngineForTests(); });

const REPLY = "It is a quarter past three.";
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


async function turn(client: TestClient, text: string, spoken: boolean) {
  streamed.length = 0;
  const res = await client.post("/api/turn/stream", { text, spoken });
  const lines = (await res.text()).trim().split("\n").filter(Boolean).map((l) => JSON.parse(l) as Record<string, any>);
  if (!lines.find((e) => e.type === "turn_meta")) throw new Error(JSON.stringify(lines).slice(0, 400));
  const body = streamed.at(-1) ?? "";
  return body.slice(body.lastIndexOf("How to answer this one"));
}

describe("FEEL-7 short question, short answer", () => {
  test("a four-word spoken question plans one sentence; a longer question keeps one or two", async () => {
    chatUpstream();
    const client = new TestClient();
    await client.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
    const short = await turn(client, "what is a volcano", true);
    expect(short).toContain("one sentence");
    expect(short).not.toContain("one or two sentences");
    const long = await turn(client, "why do volcanoes erupt so often in iceland", true);
    expect(long).toContain("one or two sentences");
  }, 20_000);

  test("a short written question from an adult keeps its room", async () => {
    chatUpstream();
    const client = new TestClient();
    await client.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
    const line = await turn(client, "what is a volcano", false);
    expect(line).not.toContain("one sentence");
  }, 20_000);
});
