import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { TestClient } from "./client";
import { setHouseholdSettingValue } from "@/lib/settings";
import { speechStyleForCompanion } from "@/lib/companionSpeechStyle";
import { resetDb } from "./reset-db";
import { __resetLlmSupervisorForTests } from "@/lib/llmSupervisor";
import { __resetRateLimiterForTests } from "@/lib/rateLimiter";
import { __resetThrottleForTests } from "@/lib/secretThrottle";
import { __resetStackEngineForTests } from "@/lib/stackEngine";
import { IDENTITY_HEADERS } from "./stackFixture";

// FEEL-8: inside quiet hours a spoken reply is planned short and unplayful; outside them nothing changes, through the real turn route.
const streamed: string[] = [];
beforeEach(() => { resetDb(); __resetLlmSupervisorForTests(); __resetRateLimiterForTests(); __resetThrottleForTests(); streamed.length = 0; });
afterEach(() => { upstream?.stop(true); upstream = undefined; if (priorUpstream === undefined) delete process.env.MAIPAI_LLAMA_SERVER_URL; else process.env.MAIPAI_LLAMA_SERVER_URL = priorUpstream; __resetStackEngineForTests(); });

const REPLY = "That sounds like a good day.";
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

function quietAround(now: Date, inside: boolean): void {
  const at = (minutes: number) => { const d = new Date(now.getTime() + minutes * 60_000); return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`; };
  setHouseholdSettingValue("household.quiet_hours.from", inside ? at(-60) : at(120));
  setHouseholdSettingValue("household.quiet_hours.to", inside ? at(120) : at(180));
}

describe("FEEL-8 night manner", () => {
  test("a spoken reply inside quiet hours plans one short sentence and no playfulness; outside them it does not", async () => {
    chatUpstream();
    const client = new TestClient();
    await client.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
    quietAround(new Date(), false);
    const day = await turn(client, "I painted the fence today", true);
    expect(day).toContain("one or two sentences");
    expect(day).not.toContain("no playfulness");
    quietAround(new Date(), true);
    const night = await turn(client, "I painted the fence again", true);
    expect(night).toContain("one sentence");
    expect(night).not.toContain("one or two sentences");
    expect(night).toContain("no playfulness");
    // typed chat is not spoken: it keeps its day manner at night
    const typed = await turn(client, "I painted the fence once more", false);
    expect(typed).not.toContain("no playfulness");
  }, 30_000);

  test("the speech style's rate is capped to sparse inside quiet hours and untouched outside", async () => {
    const day = speechStyleForCompanion("tessa", false);
    const night = speechStyleForCompanion("tessa", true);
    expect(night?.rate).toBe("sparse");
    expect(day?.rate).not.toBe("sparse");
  });
});
