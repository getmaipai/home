import { expect, test } from "bun:test";
import { closedPushText } from "@/lib/closedPushText";

test("a push says only that something is waiting, never what", () => {
  expect(closedPushText(1)).toBe("Something is waiting for you.");
  expect(closedPushText(3)).toBe("3 things are waiting for you.");
  expect(closedPushText(0)).toBeNull();
  expect(closedPushText(-2)).toBeNull();
});
