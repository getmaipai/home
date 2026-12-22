import { describe, expect, test, beforeEach, afterEach, spyOn } from "bun:test";
import { TestClient } from "../client";
import { resetDb } from "../reset-db";
import { db } from "@/db";
import { people, conversationTurns, memoryRecords } from "@/db/schema";
import { eq } from "drizzle-orm";
import { resolveOrCreateConversation, logTurn } from "@/lib/conversationHistory";
import { judgeTurn } from "@/lib/memoryJudge";
import type { ChatCompletionRequest } from "@maipai/spec/llm/ts/types.js";
import type { PersonRow } from "@/types";
import { __setStackClientForTests, __resetStackEngineForTests } from "@/lib/stackEngine";
import { startStackFixture } from "../stackFixture";
import { useDefaultScriptedStack } from "../stackFixture";

let fixture: ReturnType<typeof startStackFixture> | null = null;

beforeEach(() => { resetDb(); useDefaultScriptedStack(); });
afterEach(() => { fixture?.stop(); fixture = null; __resetStackEngineForTests(); });

async function setup() {
  const client = new TestClient();
  await client.post("/api/auth/setup", { displayName: "Marlow", secret: "correcthorse" });
  const actor = db.select().from(people).where(eq(people.displayName, "Marlow")).get()!;
  const conv = resolveOrCreateConversation(actor, "chat");
  if (!conv.ok) throw new Error("setup failed");
  const turnId = "turn-evidence01";
  logTurn(actor, "chat", "I really love green tea.", { reply: { text: "Got it." }, source: "model", safety: { flagged: false, categories: [], action: "allow", notify_parent: false, matched_signals: [], checked_at: new Date().toISOString() }, conversation_id: conv.value.id, turn_id: turnId });
  return { client, actor, turn: db.select().from(conversationTurns).where(eq(conversationTurns.id, turnId)).get()! };
}

async function scripted(reply: unknown, fn: () => Promise<unknown>) {
  const { startStubLlmServer } = await import("@maipai/spec/llm/ts/stubServer.js");
  const embeddings = startStubLlmServer(0);
  fixture = startStackFixture({
    "POST /v1/chat/completions": async (req) => {
      const request = await req.json() as ChatCompletionRequest;
      const schemaName = request.response_format?.type === "json_schema" ? request.response_format.json_schema.name : undefined;
      const value = schemaName === "memory_extraction" ? reply : schemaName === "memory_dedupe" ? { action: "ADD" } : { text: "" };
      return Response.json({ model: "scripted-judge", choices: [{ message: { role: "assistant", content: JSON.stringify(value) } }] });
    },
    "POST /v1/embeddings": async (req) => fetch(`${embeddings.url}/v1/embeddings`, { method: "POST", headers: req.headers, body: await req.arrayBuffer() }),
  });
  __setStackClientForTests(fixture.client);
  const { setHouseholdSettingValue } = await import("@/lib/settings");
  setHouseholdSettingValue("engines.stack.url", fixture.url);
  return fn();
}

const fact = (quote?: string) => ({ text: "Marlow loves green tea", category: "preference", scope: "person", importance: 0.8, robot_memory: "shared", sensitive: false, offer_withheld: false, ...(quote === undefined ? {} : { quote }) });

describe("MEM-01 memory evidence", () => {
  test("keeps the verbatim quote on an accepted fact as its stored evidence", async () => {
    const { client, actor, turn } = await setup();
    const result = await scripted({ facts: [fact("really love green tea")] }, () => judgeTurn(turn));
    expect(result).toMatchObject({ ok: true, factsWritten: 1 });
    const row = db.select().from(memoryRecords).get()!;
    expect(row.evidence).toBe("really love green tea");
    expect(row.person).toBe(actor.id);
    const listed = await client.get("/api/memory");
    expect(await listed.json()).toContainEqual(expect.objectContaining({ id: row.id, evidence: "really love green tea" }));
  });

  test("drops absent and nonmatching quotes with no_quote", async () => {
    const { turn } = await setup();
    const logged: string[] = [];
    const spy = spyOn(console, "log").mockImplementation((...args) => { logged.push(args.map(String).join(" ")); });
    const result = await scripted({ facts: [fact("I adore chamomile"), fact()] }, () => judgeTurn(turn));
    spy.mockRestore();
    expect(result).toMatchObject({ ok: true, factsWritten: 0 });
    expect(logged.some((line) => line.includes('"no_quote":2'))).toBe(true);
    expect(db.select().from(memoryRecords).all()).toHaveLength(0);
  });
});
