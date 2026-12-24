import { expect, test } from "bun:test";
import { parsePlainRules } from "@/lib/plainRuleDecision";

test("parsePlainRules keeps well-formed rows and drops the rest", () => {
  const raw = JSON.stringify([
    { action: "send_message", decision: "ask" },
    { action: "delete", decision: "maybe" },
    { action: 3, decision: "allow" },
    null,
    { action: "run", decision: "block" },
  ]);
  expect(parsePlainRules(raw)).toEqual([{ action: "send_message", decision: "ask" }, { action: "run", decision: "block" }]);
});

test("parsePlainRules returns nothing for unusable input", () => {
  expect(parsePlainRules("not json")).toEqual([]);
  expect(parsePlainRules("{}")).toEqual([]);
  expect(parsePlainRules(undefined)).toEqual([]);
});
