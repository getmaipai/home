import { describe, expect, test } from "bun:test";
import { parsePlainRule, plainRuleDecision } from "@/lib/plainRuleDecision";
import { brakeFor } from "@/lib/toolBrake";

describe("STEER-08 written rules", () => {
  test("a child's allow cannot loosen a decision that requires asking", () => {
    expect(plainRuleDecision([{ action: "purchase", decision: "allow" }], "purchase", { mustAsk: true, role: "child" })).toBe("ask");
    expect(plainRuleDecision([{ action: "purchase", decision: "allow" }], "purchase", { role: "child" })).toBe("allow");
  });
  test("the sentence itself becomes an ask rule and unreadable words never become allow", () => {
    expect(parsePlainRule("ask me before buying anything")).toEqual({ action: "purchase", decision: "ask" });
    expect(parsePlainRule("whenever the moon is blue")).toBeNull();
    const rule = parsePlainRule("ask me before buying anything")!;
    expect(plainRuleDecision([rule], "lists.add")).toBe("ask");
    expect(plainRuleDecision([parsePlainRule("ask me before sending email")!], "mail.send")).toBe("ask");
    expect(plainRuleDecision([rule], "assistant.watch_add")).toBe("ask");
  });
  test("block wins, while allow never bypasses a required ask", () => {
    expect(plainRuleDecision([{ action: "purchase", decision: "allow" }, { action: "purchase", decision: "block" }], "purchase")).toBe("block");
    expect(plainRuleDecision([{ action: "purchase", decision: "allow" }], "purchase", { mustAsk: true })).toBe("ask");
  });
  test("the real tool brake preserves child and unknown-speaker outcomes for allow, while ask and block tighten", () => {
    const input = { tool: "lists" as const, action: "add", args: {}, actor: { id: "child-1", role: "child", band: "child" as const }, listScope: "person" as const, tainted: false, mode: "do" as const };
    const baseline = brakeFor(input);
    expect(brakeFor({ ...input, plainRules: [{ action: "lists.add", decision: "allow" }] })).toEqual(baseline);
    expect(brakeFor({ ...input, plainRules: [{ action: "lists.add", decision: "block" }] }).decision).toBe("never");
    expect(brakeFor({ ...input, plainRules: [{ action: "lists.add", decision: "ask" }] }).decision).toBe("ask");
    const unknown = brakeFor({ ...input, actor: { id: "", role: "unknown", band: "child" } });
    expect(brakeFor({ ...input, actor: { id: "", role: "unknown", band: "child" }, plainRules: [{ action: "lists.add", decision: "allow" }] })).toEqual(unknown);
  });
});
