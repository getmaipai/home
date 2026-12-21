import { describe, expect, test } from "bun:test";
import { parsePlainRule, plainRuleDecision } from "@/lib/plainRuleDecision";
import { brakeFor } from "@/lib/toolBrake";
import { decideMailWrite } from "@/lib/accounts/mailSend";
import { decideCalendarWrite } from "@/lib/accounts/calWrite";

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
  test("device, scheduled, background, robot, computer and companion gates cannot be loosened by allow", () => {
    for (const name of ["device.pair", "assistant.task_add", "background.run", "robot.approve", "computer.grant", "companion.publish"]) {
      expect(plainRuleDecision([{ action: "purchase", decision: "allow" }], name, { mustAsk: true, role: "adult" })).toBe("ask");
    }
  });
});
