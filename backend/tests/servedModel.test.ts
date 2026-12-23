import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { TestClient } from "./client";
import { resetDb } from "./reset-db";
import { db } from "@/db";
import { conversationTurns } from "@/db/schema";
import { __resetLlmSupervisorForTests } from "@/lib/llmSupervisor";
import { __resetRateLimiterForTests } from "@/lib/rateLimiter";
import { __resetThrottleForTests } from "@/lib/secretThrottle";
import { __resetStackEngineForTests } from "@/lib/stackEngine";
import { getDefaultScriptedStack, useDefaultScriptedStack } from "./stackFixture";

beforeEach(() => {
  resetDb();
  useDefaultScriptedStack();
  __resetLlmSupervisorForTests();
  __resetRateLimiterForTests();
  __resetThrottleForTests();
});
afterEach(() => { __resetStackEngineForTests(); delete process.env.MAIPAI_LLAMA_SERVER_URL; });

/** Makes the scripted engine answer with `model` in its identity header (or none when null). */
function engineReports(model: string | null) {
  const fixture = getDefaultScriptedStack();
  const original = fixture.client.chat.bind(fixture.client);
  fixture.client.chat = async (request, options) => {
    const result = await original(request, options);
    if (!("headers" in result)) return result;
    const headers = new Headers(result.headers);
    if (model === null) headers.delete("x-maipai-model"); else headers.set("x-maipai-model", model);
    return { ...result, headers } as typeof result;
  };
  return () => { fixture.client.chat = original; };
}

async function streamDone(client: TestClient) {
  const response = await client.post("/api/turn/stream", { text: "hello there" });
  const lines = (await response.text()).trim().split("\n").map((line) => JSON.parse(line) as Record<string, any>);
  return lines.find((line) => line.type === "done")!.value as Record<string, any>;
}

async function signedIn() {
  const client = new TestClient();
  await client.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
  return client;
}

describe("OPS-08 served model", () => {
  test("the done event and the stored turn carry the engine-reported model", async () => {
    const restore = engineReports("fake-model-7b");
    try {
      const client = await signedIn();
      const value = await streamDone(client);
      expect(value.source).toBe("model");
      expect(value.served_model).toBe("fake-model-7b");
      expect(value.stats.served_model).toBe("fake-model-7b");
      const row = db.select().from(conversationTurns).where(eq(conversationTurns.id, value.turn_id)).get()!;
      expect(JSON.parse(row.stats!).served_model).toBe("fake-model-7b");
    } finally { restore(); }
  }, 20_000);

  test("a non-streaming turn carries the field and the X-Served-Model header", async () => {
    const restore = engineReports("fake-model-7b");
    try {
      const client = await signedIn();
      const response = await client.post("/api/turn", { text: "hello there" });
      const value = await response.json() as Record<string, any>;
      expect(value.served_model).toBe("fake-model-7b");
      expect(response.headers.get("X-Served-Model")).toBe("fake-model-7b");
    } finally { restore(); }
  }, 20_000);

  test("a model id that looks like a path is never reported", async () => {
    const restore = engineReports("/Users/someone/models/secret.gguf");
    try {
      const client = await signedIn();
      const value = await streamDone(client);
      expect("served_model" in value).toBe(false);
    } finally { restore(); }
  }, 20_000);

  test("absent when the engine reports no model, never an empty string", async () => {
    const restore = engineReports(null);
    try {
      const client = await signedIn();
      const value = await streamDone(client);
      expect("served_model" in value).toBe(false);
      expect("served_model" in value.stats).toBe(false);
      const row = db.select().from(conversationTurns).where(eq(conversationTurns.id, value.turn_id)).get()!;
      expect("served_model" in JSON.parse(row.stats!)).toBe(false);
    } finally { restore(); }
  }, 20_000);
});
