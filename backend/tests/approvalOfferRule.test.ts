import { expect, test } from "bun:test";
import { shouldOfferStopAsking } from "@/lib/approvalOffer";

const yes = { accepted: true, edited: false };
test("twenty unchanged yeses in a row offers", () => expect(shouldOfferStopAsking(Array(20).fill(yes), false)).toBe(true));
test("nineteen does not", () => expect(shouldOfferStopAsking(Array(19).fill(yes), false)).toBe(false));
test("an edit or a no resets the run", () => {
  expect(shouldOfferStopAsking([...Array(20).fill(yes), { accepted: true, edited: true }], false)).toBe(false);
  expect(shouldOfferStopAsking([{ accepted: false, edited: false }, ...Array(19).fill(yes)], false)).toBe(false);
});
test("only the newest run counts", () => expect(shouldOfferStopAsking([{ accepted: false, edited: false }, ...Array(20).fill(yes)], false)).toBe(true));
test("never offers twice", () => expect(shouldOfferStopAsking(Array(40).fill(yes), true)).toBe(false));
