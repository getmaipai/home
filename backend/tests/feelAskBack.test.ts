import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { TestClient } from "./client";
import { resetDb } from "./reset-db";
import { sqlite } from "@/db";
import { __resetLlmSupervisorForTests } from "@/lib/llmSupervisor";
import { __resetRateLimiterForTests } from "@/lib/rateLimiter";
import { __resetThrottleForTests } from "@/lib/secretThrottle";
import { __resetStackEngineForTests } from "@/lib/stackEngine";
import { IDENTITY_HEADERS } from "./stackFixture";

// FEEL-4: two follow-up questions the person moved past, and the next plan forbids ask_back; ten quiet minutes give the question back. Through the real turn route.
let upstream: ReturnType<typeof Bun.serve> | undefined;
let priorUpstream: string | undefined;
beforeEach(() => {
  resetDb(); __resetLlmSupervisorForTests(); __resetRateLimiterForTests(); __resetThrottleForTests();
  upstream = Bun.serve({
    hostname: "127.0.0.1", port: 0,
    fetch: async (req) => {
      const body = (await req.clone().json()) as { stream?: boolean };
      const enc = new TextEncoder();
      const sse = (delta: Record<string, unknown>, finish: string | null = null) => enc.encode(`data: ${JSON.stringify({ id: "t", model: "stub-chat", choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`);
      if (!body.stream) return Response.json({ id: "t", model: "stub-chat", choices: [{ index: 0, message: { role: "assistant", content: "{}" }, finish_reason: "stop" }] }, { headers: IDENTITY_HEADERS });
      return new Response(new ReadableStream({ start(c) { c.enqueue(sse({ role: "assistant" })); c.enqueue(sse({ content: "That sounds nice. Did you stay long?" })); c.enqueue(sse({}, "stop")); c.enqueue(enc.encode("data: [DONE]\n\n")); c.close(); } }), { headers: { "content-type": "text/event-stream", ...IDENTITY_HEADERS } });
    },
  });
  priorUpstream = process.env.MAIPAI_LLAMA_SERVER_URL;
  process.env.MAIPAI_LLAMA_SERVER_URL = `http://127.0.0.1:${upstream.port}`;
});
afterEach(() => { upstream?.stop(true); upstream = undefined; if (priorUpstream === undefined) delete process.env.MAIPAI_LLAMA_SERVER_URL; else process.env.MAIPAI_LLAMA_SERVER_URL = priorUpstream; __resetStackEngineForTests(); });

async function say(client: TestClient, text: string, conversationId?: string) {
  __resetRateLimiterForTests();
  const res = await client.post("/api/turn/stream", { text, spoken: true, ...(conversationId ? { conversation_id: conversationId } : {}) });
  const lines = (await res.text()).trim().split("\n").filter(Boolean).map((l) => JSON.parse(l) as Record<string, any>);
  const meta = lines.find((e) => e.type === "turn_meta")!;
  if (!meta) throw new Error(JSON.stringify(lines).slice(0, 600));
  const row = sqlite.query("select plan from conversation_turns where id = ?").get(meta.turn_id) as { plan: string };
  const reply = lines.filter((e) => e.type === "delta").map((e) => e.text).join("");
  return { reply, conversationId: meta.conversation_id as string, askBack: JSON.parse(row.plan).moves.ask_back as string };
}

async function signedIn() {
  const client = new TestClient();
  await client.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
  return client;
}

describe("FEEL-4 stop asking back", () => {
  test("two asked questions passed over make the next plan forbid ask_back, and ten quiet minutes give it back", async () => {
    const client = await signedIn();
    const a = await say(client, "I went to the lake today");
    expect(a.askBack).toBe("allowed");
    await say(client, "what is the capital of France", a.conversationId); // moved on from question 1
    const c = await say(client, "I went to the park", a.conversationId);
    expect(c.askBack).toBe("allowed"); // one ignored question is not enough
    await say(client, "turn on the lights", a.conversationId); // moved on from question 2
    const e = await say(client, "I went to the beach", a.conversationId);
    expect(e.askBack).toBe("forbidden");
    // the model's own question is not said once the plan forbids it, and the rest of the reply is
    expect(a.reply).toContain("Did you stay long?");
    expect(e.reply).toContain("That sounds nice.");
    expect(e.reply).not.toContain("?");
    // ten minutes on, the question is back
    sqlite.query("update conversation_turns set created_at = datetime(created_at, '-11 minutes') where conversation_id = ?").run(a.conversationId);
    sqlite.query("update conversation_turns set created_at = replace(created_at, ' ', 'T') || '.000Z' where conversation_id = ? and created_at not like '%Z'").run(a.conversationId);
    const f = await say(client, "I went to the shop", a.conversationId);
    expect(f.askBack).toBe("allowed");
  }, 40_000);

  test("answering the question keeps it allowed", async () => {
    const client = await signedIn();
    const a = await say(client, "I went to the lake today");
    await say(client, "yeah the lake was great", a.conversationId);
    await say(client, "I went to the park", a.conversationId);
    await say(client, "the park was nice too", a.conversationId);
    const e = await say(client, "I went to the beach", a.conversationId);
    expect(e.askBack).toBe("allowed");
  }, 40_000);
});
