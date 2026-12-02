import { expect, test } from "bun:test";
import { __clearSentUserMessagesForTests, rememberSentUserMessage, sentUserMessageFor } from "./sentUserMessages";

test("a remembered final user message comes back by turn id and the store is bounded", () => {
  __clearSentUserMessagesForTests();
  rememberSentUserMessage("t1", "Context for this turn\n\nThe person's words:\nhi");
  expect(sentUserMessageFor("t1")).toContain("The person's words");
  expect(sentUserMessageFor("nope")).toBeUndefined();
  for (let i = 0; i < 500; i++) rememberSentUserMessage(`x${i}`, "m");
  expect(sentUserMessageFor("t1")).toBeUndefined();
  expect(sentUserMessageFor("x499")).toBe("m");
});
