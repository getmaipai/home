import { expect, test } from "bun:test";
import { ruleForAction } from "@/lib/ruleForAction";

const rules = [{ action: "shop", decision: "block" as const, words: "never buy" }, { action: "mail", decision: "allow" as const, words: "just send" }];

test("a written rule wins only when one exists; a child never gets allow", () => {
  expect(ruleForAction(rules, "shop", false)).toBe("block");
  expect(ruleForAction(rules, "mail", false)).toBe("allow");
  expect(ruleForAction(rules, "mail", true)).toBe("ask");
  expect(ruleForAction(rules, "shop", true)).toBe("block");
  expect(ruleForAction(rules, "other", false)).toBeNull();
});
