import { beforeEach, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { conversations, people } from "@/db/schema";
import { resetDb } from "../reset-db";
import { TestClient } from "../client";
import { __resetLlmSupervisorForTests } from "@/lib/llmSupervisor";
import { resolveOrCreateConversation } from "@/lib/conversationHistory";
import { runTurnNext } from "@/lib/turnMachine/turnNext";
import { PERSONAS } from "@/lib/persona";
import { mayUseCompanion } from "@/lib/companionsApp";
import { getPersonSettingValue } from "@/lib/settings";

beforeEach(() => resetDb());

async function sage() {
  await new TestClient().post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
  return db.select().from(people).where(eq(people.displayName, "Sage")).get()!;
}
const spoken = (actor: Awaited<ReturnType<typeof sage>>) => PERSONAS.filter((p) => p.id !== "default" && mayUseCompanion(actor, p));

test("'talk to <name>' switches this chat's companion without asking the model", async () => {
  const actor = await sage();
  const target = spoken(actor)[0]!;
  const conv = resolveOrCreateConversation(actor, "chat");
  if (!conv.ok) throw new Error(conv.error);
  for (const phrase of [`talk to ${target.display_name}`, `Please switch to ${target.display_name.toLowerCase()}`, `let me talk to ${target.display_name}`]) {
    db.update(conversations).set({ companionId: null }).where(eq(conversations.id, conv.value.id)).run();
    const result = await runTurnNext(actor, "chat", phrase, { conversationId: conv.value.id });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.source).toBe("command");
    expect(result.value.reply.text).toContain(target.display_name);
    expect(db.select().from(conversations).where(eq(conversations.id, conv.value.id)).get()!.companionId!).toContain(target.id);
  }
});

test("an unknown name changes nothing and the model answers it plainly", async () => {
  const actor = await sage();
  const conv = resolveOrCreateConversation(actor, "chat");
  if (!conv.ok) throw new Error(conv.error);
  const before = db.select().from(conversations).where(eq(conversations.id, conv.value.id)).get()!.companionId;
  const defaultBefore = getPersonSettingValue(actor, "persona.active_id");
  __resetLlmSupervisorForTests();
  const { startStubLlmServer } = await import("@maipai/spec/llm/ts/stubServer.js");
  const stub = startStubLlmServer(0, { scriptedChatReply: () => "I do not know anyone called Zorblax." });
  process.env.MAIPAI_LLAMA_SERVER_URL = stub.url;
  const result = await runTurnNext(actor, "chat", "talk to Zorblax", { conversationId: conv.value.id });
  stub.stop();
  expect(result.ok).toBe(true);
  if (!result.ok) return;
  expect(result.value.source).not.toBe("command");
  expect(result.value.reply.text).toContain("Zorblax");
  expect(db.select().from(conversations).where(eq(conversations.id, conv.value.id)).get()!.companionId).toBe(before);
  expect(getPersonSettingValue(actor, "persona.active_id")).toBe(defaultBefore);
});

test("ordinary talk that mentions a companion is not a switch", async () => {
  const actor = await sage();
  const target = spoken(actor)[0]!;
  const conv = resolveOrCreateConversation(actor, "chat");
  if (!conv.ok) throw new Error(conv.error);
  const before = db.select().from(conversations).where(eq(conversations.id, conv.value.id)).get()!.companionId;
  __resetLlmSupervisorForTests();
  const { startStubLlmServer } = await import("@maipai/spec/llm/ts/stubServer.js");
  const stub = startStubLlmServer(0, { scriptedChatReply: () => "Sounds like a good chat." });
  process.env.MAIPAI_LLAMA_SERVER_URL = stub.url;
  const result = await runTurnNext(actor, "chat", `I talked to ${target.display_name} yesterday about dinner`, { conversationId: conv.value.id });
  stub.stop();
  if (result.ok) expect(result.value.source).not.toBe("command");
  expect(db.select().from(conversations).where(eq(conversations.id, conv.value.id)).get()!.companionId).toBe(before);
});
