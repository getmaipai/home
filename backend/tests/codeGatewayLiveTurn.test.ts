// RV2: coding requests wait while a live voice turn is active (speech heard, or a spoken turn being answered). A request already
// running is never ended. Through the real app with a scripted Stack, and the real spoken turn route.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { app } from "@/app";
import { db } from "@/db";
import { people } from "@/db/schema";
import { newPersonId } from "@/lib/id";
import { nextHlc } from "@/lib/hlc";
import { createApiKey } from "@/lib/apiKeys";
import { setHouseholdSettingValue } from "@/lib/settings";
import { __resetCodeGateForTests, codingQueue } from "@/lib/codeGate";
import { __resetFamilyActivityForTests, noteVoiceActivity, trackVoiceTurn, voiceLive } from "@/lib/familyActivity";
import { __resetRateLimiterForTests } from "@/lib/rateLimiter";
import { __resetLlmSupervisorForTests } from "@/lib/llmSupervisor";
import { __resetThrottleForTests } from "@/lib/secretThrottle";
import { __resetStackEngineForTests, __setStackClientForTests } from "@/lib/stackEngine";
import { __setMissingCodingPieceForTests } from "@/lib/stackCodingPieces";
import { TestClient } from "./client";
import { resetDb } from "./reset-db";
import { startStackFixture, type StackFixture } from "./stackFixture";
import type { PersonRow } from "@/types";

let stack: StackFixture | null = null;
let reached = 0;
let finish: (() => void) | null = null;
let holdReply = false;

function adultWithKey() {
  const id = newPersonId();
  const at = new Date().toISOString();
  const p = db.insert(people).values({ id, displayName: "Willow", role: "adult", avatarSeed: id, source: "hub", createdAt: at, updatedAt: at, hlc: nextHlc() }).returning().get() as PersonRow;
  return createApiKey(p, { name: "Laptop", scopes: ["code"], expires_in_days: 30 });
}
const say = (secret: string) => app.request(new URL("/code/v1/messages", "https://home.example.com"), {
  method: "POST", headers: { host: "home.example.com", authorization: `Bearer ${secret}`, "content-type": "application/json" },
  body: JSON.stringify({ model: "m", max_tokens: 64, messages: [{ role: "user", content: "sort my list" }] }),
}, { server: { requestIP: () => ({ address: "10.0.0.20", family: "IPv4", port: 5000 }) } });

beforeEach(() => {
  resetDb(); __resetRateLimiterForTests(); __resetThrottleForTests(); __resetLlmSupervisorForTests();
  __resetCodeGateForTests(2); __resetFamilyActivityForTests(); __setMissingCodingPieceForTests(null);
  reached = 0; finish = null; holdReply = false;
});
afterEach(() => { __setStackClientForTests(null); __resetStackEngineForTests(); __resetFamilyActivityForTests(); stack?.stop(); stack = null; });

function codingStack() {
  stack = startStackFixture({
    "*": async (req) => {
      const path = new URL(req.url).pathname;
      if (path === "/stack/v1/roles") return Response.json({ roles: [] });
      if (path !== "/v1/messages") return Response.json({});
      reached += 1;
      if (holdReply) await new Promise<void>(done => { finish = done; });
      return Response.json({ id: "msg_1", type: "message", role: "assistant", model: "qwen-test", content: [{ type: "text", text: "Done." }], stop_reason: "end_turn", usage: { input_tokens: 2, output_tokens: 2 } });
    },
  });
  __setStackClientForTests(stack.client);
  setHouseholdSettingValue("coding.enabled", true);
}
const until = async (ok: () => boolean) => { for (let i = 0; i < 500 && !ok(); i++) await Bun.sleep(10); expect(ok()).toBe(true); };

describe("live voice turns come before coding (plan RV2)", () => {
  test("a coding request waits while someone is speaking and runs when the hold ends (plan RV2)", async () => {
    codingStack();
    const { secret } = adultWithKey();
    noteVoiceActivity(300);
    const pending = say(secret);
    await until(() => codingQueue.stats().waiting === 1);
    expect(reached).toBe(0);
    expect((await pending).status).toBe(200);
    expect(reached).toBe(1);
  });

  test("a spoken turn still being answered keeps it waiting past the speech hold (plan RV2)", async () => {
    codingStack();
    const { secret } = adultWithKey();
    const lease = trackVoiceTurn({ release() {} }, 20);
    const pending = say(secret);
    await until(() => codingQueue.stats().waiting === 1);
    await Bun.sleep(60);
    expect(reached).toBe(0);
    lease.release(); lease.release();
    expect((await pending).status).toBe(200);
    expect(voiceLive()).toBe(false);
  });

  test("a request already running is not ended when someone speaks (plan RV2)", async () => {
    codingStack();
    holdReply = true;
    const { secret } = adultWithKey();
    const running = say(secret);
    await until(() => finish !== null);
    noteVoiceActivity(10_000);
    finish!();
    expect((await running).status).toBe(200);
    expect(codingQueue.stats().active).toBe(0);
  });

  test("the real spoken turn route holds coding, a typed one does not (plan RV2)", async () => {
    const client = new TestClient();
    await client.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
    await (await client.post("/api/turn/stream", { text: "say a short answer" })).text();
    expect(voiceLive()).toBe(false);
    await (await client.post("/api/turn/stream", { text: "say a short answer", spoken: true })).text();
    expect(voiceLive()).toBe(true);
  });
});
