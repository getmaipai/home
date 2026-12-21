import { expect, test } from "bun:test";
import { offerDue } from "@/lib/offerDue";

test("offers only after twenty unchanged yeses, not while declined recently, never for a child", () => {
  expect(offerDue({ streak: 20, declinedRecently: false, restricted: false })).toBe(true);
  expect(offerDue({ streak: 19, declinedRecently: false, restricted: false })).toBe(false);
  expect(offerDue({ streak: 25, declinedRecently: true, restricted: false })).toBe(false);
  expect(offerDue({ streak: 25, declinedRecently: false, restricted: true })).toBe(false);
});
