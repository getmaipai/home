import { expect, test } from "bun:test";
import { approvalBadge } from "./approvalBadge";

test("the count on the rail", () => {
  expect(approvalBadge(0)).toBeNull();
  expect(approvalBadge(-1)).toBeNull();
  expect(approvalBadge(Number.NaN)).toBeNull();
  expect(approvalBadge(3)).toBe("3");
  expect(approvalBadge(9)).toBe("9");
  expect(approvalBadge(12)).toBe("12");
  expect(approvalBadge(120)).toBe("99+");
});
