import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { resetDb } from "./reset-db";
import { useDefaultScriptedStack } from "./stackFixture";
import { createBenchPeople } from "../scripts/bench/conversationRunner";
import { setValue, setHouseholdSettingValue, getPersonSettingValue } from "@/lib/settings";
import { PLAIN_RULES_KEY } from "@/settings/plainRulesKeys";
import { parsePlainRule } from "@/lib/plainRuleDecision";
import { runTurnNext } from "@/lib/turnMachine/turnNext";
import { withStub } from "./turnMachine/toolHarness";
import { __resetLlmSupervisorForTests } from "@/lib/llmSupervisor";

let owner: ReturnType<typeof createBenchPeople>["owner"];
beforeEach(() => { resetDb(); useDefaultScriptedStack(); owner = createBenchPeople().owner; setHouseholdSettingValue("chat.model_id", "qwen3-8b-instruct-q4-k-m"); });
afterEach(() => { __resetLlmSupervisorForTests(); delete process.env.MAIPAI_LLAMA_SERVER_URL; });

const WORDS = "ask me before buying anything";
const saveRule = () => expect(setValue(owner, `person:${owner.id}`, PLAIN_RULES_KEY, JSON.stringify([{ ...parsePlainRule(WORDS)!, words: WORDS }])).ok).toBe(true);
const rules = () => JSON.parse(String(getPersonSettingValue(owner, PLAIN_RULES_KEY) || "[]")) as unknown[];
const OFFER = /stop asking/i;

async function say(text: string, item: string, conversationId?: string) {
  const call = [{ id: `c-${item}`, name: "remind", args: JSON.stringify({ expression: `add ${item} to my shopping list`, action: "add_items", list: "Shopping List", items: [item] }) }];
  const r = await withStub({ calls: (q) => (q.tools?.some((t) => t.function.name === "remind") ? call : undefined), reply: () => "Done." }, () => runTurnNext(owner, "chat", text, conversationId ? { conversationId } : {}));
  if (!r.ok || r.kind !== "immediate") throw new Error("turn failed");
  return r.value;
}
/** One ask and one yes; returns the reply to the yes. */
async function approveOnce(item: string, conversationId?: string) {
  const asked = await say(`add ${item} to my list`, item, conversationId);
  expect(asked.source).toBe("confirm");
  return say("yes", item, asked.conversation_id);
}

describe("offer to stop asking", () => {
  test("after twenty unchanged yeses the reply offers, and yes removes only the offered name's own row", async () => {
    expect(setValue(owner, `person:${owner.id}`, PLAIN_RULES_KEY, JSON.stringify([{ ...parsePlainRule(WORDS)!, words: WORDS }, { action: "remind.add_items", decision: "ask" }])).ok).toBe(true);
    let reply = await approveOnce("item0");
    for (let i = 1; i < 19; i++) reply = await approveOnce(`item${i}`, reply.conversation_id);
    expect(reply.reply.text).not.toMatch(OFFER);
    reply = await approveOnce("item19", reply.conversation_id);
    expect(reply.reply.text).toMatch(OFFER);
    await say("yes", "unused", reply.conversation_id);
    // STEER-09: the category rule (purchase) survives; only the exact row for the offered name goes.
    expect((rules() as Array<{ action: string }>).map((r) => r.action)).toEqual(["purchase"]);
  }, 120_000);

  test("no keeps the rule and stays quiet", async () => {
    saveRule();
    let reply = await approveOnce("item0");
    for (let i = 1; i < 20; i++) reply = await approveOnce(`item${i}`, reply.conversation_id);
    await say("no", "unused", reply.conversation_id);
    expect(rules()).toHaveLength(1);
    reply = await approveOnce("item20", reply.conversation_id);
    expect(reply.reply.text).not.toMatch(OFFER);
  }, 120_000);
});
