// MAIL-READ-01 part B2: the turn wiring for the read-only `mail` tool. Two things are checked here: a stored
// turn row never holds mail text (the outcomeForRow path clears it to the rule 4 stub), and the policy node
// refuses a mail call only when the gate is closed, never for a tainted run.
import { beforeEach, describe, expect, test } from "bun:test";
import { policyNode } from "@/lib/turnMachine/nodes/policy";
import type { TurnState } from "@/lib/turnMachine/contract";
import { logTurn, outcomesForConversation, resolveOrCreateConversation } from "@/lib/conversationHistory";
import type { ToolExecutionOutcome } from "@/lib/turnContext";
import type { TurnValue } from "@/wire";
import { createBenchPeople } from "../../scripts/bench/conversationRunner";
import { resetDb } from "../reset-db";
import { useDefaultScriptedStack } from "../stackFixture";

beforeEach(() => {
  resetDb();
  useDefaultScriptedStack();
});

const SAFE: TurnValue["safety"] = {
  flagged: false,
  categories: [],
  action: "allow",
  notify_parent: false,
  matched_signals: [],
  checked_at: new Date().toISOString(),
};

describe("stored mail outcomes are cleared to the rule 4 stub", () => {
  test("a logged mail outcome comes back with no mail text and parses to results_cleared", () => {
    const { owner } = createBenchPeople();
    const conv = resolveOrCreateConversation(owner, "chat");
    if (!conv.ok) throw new Error(conv.error);
    const mailOutcome = {
      callId: "c1",
      packageId: "mail",
      status: "succeeded",
      via: "tool_call",
      at: "2026-09-13T12:00:00.000Z",
      args: { action: "search" },
      result: {
        reply: { text: "m1 | Sep 12 | sage@example.com | canary-mail-body-5521 | unread" },
        data: { rows: [{ id: "m1", subject: "canary-mail-body-5521" }, { id: "m2", subject: "another" }] },
        actions: [],
      },
    } as unknown as ToolExecutionOutcome;
    logTurn(owner, "chat", "any mail from nova", {
      reply: { text: "One message." },
      source: "plugin",
      safety: SAFE,
      conversation_id: conv.value.id,
      turn_id: "turn-mail-stub",
    }, { outcomes: [mailOutcome] });
    const [kept] = outcomesForConversation(conv.value.id);
    const text = kept?.outcomes[0]?.result?.reply?.text ?? "";
    expect(text).not.toContain("canary-mail-body-5521");
    expect(JSON.parse(text)).toMatchObject({ results_cleared: true, source_count: 2 });
    expect(kept?.outcomes[0]?.result?.data).toBeUndefined();
  });
});

describe("policy node: mail calls", () => {
  test("mailAllowed false refuses the call with format_not_here", async () => {
    const { owner } = createBenchPeople();
    const base = { actor: { id: owner.id, role: "adult" }, surface: "chat", speakerEvidence: { kind: "person" }, context: [], crisis: false, temporary: false, utterance: "check my mail" } as unknown as TurnState;
    const closed = await policyNode({ ...base, mailAllowed: false } as TurnState, { calls: [{ id: "c1", tool: "mail", args: { action: "search", subject: "invoice" } }] }, new AbortController().signal);
    expect(closed.output.entries[0]?.decision).toMatchObject({ allow: false, reason: "format_not_here" });
  });

  test("mailAllowed true allows the call even when the run is tainted by an account item", async () => {
    const { owner } = createBenchPeople();
    const base = { actor: { id: owner.id, role: "adult" }, surface: "chat", speakerEvidence: { kind: "person" }, context: [{ source: "account" }], crisis: false, temporary: false, utterance: "read it" } as unknown as TurnState;
    const open = await policyNode({ ...base, mailAllowed: true } as TurnState, { calls: [{ id: "c2", tool: "mail", args: { action: "read", id: "m1" } }] }, new AbortController().signal);
    expect(open.output.entries[0]?.decision).toMatchObject({ allow: true });
  });
});
