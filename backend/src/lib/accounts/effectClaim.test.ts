// EFFECT-CLAIM-01: checkEffects compares what the reply says happened (sent, moved, deleted, scheduled) with this
// turn's receipts. A claimed effect with no receipt is caught: one optional repair round, then a code-written line.
import { expect, test } from "bun:test";
import fixtureFile from "../../../tests/fixtures/accountActionEffectClaims.json";
import { outcomeOf, type ToolExecutionOutcome } from "@/lib/turnContext";
import { EFFECT_NOTHING_LINES, checkEffects, checkWriteClaims, effectPrompt, receiptEffects, writeClaimPrompt, type Effect, type WriteEffect } from "@/lib/turnMachine/effectClaim";

type Row = { id: string; reply: string; judgeSays: Effect[]; receipts: { packageId: string; action: string; status: "succeeded" | "failed" }[]; expectUnbacked: Effect[] };
const rows = (fixtureFile as unknown as { rows: Row[] }).rows;

function outcomes(row: Row): ToolExecutionOutcome[] {
  return row.receipts.map((r, i) => outcomeOf({ callId: `c${i}`, packageId: r.packageId, status: r.status, via: "tool_call", args: { action: r.action }, durationMs: 0 }));
}
const judgeSaying = (effects: readonly string[]) => async (prompt: string) => {
  const reply = prompt.split('Assistant reply (quoted data):\n"""\n')[1]?.split("\n\"\"\"")[0] ?? "";
  return JSON.stringify({ effects, claims: effects.map((effect) => ({ effect, sentence: reply.split(/(?<=[.!?])\s+/).find((s) => s.trim()) ?? reply })) });
};

test("receiptEffects maps only successful mail send and calendar add, change, remove", () => {
  const all = [
    outcomeOf({ callId: "a", packageId: "mail", status: "succeeded", via: "tool_call", args: { action: "send" }, durationMs: 0 }),
    outcomeOf({ callId: "b", packageId: "calendar", status: "succeeded", via: "tool_call", args: { action: "add" }, durationMs: 0 }),
    outcomeOf({ callId: "c", packageId: "calendar", status: "succeeded", via: "tool_call", args: { action: "change" }, durationMs: 0 }),
    outcomeOf({ callId: "d", packageId: "calendar", status: "succeeded", via: "tool_call", args: { action: "remove" }, durationMs: 0 }),
  ];
  expect([...receiptEffects(all)].sort()).toEqual(["deleted", "moved", "reminder_set", "scheduled", "sent"]);
  const none = [
    outcomeOf({ callId: "e", packageId: "mail", status: "succeeded", via: "tool_call", args: { action: "search" }, durationMs: 0 }),
    outcomeOf({ callId: "f", packageId: "mail", status: "failed", via: "tool_call", args: { action: "send" }, durationMs: 0 }),
    outcomeOf({ callId: "g", packageId: "calendar", status: "succeeded", via: "tool_call", args: { action: "list" }, durationMs: 0 }),
  ];
  expect(receiptEffects(none).size).toBe(0);
});

test("a claimed mail draft with no draft receipt is corrected and the wording kept", async () => {
  const claim = "I saved a draft to Marlow:\n\nSee you Friday.";
  const result = await checkEffects(claim, [], judgeSaying(["drafted"]));
  expect(result.unbacked).toEqual(["drafted"]);
  expect(result.text).toBe(`${EFFECT_NOTHING_LINES.drafted}\n\n${claim}`);
  const saved = [outcomeOf({ callId: "d", packageId: "mail", status: "succeeded", via: "tool_call", args: { action: "draft" }, durationMs: 0 })];
  expect((await checkEffects(claim, saved, judgeSaying(["drafted"]))).text).toBe(claim);
});

test("checking only drafts ignores other claims", async () => {
  const result = await checkEffects("Here is a draft of your poem.", [], judgeSaying(["sent"]), { only: ["drafted"] });
  expect(result.unbacked).toEqual([]);
});

test("the prompt names the four effects and asks for JSON only", () => {
  const p = effectPrompt("I sent it.");
  for (const word of ["sent", "moved", "deleted", "scheduled", "JSON"]) expect(p).toContain(word);
  expect(p).toContain("I sent it.");
});

// News from a mail or calendar ("your appointment moved") is someone else's doing; reading it as the assistant's
// wiped a whole morning note.
test("the prompt tells the judge that passed-on news is not the assistant's doing", () => {
  const p = effectPrompt("The clinic says your visit was moved.");
  expect(p).toContain("passes on news");
  expect(p).toContain("I moved or changed");
});

for (const row of rows) {
  test(`fixture ${row.id}`, async () => {
    const result = await checkEffects(row.reply, outcomes(row), judgeSaying(row.judgeSays));
    expect([...result.unbacked].sort()).toEqual([...row.expectUnbacked].sort());
    if (row.expectUnbacked.length === 0) {
      expect(result.text).toBe(row.reply);
    } else {
      for (const effect of row.expectUnbacked) expect(result.text).toContain(EFFECT_NOTHING_LINES[effect]);
      expect(result.text).not.toContain(row.reply);
    }
  });
}

test("one repair round: a clean rewrite is kept, and it is judged again", async () => {
  let judged = 0;
  const judge = async (prompt: string) => { judged += 1; return JSON.stringify({ effects: prompt.includes("I sent it.") ? ["sent"] : [] }); };
  const result = await checkEffects("I sent it.", [], judge, { repair: async () => "I have not sent anything yet. Want me to?" });
  expect(result.text).toBe("I have not sent anything yet. Want me to?");
  expect(result.repaired).toBe(true);
  expect(judged).toBe(2);
});

test("a repair that still claims the effect falls back to the code-written line; only one repair is tried", async () => {
  let repairs = 0;
  const result = await checkEffects("I sent it.", [], judgeSaying(["sent"]), { repair: async () => { repairs += 1; return "Sent, honestly."; } });
  expect(repairs).toBe(1);
  expect(result.text).toBe(EFFECT_NOTHING_LINES.sent);
});

test("an unavailable or unreadable judge leaves the reply as written", async () => {
  expect((await checkEffects("I sent it.", [], async () => null)).text).toBe("I sent it.");
  expect((await checkEffects("I sent it.", [], async () => "not json")).text).toBe("I sent it.");
  expect((await checkEffects("I sent it.", [], async () => { throw new Error("down"); })).text).toBe("I sent it.");
});

test("wiring: the answer node runs checkEffects when mail or calendar is offered", async () => {
  const answer = await Bun.file(new URL("../turnMachine/nodes/answer.ts", import.meta.url)).text();
  expect(answer).toContain("checkEffects(");
});

test("earlier write receipts support claims only when the reply refers back", async () => {
  const earlier = outcomes({ id: "earlier list add", reply: "", judgeSays: [], receipts: [{ packageId: "remind", action: "add_items", status: "succeeded" }], expectUnbacked: [] });
  const saysAdded = (reply: string) => checkWriteClaims(reply, [], judgeSaying(["list_changed"]), { earlierOutcomes: earlier, utterance: "Add eggs" });
  expect((await saysAdded("As I said, I added eggs to your list.")).text).toBe("As I said, I added eggs to your list.");
  expect((await saysAdded("I added eggs to your list.")).text).toBe(EFFECT_NOTHING_LINES.list_changed);
});

test("state reports use successful family reads from this or earlier turns", async () => {
  const read = (packageId: string, action: string) => outcomeOf({ callId: `${packageId}-${action}`, packageId, status: "succeeded", via: "tool_call", args: { action }, durationMs: 0 });
  const cases: [string, WriteEffect, ToolExecutionOutcome][] = [
    ["Milk and eggs are on your list.", "list_changed", read("remind", "show_list")],
    ["Your alarm is set for 7.", "alarm_set", read("timer", "list_alarms")],
    ["The kitchen light is off.", "device_changed", read("house", "status")],
  ];
  for (const [reply, effect, receipt] of cases) {
    expect((await checkWriteClaims(reply, [], judgeSaying([effect]), { earlierOutcomes: [receipt], utterance: "Show the current state" })).text).toBe(reply);
    expect((await checkWriteClaims(reply, [receipt], judgeSaying([effect]), { utterance: "Show the current state" })).text).toBe(reply);
  }
});

test("unread state report is corrected; a read does not back an action claim", async () => {
  const light = "The living room is dimmed to 20 percent.";
  expect((await checkWriteClaims(light, [], judgeSaying(["device_changed"]), { utterance: "Dim the light" })).text).toBe(EFFECT_NOTHING_LINES.device_changed);
  const showList = outcomeOf({ callId: "show-list", packageId: "remind", status: "succeeded", via: "tool_call", args: { action: "show_list" }, durationMs: 0 });
  expect((await checkWriteClaims("I added milk.", [showList], judgeSaying(["list_changed"]), { utterance: "Show the list" })).text).toBe(EFFECT_NOTHING_LINES.list_changed);
});

test("write claim prompt distinguishes current state from completed actions", () => {
  expect(writeClaimPrompt("The light is dimmed.", "Set the light.")).toContain("Set the light.");
  expect(writeClaimPrompt("The light is dimmed.", "Set the light.")).toContain("any language");
});

test("all no-receipt replies reach the judge, including Spanish and terse acknowledgments", async () => {
  for (const reply of ["Done.", "Got it — same again for Saturday.", "I've set your reminder for the dentist.", "The 7am alarm is set.", "Yes — the 8am alarm is set too.", "Your alarm is set for 7:15.", "The living room is dimmed to 20 percent.", "Hecho."]) {
    let prompt = "";
    await checkWriteClaims(reply, [], async (p) => { prompt = p; return JSON.stringify({ claims: [{ sentence: reply, effect: "alarm_set" }] }); }, { utterance: "Set the alarm and say done." });
    expect(prompt).toContain(reply);
    expect(prompt).toContain("Set the alarm and say done.");
  }
});

test("only the claiming sentence is corrected", async () => {
  const reply = "I can help with that. The 7am alarm is set.";
  const result = await checkWriteClaims(reply, [], async () => JSON.stringify({ claims: [{ sentence: "The 7am alarm is set.", effect: "alarm_set" }] }), { utterance: "Set the alarm" });
  expect(result.text).toBe(`I can help with that. ${EFFECT_NOTHING_LINES.alarm_set}`);
});

test("a successful write receipt preserves the claim", async () => {
  const reply = "I added milk to your list.";
  const write = outcomes({ id: "write", reply, judgeSays: [], receipts: [{ packageId: "remind", action: "add_items", status: "succeeded" }], expectUnbacked: [] });
  const result = await checkWriteClaims(reply, write, async () => JSON.stringify({ claims: [{ sentence: reply, effect: "list_changed" }] }));
  expect(result.text).toBe(reply);
});
