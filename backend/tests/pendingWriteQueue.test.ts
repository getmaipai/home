import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { resetDb } from "./reset-db";
import { useDefaultScriptedStack } from "./stackFixture";
import { createBenchPeople } from "../scripts/bench/conversationRunner";
import { setHouseholdSettingValue, setValue } from "@/lib/settings";
import { PLAIN_RULES_KEY } from "@/settings/plainRulesKeys";
import { parsePlainRule } from "@/lib/plainRuleDecision";
import { runTurnNext } from "@/lib/turnMachine/turnNext";
import { getPendingAsk } from "@/lib/conversationHistory";
import { withStub } from "./turnMachine/toolHarness";
import { __resetLlmSupervisorForTests } from "@/lib/llmSupervisor";
import { db } from "@/db";
import { lists } from "@/db/schema";

let owner: ReturnType<typeof createBenchPeople>["owner"];
beforeEach(() => { resetDb(); useDefaultScriptedStack(); owner = createBenchPeople().owner; setHouseholdSettingValue("chat.model_id", "qwen3-8b-instruct-q4-k-m"); const words = "ask me before buying anything"; setValue(owner, `person:${owner.id}`, PLAIN_RULES_KEY, JSON.stringify([{ ...parsePlainRule(words)!, words }])); });
afterEach(() => { __resetLlmSupervisorForTests(); delete process.env.MAIPAI_LLAMA_SERVER_URL; });

const items = () => db.select().from(lists).all().flatMap((row) => JSON.parse(row.items) as Array<{ text: string }>).map((item) => item.text).sort();
const calls = ["milk", "eggs", "bread"].map((item) => ({ id: `c-${item}`, name: "remind", args: JSON.stringify({ expression: `add ${item} to my shopping list`, action: "add_items", list: "Shopping List", items: [item] }) }));
async function say(text: string, scripted: typeof calls | undefined, conversationId?: string) {
  const r = await withStub({ calls: (q) => (q.tools?.some((t) => t.function.name === "remind") ? scripted : undefined), reply: () => "Done." }, () => runTurnNext(owner, "chat", text, conversationId ? { conversationId } : {}));
  if (!r.ok || r.kind !== "immediate") throw new Error("turn failed");
  return r.value;
}

describe("several writes from one request", () => {
  test("asks one at a time, shows the next card, runs each yes exactly once and skips only a no", async () => {
    const first = await say("add milk, eggs and bread to my shopping list", calls);
    expect(first.source).toBe("confirm");
    expect(first.reply.text).toContain("1 of 3");
    expect(items()).toEqual([]);
    const second = await say("yes", undefined, first.conversation_id);
    expect(items()).toEqual(["milk"]);
    expect(second.confirm?.open).toBe(true);
    expect(second.reply.text).toContain("2 of 3");
    const third = await say("no", undefined, first.conversation_id);
    expect(items()).toEqual(["milk"]);
    expect(third.reply.text).toContain("3 of 3");
    await say("yes", undefined, first.conversation_id);
    expect(items()).toEqual(["bread", "milk"]);
    expect(getPendingAsk(first.conversation_id)).toBeNull();
  });

  test("an unrelated message drops the rest", async () => {
    const first = await say("add milk, eggs and bread to my shopping list", calls);
    await say("what is the weather like on Mars", undefined, first.conversation_id);
    expect(getPendingAsk(first.conversation_id)).toBeNull();
    expect(items()).toEqual([]);
  });
});
