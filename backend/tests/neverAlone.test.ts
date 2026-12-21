import { expect, test } from "bun:test";
import { neverAlone } from "@/lib/neverAlone";

test("things the helper never does on its own", () => {
  for (const action of ["purchase", "send_money", "delete_list", "change_password", "delete"]) expect(neverAlone({ action })).toBe(true);
  expect(neverAlone({ action: "send_mail", newRecipient: true })).toBe(true);
  expect(neverAlone({ action: "send_mail", newRecipient: false })).toBe(false);
  expect(neverAlone({ action: "add_item", forAnotherPerson: true })).toBe(true);
  expect(neverAlone({ action: "add_item" })).toBe(false);
});
