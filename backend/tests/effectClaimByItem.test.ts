import { expect, test } from "bun:test";
import { checkWriteClaims } from "@/lib/turnMachine/effectClaim";
import type { ToolExecutionOutcome } from "@/lib/turnContext";

const ok = (packageId: string, args: Record<string, unknown>): ToolExecutionOutcome => ({ callId: "c", packageId, status: "succeeded", args, via: "tool_call" }) as ToolExecutionOutcome;
const judge = (effect: string) => async () => JSON.stringify({ effects: [effect] });
const eggs = ok("remind", { action: "remove_items", list: "shopping", items: ["eggs"] });
const alarm = ok("timer", { action: "set_alarm", expression: "6:30 tomorrow" });

test("a recap of an item written earlier is left alone", async () => {
  const list = "Got it. Eggs removed from the shopping list.";
  expect((await checkWriteClaims(list, [], judge("list_changed"), { personOutcomes: [eggs], utterance: "Thanks, all noted." })).text).toBe(list);
  const clock = "I've set the alarm for 6:30 tomorrow.";
  expect((await checkWriteClaims(clock, [], judge("alarm_set"), { personOutcomes: [alarm], utterance: "Thanks." })).text).toBe(clock);
});

test("a claim about another item is still caught, even when referring back", async () => {
  for (const reply of ["I added milk to your shopping list.", "Yes, I already added milk to your shopping list."]) {
    expect((await checkWriteClaims(reply, [], judge("list_changed"), { personOutcomes: [eggs], utterance: "Did you add the milk?" })).text, reply).toStartWith("I haven't");
  }
});

test("a receipt of another kind or a failed one does not back a claim", async () => {
  const reply = "I've set the alarm for 6:30.";
  expect((await checkWriteClaims(reply, [], judge("alarm_set"), { personOutcomes: [eggs], utterance: "ok" })).text).toStartWith("I haven't");
  expect((await checkWriteClaims(reply, [], judge("alarm_set"), { personOutcomes: [{ ...alarm, status: "failed" }], utterance: "ok" })).text).toStartWith("I haven't");
});

test("the list name alone is not an item", async () => {
  const reply = "I updated your shopping list.";
  expect((await checkWriteClaims(reply, [], judge("list_changed"), { personOutcomes: [eggs], utterance: "ok" })).text).toStartWith("I haven't");
});

test("an item stored as a joined phrase still matches each thing in it", async () => {
  const both = ok("remind", { action: "add_items", list: "shopping", items: ["eggs and bread"], expression: "milk, cheese & jam" });
  for (const thing of ["bread", "eggs", "cheese", "jam"]) {
    const reply = `I added ${thing} to your list.`;
    expect((await checkWriteClaims(reply, [], judge("list_changed"), { personOutcomes: [both], utterance: "ok" })).text, thing).toBe(reply);
  }
});
