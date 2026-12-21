import { expect, test } from "bun:test";
import { cardEditableFields } from "@/lib/cardEditableFields";

test("only plain values the person may change are offered for editing", () => {
  expect(cardEditableFields({ action: "send", to: "sage@example.com", amount: 12, note: "rent", list: ["a"], flag: true, empty: "" })).toEqual([{ key: "amount", type: "number", value: 12 }, { key: "note", type: "string", value: "rent" }]);
  expect(cardEditableFields({ action: "x" })).toEqual([]);
});
