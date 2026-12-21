import { expect, test } from "bun:test";
import { mergeCardEdit } from "@/lib/cardEdit";

const args = { action: "send", to: "sage@example.com", amount: 12, note: "rent" };

test("an edit changes only values the card already has, keeping their type", () => {
  expect(mergeCardEdit(args, { amount: 15, note: "March rent" })).toEqual({ ok: true, args: { ...args, amount: 15, note: "March rent" } });
  expect(args.amount).toBe(12);
});

test("an edit cannot add a field, change the action or who it goes to, or change a type", () => {
  for (const edit of [{ cc: "x@example.com" }, { action: "delete" }, { to: "nova@example.com" }, { amount: "15" }, { note: "" }, { amount: Number.NaN }]) {
    expect(mergeCardEdit(args, edit as Record<string, unknown>).ok, JSON.stringify(edit)).toBe(false);
  }
});
