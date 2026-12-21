import { beforeEach, describe, expect, test } from "bun:test";
import { resetDb } from "./reset-db";
import { useDefaultScriptedStack } from "./stackFixture";
import { createBenchPeople } from "../scripts/bench/conversationRunner";
import { setValue } from "@/lib/settings";
import { parsePlainRule } from "@/lib/plainRuleDecision";
import { PLAIN_RULES_KEY } from "@/settings/plainRulesKeys";
import { policyNode } from "@/lib/turnMachine/nodes/policy";

let owner: ReturnType<typeof createBenchPeople>["owner"];
beforeEach(() => { resetDb(); useDefaultScriptedStack(); owner = createBenchPeople().owner; });

const save = (words: string) => expect(setValue(owner, `person:${owner.id}`, PLAIN_RULES_KEY, JSON.stringify([{ ...parsePlainRule(words)!, words }])).ok).toBe(true);
const args = { expression: "add milk to my shopping list", action: "add_items", list: "Shopping List", items: ["milk"] };
async function run(preConfirmed: boolean) {
  const state = { actor: owner, context: [], crisis: false, temporary: false, background: false, assistantAllowed: true, surface: "chat", speakerEvidence: { kind: "identified" }, utterance: "add milk to my shopping list" };
  const form = preConfirmed ? { kind: "side_effecting", formResume: true, request: { tool: "remind", args, callId: "f" } } : undefined;
  const result = await policyNode(state as never, { calls: [{ tool: "remind", args, id: "f", ...(preConfirmed ? { formResume: true } : {}) }], ...(form ? { preConfirmed: form } : {}) } as never, new AbortController().signal);
  return result.output.entries[0]?.decision as { allow: boolean; reason?: string } | undefined;
}

describe("written rules on forms", () => {
  test("block refuses even a submitted form", async () => {
    save("never buy anything");
    expect((await run(true))?.allow).toBe(false);
  });
  test("ask: an unsubmitted call waits, the person's submit is their yes", async () => {
    save("ask me before buying anything");
    expect((await run(false))?.allow).toBe(false);
    expect((await run(true))?.allow).toBe(true);
  });
});
