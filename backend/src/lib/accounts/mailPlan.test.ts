// MAIL-ANALYZE-02/03/04: the shared plan approval. The approval is bound to the exact plan payload by a hash;
// an opt-out removes items without changing the hash; a changed plan is refused.
import { describe, expect, test } from "bun:test";
import { approvedItems, planHash } from "./mailPlan";

const items = [{ id: "a", target: "x@example.com" }, { id: "b", target: "y@example.com" }];

describe("mailPlan", () => {
  test("planHash is stable across key order and differs by kind or content", () => {
    expect(planHash("unsubscribe", items)).toBe(planHash("unsubscribe", [{ target: "x@example.com", id: "a" }, { target: "y@example.com", id: "b" }]));
    expect(planHash("unsubscribe", items)).not.toBe(planHash("move", items));
    expect(planHash("unsubscribe", items)).not.toBe(planHash("unsubscribe", [items[0]!, { id: "b", target: "evil@example.com" }]));
    expect(planHash("unsubscribe", items)).toMatch(/^[0-9a-f]{64}$/);
  });

  test("approvedItems returns the plan minus opt-outs when the hash matches", () => {
    const hash = planHash("unsubscribe", items);
    expect(approvedItems("unsubscribe", items, { hash, optOut: [] })).toEqual(items);
    expect(approvedItems("unsubscribe", items, { hash, optOut: ["b"] })).toEqual([items[0]!]);
  });

  test("a changed plan, a wrong kind or an unknown opt-out id is refused", () => {
    const hash = planHash("unsubscribe", items);
    expect(() => approvedItems("unsubscribe", [...items, { id: "c", target: "z@example.com" }], { hash, optOut: [] })).toThrow("the plan changed since it was approved");
    expect(() => approvedItems("move", items, { hash, optOut: [] })).toThrow("the plan changed since it was approved");
    expect(() => approvedItems("unsubscribe", items, { hash, optOut: ["nope"] })).toThrow("that item is not in the plan");
  });
});
