// OPS-02: the last Setup step ("Try your assistant") asks the default model one short question as a temporary chat, shows the
// reply and speaks it. This drives the same two requests the screen makes (POST /api/turn with temporary: true, then POST /api/tts)
// as the person who just finished Setup. Each part can fail alone with a plain message, and nothing is stored.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { TestClient } from "./client";
import { resetDb } from "./reset-db";
import { db } from "@/db";
import { conversations, conversationTurns, people } from "@/db/schema";
import { __resetLlmSupervisorForTests } from "@/lib/llmSupervisor";
import { __setStackClientForTests, __resetStackEngineForTests } from "@/lib/stackEngine";
import { __setTtsTagsForTests } from "@/lib/ttsCapabilities";

const QUESTION = "Say hello and tell me one thing you can do.";

beforeEach(() => { __setTtsTagsForTests(null); resetDb(); });
afterEach(() => { __resetLlmSupervisorForTests(); __resetStackEngineForTests(); delete process.env.MAIPAI_LLAMA_SERVER_URL; });

async function installer(): Promise<TestClient> {
  const client = new TestClient();
  const res = await client.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
  expect(res.status).toBeLessThan(300);
  return client;
}

async function withStub<T>(reply: string, fn: () => Promise<T>): Promise<T> {
  __resetLlmSupervisorForTests();
  const { startStubLlmServer } = await import("@maipai/spec/llm/ts/stubServer.js");
  const stub = startStubLlmServer(0, { scriptedChatReply: () => reply });
  process.env.MAIPAI_LLAMA_SERVER_URL = stub.url;
  try { return await fn(); } finally { await stub.stop(); delete process.env.MAIPAI_LLAMA_SERVER_URL; __resetLlmSupervisorForTests(); }
}

describe("ops-02 setup try: ask, show, speak", () => {
  test("the installer asks the fixed question and gets the reply text back, and nothing is stored", async () => {
    const client = await installer();
    await withStub("Hello. I can answer questions.", async () => {
      const res = await client.post("/api/turn", { surface: "chat", text: QUESTION, temporary: true });
      expect(res.status).toBe(200);
      const body = (await res.json()) as { reply?: { text?: string } };
      expect(body.reply?.text).toContain("Hello. I can answer questions.");
    });
    expect(db.select().from(conversations).all().length).toBe(0);
    expect(db.select().from(conversationTurns).all().length).toBe(0);
    expect(db.select().from(people).where(eq(people.displayName, "Sage")).all().length).toBe(1);
  });

  test("the model is not ready: the answer fails with a plain message and Setup data is untouched", async () => {
    const client = await installer();
    __setStackClientForTests(null);
    process.env.MAIPAI_LLAMA_SERVER_URL = "http://127.0.0.1:1";
    const res = await client.post("/api/turn", { surface: "chat", text: QUESTION, temporary: true });
    expect(res.status).toBeGreaterThanOrEqual(500);
    const body = (await res.json()) as { error?: string };
    expect(typeof body.error).toBe("string");
    expect(body.error!.length).toBeGreaterThan(20);
    expect(body.error).not.toMatch(/ECONN|stack trace|undefined/i);
    expect((await client.get("/api/auth/me")).status).toBe(200);
  });

  test("the voice is not ready: speech says what to do and the signed-in person stays signed in", async () => {
    const client = await installer();
    __setStackClientForTests(null);
    const res = await client.post("/api/tts", { text: "Hello. I can answer questions." });
    expect(res.status).toBe(503);
    const body = (await res.json()) as { error?: string; code?: string };
    expect(body.code).toBe("unavailable");
    expect(body.error).toBe("Home can't speak right now. Read the reply on screen and try again in a minute. If it keeps happening, an owner or admin can check Repairs.");
    expect((await client.get("/api/auth/me")).status).toBe(200);
  });

  test("a signed-out caller cannot ask or speak", async () => {
    const anon = new TestClient();
    expect((await anon.post("/api/turn", { surface: "chat", text: QUESTION, temporary: true })).status).toBe(401);
    expect((await anon.post("/api/tts", { text: "hi" })).status).toBe(401);
  });
});
