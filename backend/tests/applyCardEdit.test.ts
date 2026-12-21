import { expect, test } from "bun:test";
import { editSummary } from "@/lib/editSummary";

test("says what a person changed before saying yes", () => {
  expect(editSummary({ note: "rent", amount: 12 }, { note: "rent", amount: 15 })).toBe("You changed amount from 12 to 15.");
  expect(editSummary({ note: "a", amount: 1 }, { note: "b", amount: 2 })).toBe("You changed note from a to b and amount from 1 to 2.");
  expect(editSummary({ note: "a" }, { note: "a" })).toBeNull();
});
