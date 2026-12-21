import { expect, test } from "bun:test";
import { unpromptedAllowed } from "@/lib/unpromptedDial";

test("off sends nothing, not even reminders the dial does not own", () => {
  for (const kind of ["suggestion", "checkin", "update"] as const) expect(unpromptedAllowed("off", kind)).toBe(false);
});
test("asked-for things always pass", () => {
  for (const level of ["off", "quiet", "normal", "chatty"] as const) expect(unpromptedAllowed(level, "requested")).toBe(true);
});
test("quiet allows updates only", () => {
  expect(unpromptedAllowed("quiet", "update")).toBe(true);
  expect(unpromptedAllowed("quiet", "suggestion")).toBe(false);
  expect(unpromptedAllowed("quiet", "checkin")).toBe(false);
});
test("normal adds suggestions", () => {
  expect(unpromptedAllowed("normal", "suggestion")).toBe(true);
  expect(unpromptedAllowed("normal", "checkin")).toBe(false);
});
test("chatty allows everything", () => expect(unpromptedAllowed("chatty", "checkin")).toBe(true));
