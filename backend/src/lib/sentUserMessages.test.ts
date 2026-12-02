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

test("invalidateSentUserMessages drops every stored block, and a pass invalidation or memory removal calls it", async () => {
  const { invalidateSentUserMessages } = await import("./sentUserMessages");
  const { invalidatePass, invalidatePassForSetting } = await import("./filter/passCache");
  rememberSentUserMessage("a", "Context\nmemory: favorite color teal");
  invalidateSentUserMessages();
  expect(sentUserMessageFor("a")).toBeUndefined();
  rememberSentUserMessage("b", "x"); invalidatePass("p1");
  expect(sentUserMessageFor("b")).toBeUndefined();
  rememberSentUserMessage("c", "x"); invalidatePassForSetting("household", "access.age");
  expect(sentUserMessageFor("c")).toBeUndefined();
});
