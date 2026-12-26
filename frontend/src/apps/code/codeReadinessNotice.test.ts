import { expect, test } from "bun:test";
import { codeReadinessNotice } from "./useCodeReadiness";

test("the Code readiness notice is one short line and one Fix action, paused or not", () => {
  expect(codeReadinessNotice({ reason: "not_paused", can_fix: true })).toEqual({ text: "Coding is paused", repairsLink: "Fix", level: "red" });
  expect(codeReadinessNotice({ reason: "sandbox", can_fix: true }).text).toBe("Coding is not ready");
  expect(codeReadinessNotice({ reason: "sandbox", can_fix: false }).repairsLink).toBeNull();
});
