// CAL-TOOL-01 part B2: the turn wiring for the `calendar` tool. Two things are checked here: a stored turn row
// never holds event titles (the outcomeForRow path clears a calendar result to the rule 4 stub), and the policy
// node refuses a calendar call only when the gate is closed.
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

describe("stored calendar outcomes are cleared to the rule 4 stub", () => {
  test("a logged calendar list comes back with no event title and parses to results_cleared", () => {
    const { owner } = createBenchPeople();
    const conv = resolveOrCreateConversation(owner, "chat");
    if (!conv.ok) throw new Error(conv.error);
    const calendarOutcome = {
      callId: "c1",
      packageId: "calendar",
      status: "succeeded",
      via: "tool_call",
      at: "2026-09-13T12:00:00.000Z",
      args: { action: "list" },
      result: {
        reply: { text: "e1 | Sep 14 | canary-event-title-7731" },
        data: { rows: [{ id: "e1", title: "canary-event-title-7731" }, { id: "e2", title: "another" }] },
        actions: [],
      },
    } as unknown as ToolExecutionOutcome;
    logTurn(owner, "chat", "what is on my calendar", {
      reply: { text: "Two events." },
      source: "plugin",
      safety: SAFE,
      conversation_id: conv.value.id,
      turn_id: "turn-calendar-stub",
    }, { outcomes: [calendarOutcome] });
    const [kept] = outcomesForConversation(conv.value.id);
    const text = kept?.outcomes[0]?.result?.reply?.text ?? "";
    expect(text).not.toContain("canary-event-title-7731");
    expect(JSON.parse(text)).toMatchObject({ results_cleared: true, source_count: 2 });
    expect(kept?.outcomes[0]?.result?.data).toBeUndefined();
  });
});

describe("policy node: calendar calls", () => {
  test("calendarAllowed false refuses the call with format_not_here", async () => {
    const { owner } = createBenchPeople();
    const base = { actor: { id: owner.id, role: "adult" }, surface: "chat", speakerEvidence: { kind: "person" }, context: [], crisis: false, temporary: false, utterance: "check my calendar" } as unknown as TurnState;
    const closed = await policyNode({ ...base, calendarAllowed: false } as TurnState, { calls: [{ id: "c1", tool: "calendar", args: { action: "list" } }] }, new AbortController().signal);
    expect(closed.output.entries[0]?.decision).toMatchObject({ allow: false, reason: "format_not_here" });
  });

  test("calendarAllowed true allows the call", async () => {
    const { owner } = createBenchPeople();
    const base = { actor: { id: owner.id, role: "adult" }, surface: "chat", speakerEvidence: { kind: "person" }, context: [], crisis: false, temporary: false, utterance: "add it" } as unknown as TurnState;
    const open = await policyNode({ ...base, calendarAllowed: true } as TurnState, { calls: [{ id: "c2", tool: "calendar", args: { action: "add", title: "dentist" } }] }, new AbortController().signal);
    expect(open.output.entries[0]?.decision).toMatchObject({ allow: true });
  });
});
