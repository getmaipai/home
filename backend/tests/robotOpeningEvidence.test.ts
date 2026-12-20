import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { TestClient } from "./client";
import { resetDb } from "./reset-db";
import { db, sqlite } from "@/db";
import { people } from "@/db/schema";
import { remember } from "@/lib/memory";
import { __resetLlmSupervisorForTests } from "@/lib/llmSupervisor";
import { __resetRateLimiterForTests } from "@/lib/rateLimiter";
import { __resetThrottleForTests } from "@/lib/secretThrottle";
import { __resetStackEngineForTests } from "@/lib/stackEngine";
import { IDENTITY_HEADERS } from "./stackFixture";
import { issueDeviceToken } from "@/lib/deviceTokens";
import { storeRobotCredential } from "@/lib/robotCredentials";
import { setHouseholdSettingValue, setValue } from "@/lib/settings";
import type { PersonRow } from "@/types";

// HUM-20: prove the existing host turn route carries opening memory only for a confirmed, alone voice.
const sent: string[] = [];
let upstream: ReturnType<typeof Bun.serve> | undefined;
let priorUpstream: string | undefined;
beforeEach(() => {
  resetDb(); setHouseholdSettingValue("home.robots.enabled", true); __resetLlmSupervisorForTests(); __resetRateLimiterForTests(); __resetThrottleForTests(); sent.length = 0;
  upstream = Bun.serve({
    hostname: "127.0.0.1", port: 0,
    fetch: async (req) => {
      const body = (await req.clone().json()) as { stream?: boolean; messages?: unknown };
      const enc = new TextEncoder();
      const sse = (delta: Record<string, unknown>, finish: string | null = null) => enc.encode(`data: ${JSON.stringify({ id: "t", model: "stub-chat", choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`);
      if (!body.stream) return Response.json({ id: "t", model: "stub-chat", choices: [{ index: 0, message: { role: "assistant", content: "{}" }, finish_reason: "stop" }] }, { headers: IDENTITY_HEADERS });
      sent.push(JSON.stringify(body.messages ?? []));
      return new Response(new ReadableStream({ start(c) { c.enqueue(sse({ role: "assistant" })); c.enqueue(sse({ content: "Good morning." })); c.enqueue(sse({}, "stop")); c.enqueue(enc.encode("data: [DONE]\n\n")); c.close(); } }), { headers: { "content-type": "text/event-stream", ...IDENTITY_HEADERS } });
    },
  });
  priorUpstream = process.env.MAIPAI_LLAMA_SERVER_URL;
  process.env.MAIPAI_LLAMA_SERVER_URL = `http://127.0.0.1:${upstream.port}`;
});
afterEach(() => { upstream?.stop(true); upstream = undefined; if (priorUpstream === undefined) delete process.env.MAIPAI_LLAMA_SERVER_URL; else process.env.MAIPAI_LLAMA_SERVER_URL = priorUpstream; __resetStackEngineForTests(); });

async function household() {
  const client = new TestClient();
  await client.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
  const sage = db.select().from(people).where(eq(people.displayName, "Sage")).get()! as PersonRow;
  const r = remember(sage, { text: "the community garden opened", category: "event", tier: "episodic", scope: "person", person: sage.id, source: "test", importance: 0.5, valid_to: new Date(Date.now() - 3 * 24 * 3600_000).toISOString() } as never);
  if (!r.ok) throw new Error(String(r.error));
  // Sage last talked three days ago, in another conversation.
  const yesterday = new Date(Date.now() - 3 * 24 * 3600_000).toISOString();
  const first = await client.post("/api/turn/stream", { text: "what is the capital of France" });
  await first.text();
  sqlite.query("UPDATE conversation_turns SET created_at = ? WHERE person_id = ?").run(yesterday, sage.id);
  sqlite.query("UPDATE memory_records SET created_at = ? WHERE id = ?").run(yesterday, r.value.id);
  // The robot: a device with an adult-controlled companion assigned, so its dials (not the unassigned robot's blunt default) decide how it talks.
  const { token, deviceId } = issueDeviceToken(sage.id, "robot", "Rover");
  storeRobotCredential(deviceId, "192.0.2.10", "pollen", "a-freshly-rotated-password");
  expect(setValue(sage, `device:${deviceId}`, "robot.controls", "adult").ok).toBe(true);
  expect(setValue(sage, `device:${deviceId}`, "robot.companion.id", "tessa").ok).toBe(true);
  const robot = new TestClient();
  expect((await robot.post("/api/auth/devices/redeem", { token })).status).toBe(200);
  sent.length = 0;
  return { client: robot, sage };
}

async function robotGreeting(client: TestClient, sage: PersonRow, speaker_evidence?: { person: string; basis: string; level: string }, present?: Array<{ person: string; basis: string; level: string }>) {
  const res = await client.post("/api/turn/stream", { surface: "robot", text: "Good morning", spoken: true, ...(speaker_evidence ? { speaker_evidence } : {}), ...(present ? { present } : {}) });
  await res.text();
  const body = sent.at(-1) ?? "";
  return body.slice(body.lastIndexOf("Context for this turn"));
}

describe("HUM-20 memory follows voice on host wire", () => {
  test("only a confirmed speaker who is alone gets the event thread", async () => {
    const { client, sage } = await household();
    const confirmed = { person: sage.id, basis: "voice", level: "confirmed" as const };
    const alone = await robotGreeting(client, sage, confirmed, [confirmed]);
    expect(alone).toContain("Last time they told you about an event");
    expect(alone).toContain("the community garden opened");
    sent.length = 0;
    const unknown = await robotGreeting(client, sage);
    expect(unknown).not.toContain("the community garden opened");
    sent.length = 0;
    const crowded = await robotGreeting(client, sage, confirmed, [confirmed, { person: "person-zzzzzz9999", basis: "face", level: "confirmed" }]);
    expect(crowded).not.toContain("the community garden opened");
  }, 30_000);
});
