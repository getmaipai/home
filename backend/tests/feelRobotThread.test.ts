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

// FEEL-3: a robot picks yesterday's thread up for a confirmed speaker who is alone, through the real turn route. Never with two people present.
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
  const r = remember(sage, { text: "finish the garden shed roof", category: "goal", tier: "episodic", scope: "person", person: sage.id, source: "test", importance: 0.5 } as never);
  if (!r.ok) throw new Error(String(r.error));
  // Sage last talked yesterday, in another conversation.
  const yesterday = new Date(Date.now() - 26 * 3600_000).toISOString();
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

async function robotGreeting(client: TestClient, sage: PersonRow, present: Array<{ person: string; basis: string; level: string }>) {
  const res = await client.post("/api/turn/stream", { surface: "robot", text: "Good morning", spoken: true, speaker_evidence: { person: sage.id, basis: "voice", level: "confirmed" }, present });
  await res.text();
  const body = sent.at(-1) ?? "";
  return body.slice(body.lastIndexOf("Context for this turn"));
}

describe("FEEL-3 pick up the thread on a robot", () => {
  test("a confirmed speaker who is alone gets the thread; two people present get none", async () => {
    const { client, sage } = await household();
    const alone = await robotGreeting(client, sage, [{ person: sage.id, basis: "voice", level: "confirmed" }]);
    expect(alone).toContain("Last time they told you about a goal");
    expect(alone).toContain("finish the garden shed roof");
    // the plan carries the question as a typed move, so the opening asks instead of only allowing
    expect(alone).toContain("Ask how it went");
    expect(alone).toContain("ask back");
    sent.length = 0;
    const other = "person-zzzzzz9999";
    const crowded = await robotGreeting(client, sage, [{ person: sage.id, basis: "voice", level: "confirmed" }, { person: other, basis: "face", level: "confirmed" }]);
    expect(crowded).not.toContain("finish the garden shed roof");
  }, 30_000);

  test("an unconfirmed speaker gets nothing", async () => {
    const { client, sage } = await household();
    const res = await client.post("/api/turn/stream", { surface: "robot", text: "Good morning", spoken: true, speaker_evidence: { person: sage.id, basis: "voice", level: "tentative" }, present: [{ person: sage.id, basis: "voice", level: "tentative" }] });
    await res.text();
    expect(sent.at(-1) ?? "").not.toContain("finish the garden shed roof");
  }, 30_000);
});
