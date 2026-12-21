import { expect, test } from "bun:test";
import { strictestRule, type PlainRule } from "@/lib/plainRuleDecision";

const rule = (decision: PlainRule["decision"], action: string): PlainRule => ({ action, decision });

test("the strictest rule for an action wins", () => {
  expect(strictestRule([rule("allow", "shop"), rule("block", "shop"), rule("ask", "shop")], "shop")).toBe("block");
  expect(strictestRule([rule("allow", "shop"), rule("ask", "shop")], "shop")).toBe("ask");
  expect(strictestRule([rule("allow", "shop")], "shop")).toBe("allow");
});

test("no rule for the action says nothing, and a rule never loosens a required ask", () => {
  expect(strictestRule([rule("allow", "shop")], "mail")).toBeNull();
  expect(strictestRule([rule("allow", "shop")], "shop", { mustAsk: true })).toBe("ask");
  expect(strictestRule([rule("block", "shop")], "shop", { mustAsk: true })).toBe("block");
  expect(strictestRule([], "shop", { mustAsk: true })).toBe("ask");
});
