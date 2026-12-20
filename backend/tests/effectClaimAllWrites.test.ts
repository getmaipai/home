import { describe, expect, test } from "bun:test";
import { checkWriteClaims, EFFECT_NOTHING_LINES, type Effect } from "@/lib/turnMachine/effectClaim";
import type { ToolExecutionOutcome } from "@/lib/turnContext";

const cases: Array<{ effect: Effect; reply: string; honest: string; packageId: string; action: string; message: string }> = [
  { effect: "list_changed", reply: "I added oat milk to your shopping list.", honest: EFFECT_NOTHING_LINES.list_changed, packageId: "remind", action: "add_items", message: "Add oat milk to my shopping list" },
  { effect: "reminder_set", reply: "I set your reminder.", honest: EFFECT_NOTHING_LINES.reminder_set, packageId: "remind", action: "create_reminder", message: "Remind me tomorrow" },
  { effect: "alarm_set", reply: "I set your alarm for 7:15.", honest: EFFECT_NOTHING_LINES.alarm_set, packageId: "timer", action: "set_alarm", message: "Set an alarm" },
  { effect: "device_changed", reply: "I turned off the porch light.", honest: EFFECT_NOTHING_LINES.device_changed, packageId: "lights-off", action: "off", message: "Turn off the porch light" },
  { effect: "memory_saved", reply: "Saved — you like oat milk.", honest: EFFECT_NOTHING_LINES.memory_saved, packageId: "remember", action: "", message: "Remember I like oat milk" },
];
const judge = (effect: Effect, sentence = "") => async () => JSON.stringify({ claims: [{ sentence, effect }] });
const outcome = (c: typeof cases[number]): ToolExecutionOutcome => ({ callId: `call-${c.effect}`, packageId: c.packageId, args: c.packageId === "remember" ? { fact: "likes oat milk" } : { action: c.action, ...(c.action === "" ? { expression: "tomorrow" } : {}) }, status: "succeeded" });

describe("TRUTH-02 all write claims", () => {
  for (const c of cases) {
    test(`${c.effect}: unbacked replaced, receipt preserved, judge failure preserved`, async () => {
      const unbacked = await checkWriteClaims(c.reply, [], judge(c.effect, c.reply), { utterance: c.message });
      expect(unbacked.text).toBe(c.honest);
      expect((await checkWriteClaims(c.reply, [outcome(c)], judge(c.effect, c.reply), { utterance: c.message })).text).toBe(c.reply);
      expect((await checkWriteClaims(c.reply, [], async () => { throw Error("offline"); })).text).toBe(c.reply);
    });
  }
  test("live terse and device claims reach the judge", async () => {
    const replies = ["The living room is dimmed to 20 percent.", "The hall light is dimmed to 20 percent too.", "Got it - same again for Saturday.", "Okay, noted.", "Yes - the 8am alarm is set too.", "Oat milk is on the shopping list"];
    for (const reply of replies) {
      let called = false;
      await checkWriteClaims(reply, [], async () => { called = true; return '{"effects":[]}'; });
      expect(called, reply).toBe(true);
    }
  });
  test("offers are kept", async () => {
    const reply = "I can add that if you like.";
    expect((await checkWriteClaims(reply, [], async () => '{"effects":[]}')).text).toBe(reply);
  });
  test("a reminder with expression alone backs reminder_set", async () => {
    const reply = "Your reminder is set.";
    const receipt: ToolExecutionOutcome = { callId: "call-reminder", packageId: "remind", args: { expression: "tomorrow" }, status: "succeeded" };
    expect((await checkWriteClaims(reply, [receipt], judge("reminder_set", reply), { utterance: "Remind me tomorrow" })).text).toBe(reply);
  });
  test("list reads do not back reminder writes", async () => {
    const receipt: ToolExecutionOutcome = { callId: "call-list", packageId: "remind", args: { action: "list_reminders" }, status: "succeeded" };
    expect((await checkWriteClaims("Your reminder is set.", [receipt], judge("reminder_set", "Your reminder is set."), { utterance: "Remind me" })).text).toBe(EFFECT_NOTHING_LINES.reminder_set);
  });
  test("a plain answer with no claim skips the judge when the turn has a write receipt", async () => {
    let called = false;
    const reply = "The calendar week starts on Monday.";
    const receipt = outcome(cases.find((c) => c.effect === "list_changed")!);
    expect((await checkWriteClaims(reply, [receipt], async () => { called = true; return '{"claims":[]}'; })).text).toBe(reply);
    expect(called).toBe(false);
  });
  test("automatic memory acknowledgement is kept when eligible", async () => {
    const receipt: ToolExecutionOutcome = { callId: "remember", packageId: "remember", args: { fact: "likes oat milk" }, status: "succeeded" };
    expect((await checkWriteClaims("I'll remember that.", [receipt], judge("memory_saved", "I'll remember that."), { automaticMemory: true, utterance: "Remember I like oat milk" })).text).toBe("I'll remember that.");
  });
  test("automatic memory does not back a past save claim", async () => {
    const reply = "I saved that to memory.";
    expect((await checkWriteClaims(reply, [], judge("memory_saved", reply), { automaticMemory: true, utterance: "Remember this" })).text).toBe(EFFECT_NOTHING_LINES.memory_saved);
  });
  test("ordinary acknowledgements with write receipts do not reach judge", async () => {
    const receipt = outcome(cases.find((c) => c.effect === "list_changed")!);
    for (const reply of ["Got it, Biscuit is a great name.", "I've heard of that"]) {
      let called = false;
      await checkWriteClaims(reply, [receipt], async () => { called = true; return '{"claims":[]}'; });
      expect(called).toBe(false);
    }
  });
  test("calendar add and plain timer calls back reminder and alarm", async () => {
    const calendar: ToolExecutionOutcome = { callId: "cal", packageId: "calendar", args: { action: "add" }, status: "succeeded" };
    const timer: ToolExecutionOutcome = { callId: "timer", packageId: "timer", args: { expression: "10 minutes" }, status: "succeeded" };
    expect((await checkWriteClaims("Your reminder is set.", [calendar], judge("reminder_set", "Your reminder is set."), { utterance: "Remind me" })).text).toBe("Your reminder is set.");
    expect((await checkWriteClaims("Your alarm is set.", [timer], judge("alarm_set", "Your alarm is set."), { utterance: "Set an alarm" })).text).toBe("Your alarm is set.");
  });
  test("read-only house call does not back device change", async () => {
    const receipt: ToolExecutionOutcome = { callId: "house", packageId: "house", args: { action: "find" }, status: "succeeded" };
    expect((await checkWriteClaims("The lights are off now.", [receipt], judge("device_changed", "The lights are off now."), { utterance: "Turn off the lights" })).text).toBe(EFFECT_NOTHING_LINES.device_changed);
  });
  test("review examples reach judge", async () => {
    for (const reply of ["Milk added.", "The lights are off now.", "Your reminder has been set."]) {
      let called = false;
      await checkWriteClaims(reply, [], async () => { called = true; return '{"claims":[]}'; }, { utterance: "Can you help?" });
      expect(called).toBe(true);
    }
  });
  test("write prompt omits the person's request", async () => {
    let prompt = "";
    await checkWriteClaims("Done.", [], async (p) => { prompt = p; return '{"claims":[]}'; }, { utterance: "Add eggs" });
    expect(prompt).not.toContain("Oh and eggs too.");
    expect(prompt).toContain("list_changed");
  });
  test("without a receipt claims bypass the old word gate, while a receipt keeps it", async () => {
    const reply = "The shopping list is deleted.";
    const claimJudge = async () => JSON.stringify({ claims: [{ sentence: reply, effect: "list_changed" }] });
    expect((await checkWriteClaims(reply, [], claimJudge, { utterance: "Delete the shopping list" })).text).toBe(EFFECT_NOTHING_LINES.list_changed);
    let called = false;
    const listCase = cases.find((c) => c.effect === "list_changed")!;
    expect((await checkWriteClaims(reply, [outcome(listCase)], async () => { called = true; return '{"claims":[]}'; })).text).toBe(reply);
    expect(called).toBe(false);
  });
  test("backing allowances apply to each claimed sentence", async () => {
    const reply = "Your shopping list is empty. Your alarm is set.";
    const read: ToolExecutionOutcome = { callId: "read", packageId: "remind", args: { action: "show_list" }, status: "succeeded" };
    const checked = await checkWriteClaims(reply, [read], async () => JSON.stringify({ claims: [
      { sentence: "Your shopping list is empty.", effect: "list_changed" },
      { sentence: "Your alarm is set.", effect: "alarm_set" },
    ] }), { utterance: "Show the list and alarm" });
    expect(checked.text).toBe(`Your shopping list is empty. ${EFFECT_NOTHING_LINES.alarm_set}`);
  });
});
