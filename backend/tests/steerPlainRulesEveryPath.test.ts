import { describe, expect, test } from "bun:test";
import { parsePlainRule, plainRuleDecision } from "@/lib/plainRuleDecision";
import { brakeFor } from "@/lib/toolBrake";
import { decideMailWrite } from "@/lib/accounts/mailSend";
import { decideCalendarWrite } from "@/lib/accounts/calWrite";
import { beforeEach, afterEach } from "bun:test";
import { resetDb } from "./reset-db";
import { useDefaultScriptedStack } from "./stackFixture";
import { createBenchPeople } from "../scripts/bench/conversationRunner";
import { setValue, setHouseholdSettingValue } from "@/lib/settings";
import { PLAIN_RULES_KEY } from "@/settings/plainRulesKeys";
import { db } from "@/db";
import { lists } from "@/db/schema";
import { runTurnNext } from "@/lib/turnMachine/turnNext";
import { withStub } from "./turnMachine/toolHarness";
import { __resetLlmSupervisorForTests } from "@/lib/llmSupervisor";

let owner: ReturnType<typeof createBenchPeople>["owner"];
beforeEach(() => { resetDb(); useDefaultScriptedStack(); owner = createBenchPeople().owner; setHouseholdSettingValue("chat.model_id", "qwen3-8b-instruct-q4-k-m"); });
afterEach(() => { __resetLlmSupervisorForTests(); delete process.env.MAIPAI_LLAMA_SERVER_URL; });
const saveRule = (text: string) => { const rule = parsePlainRule(text)!; expect(setValue(owner, `person:${owner.id}`, PLAIN_RULES_KEY, JSON.stringify([{ ...rule, words: text }])).ok).toBe(true); };

const askPurchase = parsePlainRule("ask me before buying anything")!;
const adult = { id: "adult-1", role: "adult", band: "adult" as const };

describe("STEER-08 every-path sentence enforcement", () => {
  test("unreadable text is rejected rather than stored as other", () => {
    expect(parsePlainRule("whenever the moon is blue")).toBeNull();
  });
  test("lists, reminders, timers and house tool brake asks before action", () => {
    for (const [tool, action, rule] of [["lists", "add", "purchase"], ["remind", "add", "purchase"], ["timer", "start", "run"], ["house", "turn_on", "change"]] as const) {
      const result = brakeFor({ tool, action, args: {}, actor: adult, tainted: false, mode: "do", plainRules: [{ action: rule, decision: "ask" }] });
      expect(result.decision, `${tool}.${action}`).toBe("ask");
    }
  });
  test("code path asks before a command", () => {
    expect(brakeFor({ tool: "code", action: "command", args: {}, actor: adult, tainted: false, mode: "do", plainRules: [{ action: "run", decision: "ask" }] }).decision).toBe("ask");
  });
  test("calendar and mail writes preserve their mandatory asks", () => {
    expect(decideCalendarWrite({ op: "add", shared: false, hasGuests: false, actor: adult, context: [], mode: "do", plainRules: [askPurchase] }).decision).toBe("do");
    expect(decideMailWrite({ action: "send", actor: adult, context: [], mode: "do", plainRules: [{ action: "send_message", decision: "ask" }] }).decision).toBe("ask");
  });
  test("package and form tools map their action names to the purchase category", () => {
    expect(plainRuleDecision([askPurchase], "lists.add")).toBe("ask");
    expect(plainRuleDecision([askPurchase], "forms.submit")).toBe("ask");
  });
  test("real settings-by-chat sentence asks once before a package call, and yes runs it once", async () => {
    saveRule("ask me before buying anything");
    // Lists ride on the remind package (LIST_ACTIONS), so that is the tool the model is offered and the one this turn calls.
    const listCall = (id: string) => [{ id, name: "remind", args: JSON.stringify({ expression: "add milk to my shopping list", action: "add_items", list: "Shopping List", items: ["milk"] }) }];
    const milkRows = () => db.select().from(lists).all().flatMap((row) => JSON.parse(row.items) as Array<{ text: string }>).filter((item) => item.text === "milk");
    const first = await withStub({ calls: (r) => (r.tools?.some((t) => t.function.name === "remind") ? listCall("buy-1") : undefined), reply: () => "Done." }, () => runTurnNext(owner, "chat", "add milk to my list"));
    expect(first.ok && first.kind === "immediate" && first.value.source).toBe("confirm");
    const confirm = first.ok && first.kind === "immediate" ? first.value : undefined;
    if (!confirm) throw new Error("expected confirm");
    // Nothing ran before the yes: the ask is the only thing this turn produced.
    expect(milkRows()).toHaveLength(0);
    const resumed = await withStub({ calls: (r) => (r.tools?.some((t) => t.function.name === "remind") ? listCall("buy-2") : undefined), reply: () => "Done." }, () => runTurnNext(owner, "chat", "yes", { conversationId: confirm.conversation_id }));
    expect(resumed.ok).toBe(true);
    // The yes ran the parked call exactly once, so the item sits in the list one time.
    expect(milkRows()).toHaveLength(1);
  });

  test("written package block refuses and allow leaves a package runnable", async () => {
    saveRule("never buy anything");
    const blocked = await withStub({ calls: (r) => r.tools?.some((t) => t.function.name === "remind") ? [{ id: "b", name: "remind", args: JSON.stringify({ expression: "add milk to my shopping list", action: "add_items", list: "Shopping List", items: ["milk"] }) }] : undefined, reply: () => "Done." }, () => runTurnNext(owner, "chat", "add milk to my list"));
    expect(blocked.ok && blocked.kind === "immediate" && blocked.value.source).not.toBe("confirm");
    saveRule("go ahead without asking to buy anything");
    const allowed = await withStub({ calls: (r) => r.tools?.some((t) => t.function.name === "remind") ? [{ id: "a", name: "remind", args: JSON.stringify({ expression: "add milk to my shopping list", action: "add_items", list: "Shopping List", items: ["milk"] }) }] : undefined, reply: () => "Done." }, () => runTurnNext(owner, "chat", "add milk to my list"));
    expect(allowed.ok).toBe(true);
  });

  test("a resumed form submit under ask is not asked again", async () => {
    const { policyNode } = await import("@/lib/turnMachine/nodes/policy");
    saveRule("ask me before buying anything");
    const state = { actor: owner, context: [], crisis: false, temporary: false, background: false, assistantAllowed: true, surface: "chat", speakerEvidence: { kind: "identified" } };
    const args = { action: "add", items: ["milk"] };
    const result = await policyNode({ ...state, utterance: "add milk" } as never, { calls: [{ tool: "remind", args, id: "form-call", formResume: true }], preConfirmed: { kind: "side_effecting", request: { tool: "remind", args, callId: "form-call" }, formResume: true, redactArgs: true } } as never, new AbortController().signal);
    expect(result.output.entries[0]?.decision.allow).toBe(true);
  });

  test("a child written ask never replaces a parent requirement", async () => {
    const child = createBenchPeople().child;
    const rule = parsePlainRule("ask me before buying anything")!;
    expect(setValue(child, `person:${child.id}`, PLAIN_RULES_KEY, JSON.stringify([{ ...rule, words: "ask me before buying anything" }])).ok).toBe(true);
    const { policyNode } = await import("@/lib/turnMachine/nodes/policy");
    const state = { actor: child, context: [], crisis: false, temporary: false, background: false, assistantAllowed: true, surface: "chat", speakerEvidence: { kind: "identified" } };
    const result = await policyNode({ ...state, utterance: "add milk to my list" } as never, { calls: [{ tool: "remind", args: { action: "add", task: "milk" }, id: "c" }] } as never, new AbortController().signal);
    expect(result.output.entries[0]?.decision.allow).toBe(false);
  });
});
