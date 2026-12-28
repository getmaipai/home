/** A mail rule approved in chat: the policy asks, the person says yes, the resumed call passes policy and saves in the tool. */
import { afterEach, beforeEach, expect, test } from "bun:test";

import { createBenchPeople } from "../../../scripts/bench/conversationRunner";
import { resetDb } from "../../../tests/reset-db";
import { policyNode } from "@/lib/turnMachine/nodes/policy";
import { toolNode } from "@/lib/turnMachine/nodes/tool";
import type { TurnState } from "@/lib/turnMachine/contract";
import { openLocalRuleStore } from "./mailRulesStore";
import { linkAccount } from "./store";

beforeEach(() => resetDb());
afterEach(() => resetDb());

test("an approved rule_add passes policy and saves the rule in the tool", async () => {
  const owner = createBenchPeople().owner;
  const account = linkAccount(owner.id, { provider: "icloud", account: "sage@example.com", label: "Mail", auth: "password", verbs: ["mail_read", "mail_send"], secret: "secret-xyz", provenance: "Linked in Settings" });
  const state = { actor: owner, surface: "chat", context: [], crisis: false, temporary: false, utterance: "label shop mail", outcomes: [], mailListsAllowed: true, budget: { rounds: 1, tools_offered: ["mail_lists"], deadlines_ms: { tool: 20000 } } } as unknown as TurnState;
  const args = { action: "rule_add", name: "Shop", from: "shop", label: "shop" };
  const abort = new AbortController().signal;

  const asked = await policyNode(state, { calls: [{ id: "c1", tool: "mail_lists", args: { ...args } }] }, abort);
  expect(asked.output.entries[0]!.decision).toMatchObject({ allow: false, reason: "confirm_needed" });

  const preConfirmed = { kind: "side_effecting" as const, request: { tool: "mail_lists", args: { ...args }, callId: "resumed:c1" } };
  const resumed = await policyNode(state, { calls: [{ id: "resumed:c1", tool: "mail_lists", args: { ...args } }], preConfirmed }, abort);
  expect(resumed.output.entries[0]!.decision).toEqual({ allow: true });
  await toolNode(state, { proposals: [resumed.output.entries[0]!.proposal] } as never, abort);
  expect(openLocalRuleStore(owner.id, account.id).rules()).toMatchObject([{ name: "Shop", status: "approved" }]);
});
