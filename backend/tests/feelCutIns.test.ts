import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { TestClient } from "./client";
import { resetDb } from "./reset-db";
import { __resetLlmSupervisorForTests } from "@/lib/llmSupervisor";
import { __resetRateLimiterForTests } from "@/lib/rateLimiter";
import { __resetThrottleForTests } from "@/lib/secretThrottle";
import { __resetStackEngineForTests } from "@/lib/stackEngine";
import { __clearInterruptedRepliesForTests } from "@/lib/interruptedReply";
import { IDENTITY_HEADERS } from "./stackFixture";

// FEEL-2: cut a spoken reply off twice in a row and the next spoken replies get a one-sentence cap, through the real turn route.
const streamed: string[] = [];
beforeEach(() => { resetDb(); __resetLlmSupervisorForTests(); __resetRateLimiterForTests(); __resetThrottleForTests(); __clearInterruptedRepliesForTests(); streamed.length = 0; });
afterEach(() => { upstream?.stop(true); upstream = undefined; if (priorUpstream === undefined) delete process.env.MAIPAI_LLAMA_SERVER_URL; else process.env.MAIPAI_LLAMA_SERVER_URL = priorUpstream; __resetStackEngineForTests(); });

const REPLY = "Volcanoes form where hot rock rises through the crust. Some erupt often and some sleep for centuries.";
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

describe("FEEL-2 take the hint", () => {
  test("two cut-off replies in a row make the third spoken reply one sentence; a heard-out reply ends it", async () => {
    chatUpstream();
    const client = new TestClient();
    await client.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
    const a = await spokenTurn(client, "what is a volcano and how does one form", 12);
    const b = await spokenTurn(client, "do volcanoes erupt often in iceland", 12, a.conversationId);
    const c = await spokenTurn(client, "how tall is Mount Everest", null, a.conversationId);
    expect(c.conversationId).toBe(a.conversationId);
    // the plan line of the turn itself is the last "How to answer this one" in the request (earlier turns ride in the history)
    const last = (i: number) => { const body = streamed[i] ?? ""; return body.slice(body.lastIndexOf("How to answer this one")); };
    expect(streamed.length).toBeGreaterThanOrEqual(3);
    expect(last(0)).toContain("one or two sentences");
    expect(last(1)).toContain("one or two sentences");
    expect(last(2)).not.toContain("one or two sentences");
    expect(last(2)).toContain("one sentence");
  }, 20_000);

  test("a reply heard out between two cut-ins never starts the short run", async () => {
    chatUpstream();
    const client = new TestClient();
    await client.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
    const a = await spokenTurn(client, "what is a volcano and how does one form", 12);
    await spokenTurn(client, "do volcanoes erupt often in iceland", null, a.conversationId);
    await spokenTurn(client, "what is lava made of exactly", 12, a.conversationId);
    await spokenTurn(client, "how tall is Mount Everest", null, a.conversationId);
    expect(streamed.length).toBeGreaterThanOrEqual(4);
    for (const body of streamed) expect(body.slice(body.lastIndexOf("How to answer this one"))).toContain("one or two sentences");
  }, 20_000);
});
