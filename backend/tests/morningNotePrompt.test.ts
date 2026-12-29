import { expect, test } from "bun:test";
import { notePrompt } from "@/lib/accounts/morningNote";

test("the morning note asks only for what is linked", () => {
  expect(notePrompt({ mail: true, calendar: true })).toContain("Use the mail and calendar tools");
  const mailOnly = notePrompt({ mail: true, calendar: false });
  expect(mailOnly).toContain("Use the mail tool to look at recent mail.");
  expect(mailOnly).not.toContain("tomorrow's calendar");
});
