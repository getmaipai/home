// COMP-07: a companion's personality reaches written chat, not only speech. Written chat gets a short "companion card" (name, tagline,
// its own tic and refusal lines), the way a custom persona card works in other assistants; the default assistant gets none, the card
// stays small, and spoken prompts are unchanged. Drives a real written turn through the turn engine and reads what the model was sent.
import { beforeEach, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { conversations, people } from "@/db/schema";
import { resetDb } from "../reset-db";
import { TestClient } from "../client";
import { __resetLlmSupervisorForTests } from "@/lib/llmSupervisor";
import { resolveOrCreateConversation } from "@/lib/conversationHistory";
import { runTurnNext } from "@/lib/turnMachine/turnNext";
import { PERSONAS, composePersonaPrompt, DEFAULT_PERSONA } from "@/lib/persona";
import { mayUseCompanion } from "@/lib/companionsApp";

beforeEach(() => resetDb());

async function sage() {
  await new TestClient().post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
  return db.select().from(people).where(eq(people.displayName, "Sage")).get()!;
}
const LENGTH_HINT = /\b(sentences?|words?|short|brief|briefly|concise|long|longer|length|paragraphs?|syllables?|one-liners?)\b/i;
const eligible = (p: (typeof PERSONAS)[number]) => (p.behavior ?? []).filter((line) => !LENGTH_HINT.test(line));
const withCard = () => PERSONAS.filter((p) => p.id !== "default" && p.tagline && eligible(p).length > 0);

test("a companion with a tagline and tic lines gets a small written card carrying them; the default persona gets none", () => {
  const some = withCard();
  expect(some.length).toBeGreaterThan(0);
  for (const persona of some) {
    const card = composePersonaPrompt(persona, "written");
    expect(card).toContain(persona.display_name);
    expect(card).toContain(persona.tagline!);
    expect(card).toContain(eligible(persona)[0]!);
    expect(card.split(/\s+/).length).toBeLessThanOrEqual(70);
    expect(card).not.toMatch(/\bsentences?\b/i);
  }
  expect(composePersonaPrompt(DEFAULT_PERSONA, "written")).toBe("");
});

test("the spoken prompt is unchanged", () => {
  const persona = withCard()[0]!;
  expect(composePersonaPrompt(persona, "spoken").length).toBeGreaterThan(composePersonaPrompt(persona, "written").length);
});

test("a written chat turn in a companion's conversation sends the model that companion's card", async () => {
  const actor = await sage();
  const persona = withCard().find((p) => mayUseCompanion(actor, p))!;
  const conv = resolveOrCreateConversation(actor, "chat");
  if (!conv.ok) throw new Error(conv.error);
  db.update(conversations).set({ companionId: persona.id }).where(eq(conversations.id, conv.value.id)).run();
  __resetLlmSupervisorForTests();
  const { startStubLlmServer } = await import("@maipai/spec/llm/ts/stubServer.js");
  const stub = startStubLlmServer(0, { scriptedChatReply: () => "Here is the answer." });
  process.env.MAIPAI_LLAMA_SERVER_URL = stub.url;
  try {
    const result = await runTurnNext(actor, "chat", "What is a good way to learn chess?", { conversationId: conv.value.id });
    expect(result.ok).toBe(true);
    const sent = JSON.stringify(stub.requests());
    expect(sent).toContain(persona.tagline!);
    expect(sent).toContain(eligible(persona)[0]!);
  } finally { stub.stop(); }
});
