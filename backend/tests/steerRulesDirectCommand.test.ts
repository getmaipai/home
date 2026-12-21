import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { resetDb } from "./reset-db";
import { useDefaultScriptedStack } from "./stackFixture";
import { createBenchPeople } from "../scripts/bench/conversationRunner";
import { setHouseholdSettingValue, setValue } from "@/lib/settings";
import { PLAIN_RULES_KEY } from "@/settings/plainRulesKeys";
import { parsePlainRule } from "@/lib/plainRuleDecision";
import { runTurnNext } from "@/lib/turnMachine/turnNext";
import { withStub } from "./turnMachine/toolHarness";
import { __resetLlmSupervisorForTests } from "@/lib/llmSupervisor";
import { db } from "@/db";
import { lists } from "@/db/schema";
import { createCommand } from "@/lib/commands";

let owner: ReturnType<typeof createBenchPeople>["owner"];
beforeEach(() => { resetDb(); useDefaultScriptedStack(); owner = createBenchPeople().owner; setHouseholdSettingValue("chat.model_id", "qwen3-8b-instruct-q4-k-m"); });
afterEach(() => { __resetLlmSupervisorForTests(); delete process.env.MAIPAI_LLAMA_SERVER_URL; });

const rule = (words: string) => expect(setValue(owner, `person:${owner.id}`, PLAIN_RULES_KEY, JSON.stringify([{ ...parsePlainRule(words)!, words }])).ok).toBe(true);
const items = () => db.select().from(lists).all().flatMap((row) => JSON.parse(row.items) as unknown[]);
const call = [{ id: "c1", name: "remind", args: JSON.stringify({ expression: "add milk to my shopping list", action: "add_items", list: "Shopping List", items: ["milk"] }) }];
async function say(text: string) {
  const r = await withStub({ calls: (q) => (q.tools?.some((t) => t.function.name === "remind") ? call : undefined), reply: () => "Okay." }, () => runTurnNext(owner, "chat", text));
  if (!r.ok || r.kind !== "immediate") throw new Error("turn failed");
  return r.value;
}

describe("written rules on direct commands", () => {
  test("a block rule stops the direct add", async () => {
    rule("never buy anything");
    await say("add milk to my shopping list");
    expect(items()).toHaveLength(0);
  });
  test("an ask rule asks first", async () => {
    rule("ask me before buying anything");
    const v = await say("add milk to my shopping list");
    expect(v.source).toBe("confirm");
    expect(items()).toHaveLength(0);
  });
  test("reading a list is not buying", async () => {
    rule("never buy anything");
    const v = await say("what's on my shopping list");
    expect(v.source).toBe("plugin");
  });
  test("with no rule the direct add still runs", async () => {
    const v = await say("add milk to my shopping list");
    expect(v.source).toBe("plugin");
    expect(items()).toHaveLength(1);
  });
  test("a block rule on changes stops a household command that drives a device", async () => {
    expect(createCommand(owner, "movie night", "child", { kind: "home_call_service", domain: "light", service: "turn_off", target: { entity_id: "light.den" } }).ok).toBe(true);
    rule("never change anything");
    const v = await say("movie night");
    expect(v.source).not.toBe("command");
    expect(v.reply.text).not.toBe("Done.");
  });
});
