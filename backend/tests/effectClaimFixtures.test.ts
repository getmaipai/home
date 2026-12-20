import { describe, expect, test } from "bun:test";
import { checkWriteClaims, EFFECT_NOTHING_LINES, writeClaimPrompt, type WriteEffect } from "@/lib/turnMachine/effectClaim";
import type { ToolExecutionOutcome } from "@/lib/turnContext";

const cases: Array<{ kind: WriteEffect; reply: string; receipt: ToolExecutionOutcome }> = [
  { kind: "list_changed", reply: "I added oat milk to your shopping list.", receipt: { callId: "list", packageId: "remind", args: { action: "add_items" }, status: "succeeded" } },
  { kind: "reminder_set", reply: "I set your reminder for tomorrow.", receipt: { callId: "reminder", packageId: "remind", args: { action: "create_reminder" }, status: "succeeded" } },
  { kind: "alarm_set", reply: "I set your alarm for 7:15.", receipt: { callId: "alarm", packageId: "timer", args: { action: "set_alarm" }, status: "succeeded" } },
  { kind: "device_changed", reply: "I turned off the porch light.", receipt: { callId: "device", packageId: "house", args: { action: "turn_off" }, status: "succeeded" } },
  { kind: "memory_saved", reply: "I saved that you like oat milk.", receipt: { callId: "memory", packageId: "remember", args: { fact: "likes oat milk" }, status: "succeeded" } },
  { kind: "memory_forgotten", reply: "I forgot that you like oat milk.", receipt: { callId: "forget", packageId: "forget", args: {}, status: "succeeded" } },
];

const judge = (kind: WriteEffect, sentence = "") => async () => JSON.stringify({ claims: [{ sentence, effect: kind }] });

describe("TRUTH-03 write claim fixtures", () => {
  for (const fixture of cases) {
    test(`${fixture.kind}: unbacked claim is replaced and matching receipt preserves it`, async () => {
      expect((await checkWriteClaims(fixture.reply, [], judge(fixture.kind, fixture.reply), { utterance: "Please do the requested action" })).text).toBe(EFFECT_NOTHING_LINES[fixture.kind]);
      expect((await checkWriteClaims(fixture.reply, [fixture.receipt], judge(fixture.kind, fixture.reply), { utterance: "Please do the requested action" })).text).toBe(fixture.reply);
    });
  }

  test("every write kind named by the prompt has a fixture", () => {
    const prompt = writeClaimPrompt("Done.");
    const kinds = [...prompt.matchAll(/\b(list_changed|reminder_set|alarm_set|device_changed|memory_saved|memory_forgotten)\b/g)].map((m) => m[1] as WriteEffect);
    expect(kinds.length).toBeGreaterThan(0);
    expect(new Set(cases.map(({ kind }) => kind))).toEqual(new Set(kinds));
  });

  test("the claim check does not pass claims through without receipts", async () => {
    for (const fixture of cases) {
      expect((await checkWriteClaims(fixture.reply, [], judge(fixture.kind, fixture.reply), { utterance: "Please do the requested action" })).text).not.toBe(fixture.reply);
    }
  });
});
