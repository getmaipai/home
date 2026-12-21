import { expect, test } from "bun:test";
import { upsertPlainRule } from "@/lib/upsertPlainRule";

test("one rule per action; the newest words win", () => {
  const rules = upsertPlainRule([], "shop", "ask", "ask me before buying");
  expect(rules).toEqual([{ action: "shop", decision: "ask", words: "ask me before buying" }]);
  expect(upsertPlainRule(rules, "shop", "block", "  never buy things  ")).toEqual([{ action: "shop", decision: "block", words: "never buy things" }]);
  expect(upsertPlainRule(rules, "mail", "allow", "just send mail")).toHaveLength(2);
  expect(upsertPlainRule(rules, "shop", "block", "   ")).toEqual(rules);
  expect(upsertPlainRule(rules, "", "block", "x")).toEqual(rules);
  expect(rules).toHaveLength(1);
});
