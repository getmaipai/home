// A false "done" must not get through: a write's confirmation is the code-worded reply from the tool's receipt, never the model's.
import { describe, expect, test } from "bun:test";
import { confirmWrites } from "@/lib/turnMachine/writeConfirm";
import type { ToolExecutionOutcome } from "@/lib/turnContext";

const outcome = (packageId: string, args: Record<string, unknown>, text: string, status: ToolExecutionOutcome["status"] = "succeeded"): ToolExecutionOutcome =>
  ({ callId: `${packageId}-${text}`, packageId, args, status, result: { reply: { text }, actions: [] } });
const only = async () => '{"more": false}';
const more = async () => '{"more": true}';

const writes: Array<[string, Record<string, unknown>]> = [
  ["remind", { action: "add_items" }], ["remind", { action: "create_reminder" }], ["timer", { action: "set_alarm" }], ["house", { action: "turn_off" }],
  ["lights-off", {}], ["remember", { fact: "likes oat milk" }], ["mail", { action: "draft" }], ["mail", { action: "send" }],
  ["calendar", { action: "add" }], ["calendar", { action: "remove" }], ["calendar", { action: "rsvp" }], ["assistant", { action: "note_add" }], ["assistant", { action: "rule_set" }],
  ["code", { action: "start" }],
];

describe("confirmWrites", () => {
  for (const [packageId, args] of writes) {
    test(`${packageId} ${String(args.action ?? "")}: the model's wording is replaced by the receipt's`, async () => {
      expect(await confirmWrites("All done, I added milk and eggs!", [outcome(packageId, args, "From the receipt.")], only)).toBe("From the receipt.");
    });
  }
  test("text that says something beyond the confirmation follows the receipt line", async () => {
    expect(await confirmWrites("Two plus two is 4.", [outcome("remind", { action: "add_items" }, "Added milk.")], more)).toBe("Added milk.\n\nTwo plus two is 4.");
  });
  test("an unavailable or unreadable judge leaves only the receipt line", async () => {
    for (const judge of [async () => null, async () => "nonsense", async () => { throw Error("offline"); }]) {
      expect(await confirmWrites("Sure!", [outcome("remind", { action: "add_items" }, "Added milk.")], judge)).toBe("Added milk.");
    }
  });
  test("a turn that also read or failed keeps the model's answer after the receipt lines", async () => {
    const write = outcome("remind", { action: "add_items" }, "Added milk.");
    for (const other of [outcome("websearch", {}, "results"), outcome("timer", { action: "set_alarm" }, "no", "failed")]) {
      expect(await confirmWrites("Here is the rest.", [write, other], only)).toBe("Added milk.\n\nHere is the rest.");
    }
  });
  test("the note the model gets for a repeated write is never shown to the person", async () => {
    const note = outcome("remind", { action: "add_items" }, "This identical action was already done earlier in this turn.");
    expect(await confirmWrites("Done.", [outcome("remind", { action: "add_items" }, "Added milk."), note], only)).toBe("Added milk.");
  });
  test("reads, failed writes and a write with no reply text change nothing", async () => {
    for (const o of [outcome("remind", { action: "show_list" }, "Milk."), outcome("mail", { action: "search" }, "m1"), outcome("assistant", { action: "status" }, "ok"), outcome("remind", { action: "add_items" }, "no", "failed"), outcome("remind", { action: "add_items" }, "")]) {
      expect(await confirmWrites("Model text.", [o], only)).toBe("Model text.");
    }
  });
});
