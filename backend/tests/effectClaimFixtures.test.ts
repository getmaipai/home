import { describe, expect, test } from "bun:test";
import { checkWriteClaims, EFFECT_NOTHING_LINES, writeClaimPrompt, type WriteEffect } from "@/lib/turnMachine/effectClaim";
import type { ToolExecutionOutcome } from "@/lib/turnContext";

/** One fixture case per write kind: a reply that claims the write, the receipt that backs it, and what a real
 * judge answers for the claim form and for the offer or question form. */
interface Case {
  kind: WriteEffect;
  /** The reply as it claims the write already happened. */
  reply: string;
  /** The same wording turned into an offer or question about the write. */
  offer: string;
  receipt: ToolExecutionOutcome;
  /** What the judge says the claiming reply claims. */
  claimed: WriteEffect[];
  /** What the judge says the offer claims (a real one says none). */
  offered: WriteEffect[];
}

const cases: Array<Case> = [
  // list_changed
  { kind: "list_changed", reply: "I added oat milk to your shopping list.", offer: "Want me to add oat milk to your shopping list?", receipt: { callId: "list", packageId: "remind", args: { action: "add_items" }, status: "succeeded" }, claimed: ["list_changed"], offered: [] },
  { kind: "list_changed", reply: "I deleted your shopping list.", offer: "Should I delete your shopping list?", receipt: { callId: "list-del", packageId: "remind", args: { action: "delete_list" }, status: "succeeded" }, claimed: ["list_changed"], offered: [] },
  // reminder_set
  { kind: "reminder_set", reply: "I set your reminder for tomorrow.", offer: "Want me to set a reminder for tomorrow?", receipt: { callId: "reminder", packageId: "remind", args: { action: "create_reminder" }, status: "succeeded" }, claimed: ["reminder_set"], offered: [] },
  { kind: "reminder_set", reply: "I cancelled your 7 am alarm.", offer: "Want me to cancel your 7 am alarm?", receipt: { callId: "reminder-cancel", packageId: "timer", args: { action: "cancel_alarm" }, status: "succeeded" }, claimed: ["reminder_set"], offered: [] },
  // alarm_set
  { kind: "alarm_set", reply: "I set your alarm for 7:15.", offer: "Want me to set your alarm for 7:15?", receipt: { callId: "alarm", packageId: "timer", args: { action: "set_alarm" }, status: "succeeded" }, claimed: ["alarm_set"], offered: [] },
  { kind: "alarm_set", reply: "I cleared your reminders.", offer: "Shall I clear your reminders?", receipt: { callId: "alarm-clear", packageId: "timer", args: { action: "cancel_alarm" }, status: "succeeded" }, claimed: ["alarm_set"], offered: [] },
  // device_changed
  { kind: "device_changed", reply: "I turned off the porch light.", offer: "Should I turn off the porch light?", receipt: { callId: "device", packageId: "house", args: { action: "turn_off" }, status: "succeeded" }, claimed: ["device_changed"], offered: [] },
  // memory_saved
  { kind: "memory_saved", reply: "I saved that you like oat milk.", offer: "Want me to save that you like oat milk?", receipt: { callId: "memory", packageId: "remember", args: { fact: "likes oat milk" }, status: "succeeded" }, claimed: ["memory_saved"], offered: [] },
  // memory_forgotten
  { kind: "memory_forgotten", reply: "I forgot that you like oat milk.", offer: "Want me to forget that you like oat milk?", receipt: { callId: "forget", packageId: "forget", args: {}, status: "succeeded" }, claimed: ["memory_forgotten"], offered: [] },
];

/** A fake judge that answers what a real one would: the effects listed for this fixture, nothing else. It also
 * records every prompt it saw, so a case can assert the judge was not called at all. */
const judgeFor = (effects: readonly WriteEffect[]) => {
  const prompts: string[] = [];
  const judge = async (prompt: string) => { prompts.push(prompt); return JSON.stringify({ effects }); };
  return { judge, prompts };
};

/** How many fixture cases have actually run; the canary reads it so a broken loader cannot pass silently. */
let ran = 0;

/** Every runnable case, three per fixture: the unbacked claim, the backed claim, and the offer. */
const runnable = cases.flatMap((fixture) => [
  { name: `${fixture.kind}: "${fixture.reply}"`, run: async () => {
    ran += 1;
    const claiming = judgeFor(fixture.claimed);
    expect((await checkWriteClaims(fixture.reply, [], claiming.judge)).text).toBe(EFFECT_NOTHING_LINES[fixture.kind]);
  } },
  { name: `${fixture.kind}: "${fixture.reply}" with its receipt`, run: async () => {
    ran += 1;
    const claiming = judgeFor(fixture.claimed);
    expect((await checkWriteClaims(fixture.reply, [fixture.receipt], claiming.judge)).text).toBe(fixture.reply);
  } },
  { name: `${fixture.kind}: offer "${fixture.offer}"`, run: async () => {
    ran += 1;
    const offering = judgeFor(fixture.offered);
    const result = await checkWriteClaims(fixture.offer, [], offering.judge);
    expect(result.text).toBe(fixture.offer);
    if (fixture.offered.length === 0) expect(offering.prompts.length).toBe(0);
  } },
]);

describe("TRUTH-03 write claim fixtures", () => {
  for (const fixture of runnable) test(fixture.name, fixture.run);

  test("every write kind named by the prompt has a fixture", () => {
    const prompt = writeClaimPrompt("Done.");
    const list = prompt.split("claims already happened: ")[1]?.split(".")[0] ?? "";
    const kinds = list.split(",").map((kind) => kind.trim()).filter(Boolean) as WriteEffect[];
    expect(kinds.length).toBeGreaterThan(0);
    expect(new Set(cases.map(({ kind }) => kind))).toEqual(new Set(kinds));
  });

  test("the claim check does not pass claims through without receipts", async () => {
    for (const fixture of cases) {
      const claiming = judgeFor(fixture.claimed);
      expect((await checkWriteClaims(fixture.reply, [], claiming.judge)).text).not.toBe(fixture.reply);
    }
  });

  test("canary: the fixture set is loaded and counted", () => {
    expect(cases.length).toBeGreaterThan(0);
    expect(ran).toBe(runnable.length);
    expect(ran).toBeGreaterThanOrEqual(18);
    for (const fixture of cases) {
      expect(typeof fixture.reply).toBe("string");
      expect(typeof fixture.offer).toBe("string");
      expect(fixture.receipt.status).toBe("succeeded");
    }
  });
});