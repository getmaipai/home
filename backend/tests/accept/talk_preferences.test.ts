import { beforeEach, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { conversations, people } from "@/db/schema";
import { resetDb } from "../reset-db";
import { TestClient } from "../client";
import { resolveOrCreateConversation } from "@/lib/conversationHistory";
import { runTurnNext } from "@/lib/turnMachine/turnNext";
import { __resetLlmSupervisorForTests } from "@/lib/llmSupervisor";
import { PERSONAS } from "@/lib/persona";
import { mayUseCompanion } from "@/lib/companionsApp";

let client: TestClient;
let sageId = "";
let otherId = "";

beforeEach(async () => {
  resetDb();
  client = new TestClient();
  await client.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
  sageId = db.select().from(people).where(eq(people.displayName, "Sage")).get()!.id;
  const created = await client.post("/api/people", { displayName: "Robin", role: "adult", secret: "correcthorse" });
  expect(created.status).toBe(201);
  otherId = db.select().from(people).where(eq(people.displayName, "Robin")).get()!.id;
});

const actor = (id: string) => db.select().from(people).where(eq(people.id, id)).get()!;

async function promptFor(id: string, companionId?: string) {
  const person = actor(id);
  const conversation = resolveOrCreateConversation(person, "chat");
  if (!conversation.ok) throw new Error(conversation.error);
  if (companionId) db.update(conversations).set({ companionId }).where(eq(conversations.id, conversation.value.id)).run();
  const result = await runTurnNext(person, "chat", "What is a good way to learn chess?");
  expect(result.ok).toBe(true);
  return JSON.stringify(stub.requests().slice(-1));
}

let stub: ReturnType<(typeof import("@maipai/spec/llm/ts/stubServer.js"))["startStubLlmServer"]>;

test("talk preference is private to its person and reaches written turns for every companion", async () => {
  const { startStubLlmServer } = await import("@maipai/spec/llm/ts/stubServer.js");
  stub = startStubLlmServer(0, { scriptedChatReply: () => "Here is the answer." });
  const previous = process.env.MAIPAI_LLAMA_SERVER_URL;
  process.env.MAIPAI_LLAMA_SERVER_URL = stub.url;
  __resetLlmSupervisorForTests();
  try {
    const text = "Please be warm and explain unfamiliar terms.";
    expect((await client.put("/api/settings", { scope: `person:${sageId}`, key: "chat.talk_preferences", value: text })).status).toBe(200);
    const companions = PERSONAS.filter((persona) => persona.id !== "default" && mayUseCompanion(actor(sageId), persona));
    expect(companions.length).toBeGreaterThan(1);
    for (const companion of companions.slice(0, 2)) {
      const sent = await promptFor(sageId, companion.id);
      expect(sent).toContain(`How this person likes to be talked to: ${text}`);
      expect(sent).toContain("Give the complete answer first");
      // The person's own words come last in the prefix, so they win over the general guidance.
      expect(sent.indexOf("How this person likes to be talked to:")).toBeGreaterThan(sent.indexOf("Give the complete answer first"));
    }
    expect(await promptFor(otherId)).not.toContain(text);
    expect((await client.put("/api/settings", { scope: `person:${sageId}`, key: "chat.talk_preferences", value: "" })).status).toBe(200);
    expect(await promptFor(sageId)).not.toContain("How this person likes to be talked to:");
    const rejected = await client.put("/api/settings", { scope: `person:${sageId}`, key: "chat.talk_preferences", value: "x".repeat(601) });
    expect(rejected.status).toBe(400);
    expect(await rejected.text()).toContain("600 characters or fewer");
  } finally {
    stub.stop();
    if (previous === undefined) delete process.env.MAIPAI_LLAMA_SERVER_URL;
    else process.env.MAIPAI_LLAMA_SERVER_URL = previous;
    __resetLlmSupervisorForTests();
  }
});
