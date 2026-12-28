import { expect, test } from "bun:test";
import { cleanReplyLinks } from "./replyLinks";

test("keeps a grounded email address as plain text instead of exposing a mailto target", () => {
  expect(cleanReplyLinks("Contact name@example.com", [], ["name@example.com"]))
    .toBe("Contact name@example.com");
});
