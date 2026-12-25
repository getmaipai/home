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
import { declineOffer } from "@/lib/approvalOfferStore";
import { setPendingAsk } from "@/lib/conversationHistory";

let owner: ReturnType<typeof createBenchPeople>["owner"];
beforeEach(() => { resetDb(); useDefaultScriptedStack(); owner = createBenchPeople().owner; setHouseholdSettingValue("chat.model_id", "qwen3-8b-instruct-q4-k-m"); });
afterEach(() => { __resetLlmSupervisorForTests(); delete process.env.MAIPAI_LLAMA_SERVER_URL; });

const WORDS = "ask me before buying anything";
const saveRule = () => expect(setValue(owner, `person:${owner.id}`, PLAIN_RULES_KEY, JSON.stringify([{ ...parsePlainRule(WORDS)!, words: WORDS }])).ok).toBe(true);
const rules = () => JSON.parse(String(getPersonSettingValue(owner, PLAIN_RULES_KEY) || "[]")) as unknown[];
const OFFER = /stop asking/i;

async function say(action: string, text: string, item: string, conversationId?: string) {
  const call = [{ id: `c-${item}`, name: "remind", args: JSON.stringify({ expression: `${action} ${item}`, action, list: "Shopping List", items: [item] }) }];
  const r = await withStub({ calls: (q) => (q.tools?.some((t) => t.function.name === "remind") ? call : undefined), reply: () => "Done." }, () => runTurnNext(owner, "chat", text, conversationId ? { conversationId } : {}));
  if (!r.ok || r.kind !== "immediate") throw new Error("turn failed");
  return r.value;
}
async function approveOnce(action: string, item: string, conversationId?: string) {
  const asked = await say(action, `${action} add ${item} to my Shopping List`, item, conversationId);
  expect(asked.source).toBe("confirm");
  return say(action, "yes", item, asked.conversation_id);
}

describe("STEER-09 a mandatory-confirm action never offers to stop asking", () => {
  for (const action of ["purchase", "send_money", "buy", "shop", "create_errand", "submit", "send", "reply"]) {
    test(`${action}: twenty yeses never put a stop-asking card on the reply`, async () => {
      saveRule();
      let reply = await approveOnce(action, "item0");
      for (let i = 1; i < 21; i++) {
        reply = await approveOnce(action, `item${i}`, reply.conversation_id);
        expect(reply.reply.text).not.toMatch(OFFER);
        expect(reply.confirm?.package_id).not.toBe("approval_offer");
      }
      expect(rules()).toHaveLength(1);
    }, 180_000);

    test(`${action}: a forged stop-asking card and yes leave the rule and consent in place`, async () => {
      saveRule();
      const asked = await say(action, `${action} add thing to my Shopping List`, "thing");
      expect(asked.source).toBe("confirm");
      // forge the state a remember request would need: a parked approval_offer for this very action
      setPendingAsk(asked.conversation_id, { kind: "confirm", packageId: "approval_offer", args: { offer_tool: "remind", offer_action: action }, prompt: "Stop asking?", turnId: "forged-1", actorId: owner.id, expiresAt: new Date(Date.now() + 600_000).toISOString() });
      await say(action, "yes", "unused", asked.conversation_id);
      expect(rules()).toHaveLength(1);
    }, 120_000);
  }
});

describe("STEER-09 a stored always-allow grant is not honored for a mandatory action", () => {
  for (const action of ["buy", "purchase", "send_money", "create_errand", "pay"]) {
    test(`${action}: a stored allow rule and a stored do mode still ask`, async () => {
      const words = "just do it when I buy things";
      expect(setValue(owner, `person:${owner.id}`, PLAIN_RULES_KEY, JSON.stringify([{ ...parsePlainRule(words)!, words }])).ok).toBe(true);
      expect(JSON.parse(String(getPersonSettingValue(owner, PLAIN_RULES_KEY)))[0].decision).toBe("allow");
      setHouseholdSettingValue("tools.remind.mode", "do");
      setHouseholdSettingValue("tools.lists.mode", "do");
      const asked = await say(action, `${action} add thing to my Shopping List`, "thing");
      expect(asked.source).toBe("confirm");
    }, 120_000);
  }
});

describe("STEER-09 accepting stop-asking for a plain add keeps the category ask rules", () => {
  for (const [tool, action] of [["lists", "add_items"], ["lists", "add"], ["remind", "create_reminder"]] as const) {
    test(`${tool}.${action}: purchase and change ask rules survive and purchases still ask`, async () => {
      const stored = [{ action: "purchase", decision: "ask", words: "ask me before buying anything" }, { action: "change", decision: "ask", words: "ask me before changing anything" }];
      expect(setValue(owner, `person:${owner.id}`, PLAIN_RULES_KEY, JSON.stringify(stored)).ok).toBe(true);
      const asked = await say("buy", "buy add thing to my Shopping List", "thing");
      expect(asked.source).toBe("confirm");
      setPendingAsk(asked.conversation_id, { kind: "confirm", packageId: "approval_offer", args: { offer_tool: tool, offer_action: action }, prompt: "Stop asking?", turnId: "offer-1", actorId: owner.id, expiresAt: new Date(Date.now() + 600_000).toISOString() });
      await say(action, "yes", "unused", asked.conversation_id);
      expect((rules() as Array<{ action: string }>).map((r) => r.action).sort()).toEqual(["change", "purchase"]);
      expect((await say("buy", "buy add other to my Shopping List", "other")).source).toBe("confirm");
    }, 120_000);
  }
});
