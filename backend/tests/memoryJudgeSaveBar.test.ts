// SAVE-BAR (2026-12-27): memory saves less junk. A turn keeps at most a few facts, and the model labels each candidate
// with what it is (`worth`); a command, a one-off task detail, a bare date or a question is refused by that label.
import { describe, expect, test, beforeEach, afterEach } from "bun:test";
import { TestClient } from "./client";
import { resetDb } from "./reset-db";
import { __resetThrottleForTests } from "@/lib/secretThrottle";
import { __resetLlmSupervisorForTests } from "@/lib/llmSupervisor";
import { resolveOrCreateConversation, logTurn } from "@/lib/conversationHistory";
import { judgeTurn, buildExtractionPrompt, EXTRACTION_SCHEMA } from "@/lib/memoryJudge";
import { db } from "@/db";
import { people, conversationTurns, memoryRecords } from "@/db/schema";
import { eq } from "drizzle-orm";
import type { TurnValue } from "@/wire";
import { __setStackClientForTests, __resetStackEngineForTests } from "@/lib/stackEngine";
import { startStackFixture, useDefaultScriptedStack } from "./stackFixture";
import { setHouseholdSettingValue } from "@/lib/settings";

let fixture: ReturnType<typeof startStackFixture> | null = null;
beforeEach(() => { resetDb(); __resetThrottleForTests(); useDefaultScriptedStack(); });
afterEach(() => { fixture?.stop(); fixture = null; __resetStackEngineForTests(); __resetLlmSupervisorForTests(); });

const SAFE: TurnValue["safety"] = { flagged: false, categories: [], action: "allow", notify_parent: false, matched_signals: [], checked_at: new Date().toISOString() };

async function judged(userText: string, facts: Record<string, unknown>[]) {
  const client = new TestClient();
  await client.post("/api/auth/setup", { displayName: "Marlow", secret: "correcthorse" });
  const actor = db.select().from(people).where(eq(people.displayName, "Marlow")).get()!;
  const conv = resolveOrCreateConversation(actor, "chat");
  if (!conv.ok) throw new Error("setup failed");
  logTurn(actor, "chat", userText, { reply: { text: "Okay." }, source: "model", safety: SAFE, conversation_id: conv.value.id, turn_id: "turn-savebar" }, {});
  const turn = db.select().from(conversationTurns).where(eq(conversationTurns.id, "turn-savebar")).get()!;
  fixture = startStackFixture({
    "POST /v1/chat/completions": () => Response.json({ model: "scripted", choices: [{ message: { role: "assistant", content: JSON.stringify({ facts }) } }] }),
  });
  __setStackClientForTests(fixture.client);
  setHouseholdSettingValue("engines.stack.url", fixture.url);
  await judgeTurn(turn);
  return db.select().from(memoryRecords).all().map((row) => row.text);
}

const fact = (text: string, quote: string, worth: string) => ({ text, quote, worth, category: "preference", scope: "person", importance: 0.7 });

describe("memory save bar", () => {
  test("a turn's schema allows at most 4 facts and requires the model's worth label", () => {
    const facts = EXTRACTION_SCHEMA.schema.properties.facts;
    expect(facts.maxItems).toBeLessThanOrEqual(4);
    expect((facts.items.required as readonly string[])).toContain("worth");
    const prompt = buildExtractionPrompt("Marlow", "2026-12-01T10:00:00-05:00");
    expect(prompt).toContain("worth");
    expect(prompt).toContain(`At most ${facts.maxItems} facts`);
  });

  for (const worth of ["command", "task_detail", "date", "question"]) {
    test(`a candidate the model labels ${worth} is not saved`, async () => {
      expect(await judged("I dislike anchovies", [fact("Marlow dislikes anchovies", "dislike anchovies", worth)])).toEqual([]);
    });
  }

  for (const worth of ["lasting", "standing_rule"]) {
    test(`a candidate the model labels ${worth} is saved`, async () => {
      expect(await judged("I dislike anchovies", [fact("Marlow dislikes anchovies", "dislike anchovies", worth)])).toEqual(["Marlow dislikes anchovies"]);
    });
  }

  test("refused candidates take no slot, and no more than 4 facts are saved", async () => {
    const said = "I like anchovies, olives, capers, leeks and fennel";
    const foods = ["anchovies", "olives", "capers", "leeks", "fennel"];
    const saved = await judged(said, [fact("Marlow likes anchovies", "anchovies", "question"), ...foods.map((food) => fact(`Marlow likes ${food}`, food, "lasting"))]);
    expect(saved.length).toBe(4);
  });
});
