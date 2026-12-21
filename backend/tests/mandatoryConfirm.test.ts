import { expect, test } from "bun:test";
import { mandatoryConfirm } from "@/lib/mandatoryConfirm";

test("some actions always need a click", () => {
  for (const action of ["push", "pull_request", "delete_session", "host_new", "purchase", "send_money"]) expect(mandatoryConfirm(action)).toBe(true);
  for (const action of ["add_item", "create_reminder", ""]) expect(mandatoryConfirm(action)).toBe(false);
});
