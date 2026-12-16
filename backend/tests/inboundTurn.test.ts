// A message from outside the home (docs/plans/inbound-telegram-wiring-2026-12-16.md): the model sees none of the household's data.
import { afterEach, beforeEach, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import type { ChatCompletionRequest } from "@maipai/spec/llm/ts/types.js";
import { db } from "@/db";
import { people } from "@/db/schema";
import { __resetLlmSupervisorForTests } from "@/lib/llmSupervisor";
import { remember } from "@/lib/memory";
import { runTurnNext } from "@/lib/turnMachine/turnNext";
import type { PersonRow } from "@/types";
import { TestClient } from "./client";
import { resetDb } from "./reset-db";

beforeEach(() => resetDb());
afterEach(() => { __resetLlmSupervisorForTests(); delete process.env.MAIPAI_LLAMA_SERVER_URL; });

async function sentTo(inbound: boolean): Promise<string> {
  const client = new TestClient();
  await client.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
  const actor = db.select().from(people).where(eq(people.displayName, "Sage")).get() as PersonRow;
  remember(actor, { text: "Sage keeps the spare key under the zebrawood box", category: "fact", tier: "durable", scope: "person", person: actor.id, source: "test", importance: 0.9, pinned: true });
  const seen: ChatCompletionRequest[] = [];
  const { startStubLlmServer } = await import("@maipai/spec/llm/ts/stubServer.js");
  const stub = startStubLlmServer(0, { scriptedChatReply: (request) => { seen.push(request); return "Hello."; } });
  process.env.MAIPAI_LLAMA_SERVER_URL = stub.url;
  try {
    const result = await runTurnNext(actor, "chat", "where is the spare key?", inbound ? { inbound: true } : {});
    expect(result.ok).toBe(true);
    return JSON.stringify(seen.map((request) => request.messages));
  } finally { await stub.stop(); }
}

test("a turn at home sees the memory", async () => {
  expect(await sentTo(false)).toContain("zebrawood");
});

test("a turn from outside sees none of it", async () => {
  const sent = await sentTo(true);
  expect(sent).toContain("spare key");
  expect(sent).not.toContain("zebrawood");
});
