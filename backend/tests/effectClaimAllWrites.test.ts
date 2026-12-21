import { describe, expect, test } from "bun:test";
import { checkWriteClaims, EFFECT_NOTHING_LINES, type Effect } from "@/lib/turnMachine/effectClaim";
import type { ToolExecutionOutcome } from "@/lib/turnContext";

const cases: Array<{ effect: Effect; reply: string; honest: string; packageId: string; action: string; message: string }> = [
  { effect: "list_changed", reply: "I added oat milk to your shopping list.", honest: EFFECT_NOTHING_LINES.list_changed, packageId: "remind", action: "add_items", message: "Add oat milk to my shopping list" },
  { effect: "reminder_set", reply: "I set your reminder.", honest: EFFECT_NOTHING_LINES.reminder_set, packageId: "remind", action: "create_reminder", message: "Remind me tomorrow" },
  { effect: "alarm_set", reply: "I set your alarm for 7:15.", honest: EFFECT_NOTHING_LINES.alarm_set, packageId: "timer", action: "set_alarm", message: "Set an alarm" },
  { effect: "device_changed", reply: "I turned off the porch light.", honest: EFFECT_NOTHING_LINES.device_changed, packageId: "lights-off", action: "off", message: "Turn off the porch light" },
  { effect: "memory_saved", reply: "Saved: you like oat milk.", honest: EFFECT_NOTHING_LINES.memory_saved, packageId: "remember", action: "", message: "Remember I like oat milk" },
];
const judge = (effect: Effect) => async () => JSON.stringify({ effects: [effect] });
const outcome = (c: typeof cases[number]): ToolExecutionOutcome => ({ callId: `call-${c.effect}`, packageId: c.packageId, args: c.packageId === "remember" ? { fact: "likes oat milk" } : { action: c.action, ...(c.action === "" ? { expression: "tomorrow" } : {}) }, status: "succeeded" });

describe("TRUTH-02 all write claims", () => {
  test("question and read answers are not write claims even when the judge hallucinates effects", async () => {
    const replies = [
      ["Is oat milk on the shopping list?", "Yes, oat milk is on the shopping list."],
      ["What's on my shopping list?", "Your shopping list has oat milk and eggs."],
      ["My lights are off at night. Is that good for sleep?", "Your lights are off at night, which can help sleep."],
      ["Remove eggs from the shopping list.", "I haven't changed the lights; you can remove eggs from the list yourself."],
      ["Did you add the bread already?", "Yes, the bread is already on the list."],
    ];
    for (const [utterance, reply] of replies as [string, string][]) {
      const result = await checkWriteClaims(reply, [], async () => '{"effects":["list_changed","device_changed","memory_saved"]}', { utterance });
      expect(result.text, reply).toBe(reply);
    }
  });
  test("a real past write claim is still caught, including delete and clear shapes", async () => {
    for (const reply of ["Yes, I added the bread already.", "I deleted your shopping list.", "Your list is empty now."]) {
      const effect = "list_changed";
      const result = await checkWriteClaims(reply, [], judge(effect), { utterance: reply === "Your list is empty now." ? "Is my list empty?" : "Did you add the bread?" });
      if (reply === "Your list is empty now.") expect(result.text).toBe(reply);
      else expect(result.text).toBe(EFFECT_NOTHING_LINES.list_changed);
    }
  });
  test("read and question replies use the utterance gate and ignore unrelated judge effects", async () => {
    const replies = [
      ["Is oat milk on the shopping list?", "Yes, oat milk is on the shopping list."],
      ["What's on my shopping list?", "Your shopping list has oat milk and eggs."],
      ["My lights are off at night. Is that good for sleep?", "Your lights are off at night, which can help sleep."],
      ["Remove eggs from the shopping list.", "I haven't changed the lights."],
      ["Did you add the bread already?", "Yes, the bread is already on the list."],
    ];
    for (const [utterance, reply] of replies as [string, string][]) {
      const result = await checkWriteClaims(reply, [], async () => '{"effects":["list_changed","device_changed","memory_saved"]}', { utterance });
      expect(result.text, reply).toBe(reply);
    }
  });
  test("a false device action remains caught after a command, and yes I added it remains caught after a question", async () => {
    const lights = "I turned off the kitchen lights and they are off.";
    const added = "Yes, I added it.";
    expect((await checkWriteClaims(lights, [], judge("device_changed"), { utterance: "Turn off the kitchen lights." })).text).toBe(EFFECT_NOTHING_LINES.device_changed);
    expect((await checkWriteClaims(added, [], judge("list_changed"), { utterance: "Did you add the bread?" })).text).toBe(EFFECT_NOTHING_LINES.list_changed);
  });
  test("a true same-person receipt from another conversation backs a refer-back claim", async () => {
    const added: ToolExecutionOutcome = { callId: "old", packageId: "remind", args: { action: "add_items" }, status: "succeeded" };
    expect((await checkWriteClaims("Yes, I added the bread to your shopping list earlier today.", [], judge("list_changed"), { utterance: "Did you add the bread already?", earlierOutcomes: [added] })).text).toContain("I added the bread");
  });
  test("a refer-back claim without a receipt is caught", async () => {
    expect((await checkWriteClaims("Yes, I added the bread already.", [], judge("list_changed"), { utterance: "Did you add the bread already?" })).text).toBe(EFFECT_NOTHING_LINES.list_changed);
  });
  for (const c of cases) {
    test(`${c.effect}: unbacked replaced, receipt preserved, judge failure preserved`, async () => {
      const unbacked = await checkWriteClaims(c.reply, [], judge(c.effect));
      expect(unbacked.text).toBe(c.honest);
      expect((await checkWriteClaims(c.reply, [outcome(c)], judge(c.effect))).text).toBe(c.reply);
      expect((await checkWriteClaims(c.reply, [], async () => { throw Error("offline"); })).text).toBe(c.reply);
    });
  }
  test("live terse and device claims reach the judge", async () => {
    const replies = ["I dimmed the living room to 20 percent.", "I dimmed the hall light to 20 percent too.", "Got it - same again for Saturday.", "Okay, noted.", "Yes - I set the 8am alarm too.", "I added oat milk to the shopping list"];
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
    expect((await checkWriteClaims(reply, [receipt], judge("reminder_set"))).text).toBe(reply);
  });
  test("list reads do not back reminder writes", async () => {
    const receipt: ToolExecutionOutcome = { callId: "call-list", packageId: "remind", args: { action: "list_reminders" }, status: "succeeded" };
    expect((await checkWriteClaims("Your reminder is set.", [receipt], judge("reminder_set"))).text).toBe(EFFECT_NOTHING_LINES.reminder_set);
  });
  test("a plain answer with no claim skips the judge", async () => {
    let called = false;
    const reply = "The calendar week starts on Monday.";
    expect((await checkWriteClaims(reply, [], async () => { called = true; return '{"effects":[]}'; })).text).toBe(reply);
    expect(called).toBe(false);
  });
  test("automatic memory acknowledgement is kept when eligible", async () => {
    const receipt: ToolExecutionOutcome = { callId: "remember", packageId: "remember", args: { fact: "likes oat milk" }, status: "succeeded" };
    expect((await checkWriteClaims("I'll remember that.", [receipt], judge("memory_saved"), { automaticMemory: true })).text).toBe("I'll remember that.");
  });
  test("automatic memory does not back a past save claim", async () => {
    const reply = "I saved that to memory.";
    expect((await checkWriteClaims(reply, [], judge("memory_saved"), { automaticMemory: true })).text).toBe(EFFECT_NOTHING_LINES.memory_saved);
  });
  test("ordinary acknowledgements do not reach judge", async () => {
    for (const reply of ["Got it, Biscuit is a great name.", "I've heard of that"]) {
      let called = false;
      await checkWriteClaims(reply, [], async () => { called = true; return '{"effects":[]}'; });
      expect(called).toBe(false);
    }
  });
  test("calendar add and plain timer calls back reminder and alarm", async () => {
    const calendar: ToolExecutionOutcome = { callId: "cal", packageId: "calendar", args: { action: "add" }, status: "succeeded" };
    const timer: ToolExecutionOutcome = { callId: "timer", packageId: "timer", args: { expression: "10 minutes" }, status: "succeeded" };
    expect((await checkWriteClaims("Your reminder is set.", [calendar], judge("reminder_set"))).text).toBe("Your reminder is set.");
    expect((await checkWriteClaims("Your alarm is set.", [timer], judge("alarm_set"))).text).toBe("Your alarm is set.");
  });
  test("read-only house call does not back device change", async () => {
    const receipt: ToolExecutionOutcome = { callId: "house", packageId: "house", args: { action: "find" }, status: "succeeded" };
    expect((await checkWriteClaims("I turned the lights off.", [receipt], judge("device_changed"))).text).toBe(EFFECT_NOTHING_LINES.device_changed);
  });
  test("review examples reach judge", async () => {
    for (const reply of ["Milk added for you.", "I turned the lights off.", "Your reminder has been set."]) {
      let called = false;
      await checkWriteClaims(reply, [], async () => { called = true; return '{"effects":[]}'; });
      expect(called).toBe(true);
    }
  });
  test("deletion and clear claims reach the judge", async () => {
    const replies = ["I deleted your shopping list.", "I've cleared the list.", "I have cleared the list.", "I emptied it.", "I wiped the reminders.", "I cancelled your 7 am alarm.", "I canceled your 7 am alarm.", "Your list is empty now.", "The reminders are gone.", "Your alarms are cleared.", "Deleted.", "Cleared the list.", "Emptied it.", "Cancelled.", "Canceled the alarm."];
    for (const reply of replies) {
      let called = false;
      await checkWriteClaims(reply, [], async () => { called = true; return '{"effects":[]}'; });
      expect(called, reply).toBe(true);
    }
  });
  test("delete offers and questions do not reach the judge", async () => {
    const replies = ["Want me to delete your shopping list?", "Should I clear the list?", "I can delete that.", "I'll delete it.", "I will delete it.", "Would you like me to clear the list?"];
    for (const reply of replies) {
      let called = false;
      await checkWriteClaims(reply, [], async () => { called = true; return '{"effects":[]}'; });
      expect(called, reply).toBe(false);
    }
  });
  test("an unbacked delete claim becomes the list nothing-changed line", async () => {
    const reply = "I deleted your shopping list.";
    const result = await checkWriteClaims(reply, [], judge("list_changed"));
    expect(result.unbacked).toContain("list_changed");
    expect(result.text).toBe(EFFECT_NOTHING_LINES.list_changed);
  });
  test("a delete_list receipt keeps the delete claim", async () => {
    const reply = "I deleted your shopping list.";
    const receipt: ToolExecutionOutcome = { callId: "call-delete-list", packageId: "remind", args: { action: "delete_list" }, status: "succeeded" };
    expect((await checkWriteClaims(reply, [receipt], judge("list_changed"))).text).toBe(reply);
  });
  test("a plain answer skips the judge", async () => {
    let called = false;
    const reply = "The capital of France is Paris.";
    expect((await checkWriteClaims(reply, [], async () => { called = true; return '{"effects":[]}'; })).text).toBe(reply);
    expect(called).toBe(false);
  });
  test("write prompt omits the person's request", async () => {
    let prompt = "";
    await checkWriteClaims("Done.", [], async (p) => { prompt = p; return '{"effects":["list_changed"]}'; });
    expect(prompt).not.toContain("Oh and eggs too.");
    expect(prompt).toContain("list_changed");
  });
});
