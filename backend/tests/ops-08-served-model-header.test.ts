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


/** Makes the Stack list one chat role whose selectable models are `ids` (the first is the default). */
function chatRoleWith(ids: string[]) {
  const fixture = getDefaultScriptedStack();
  const original = fixture.client.roles.bind(fixture.client);
  fixture.client.roles = (async () => ({ roles: [{ id: "chat", state: { state: "ready", since: "scripted-test" }, reason: null, model: { id: ids[0] }, models: ids.map((id) => ({ id })) }] })) as unknown as typeof fixture.client.roles;
  return () => { fixture.client.roles = original; };
}

describe("OPS-08 served-model header on every answer", () => {
  test("the stream carries served_model in the done event and in the stored turn", async () => {
    const restore = engineReports("fake-model-7b");
    try {
      const client = await signedIn();
      const response = await client.post("/api/turn/stream", { text: "hello there" });
      const lines = (await response.text()).trim().split("\n").map((line) => JSON.parse(line) as Record<string, any>);
      const value = lines.find((line) => line.type === "done")!.value as Record<string, any>;
      expect(value.served_model).toBe("fake-model-7b");
      const row = db.select().from(conversationTurns).where(eq(conversationTurns.id, value.turn_id)).get()!;
      expect(JSON.parse(row.stats!).served_model).toBe("fake-model-7b");
    } finally { restore(); }
  }, 20_000);

  test("a non-streaming answer carries the header and no selected_model when the served model is the selected one", async () => {
    const restoreEngine = engineReports("chat-a");
    const restoreRole = chatRoleWith(["chat-a", "chat-b"]);
    try {
      const client = await signedIn();
      const response = await client.post("/api/turn", { text: "hello there", model: "chat-a" });
      const value = await response.json() as Record<string, any>;
      expect(response.headers.get("X-Served-Model")).toBe("chat-a");
      expect(value.served_model).toBe("chat-a");
      expect("selected_model" in value).toBe(false);
      expect(response.headers.get("X-Selected-Model")).toBeNull();
    } finally { restoreRole(); restoreEngine(); }
  }, 20_000);

  test("when the engine served a different model than the selected one, both are visible (body and header)", async () => {
    const restoreEngine = engineReports("chat-b");
    const restoreRole = chatRoleWith(["chat-a", "chat-b"]);
    try {
      const client = await signedIn();
      const response = await client.post("/api/turn", { text: "hello there", model: "chat-a" });
      const value = await response.json() as Record<string, any>;
      expect(value.served_model).toBe("chat-b");
      expect(value.selected_model).toBe("chat-a");
      expect(response.headers.get("X-Served-Model")).toBe("chat-b");
      expect(response.headers.get("X-Selected-Model")).toBe("chat-a");
    } finally { restoreRole(); restoreEngine(); }
  }, 20_000);

  test("the stream's done event shows the selected model too when it differs from the served one", async () => {
    const restoreEngine = engineReports("chat-b");
    const restoreRole = chatRoleWith(["chat-a", "chat-b"]);
    try {
      const client = await signedIn();
      const response = await client.post("/api/turn/stream", { text: "hello there", model: "chat-a" });
      const lines = (await response.text()).trim().split("\n").map((line) => JSON.parse(line) as Record<string, any>);
      const value = lines.find((line) => line.type === "done")!.value as Record<string, any>;
      expect(value.served_model).toBe("chat-b");
      expect(value.selected_model).toBe("chat-a");
      // The header of a stream is fixed before the engine answers, so it names the model asked for; the done event is the record.
      expect(response.headers.get("X-Served-Model")).toBe("chat-a");
    } finally { restoreRole(); restoreEngine(); }
  }, 20_000);
});
