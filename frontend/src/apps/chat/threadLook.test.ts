// The conversation look: one icon-only action row (read aloud with a tooltip, no label) under every answer in chat and code threads; the person's bubble stays the kit's neutral default (accent colour is for send and "needs you" only).
import { expect, test } from "bun:test";
import { THREAD_SLOTS } from "./elementBindings";
import { threadComponents } from "../code/CodeThread";

test("the chat thread uses the one icon action row and never an accent bubble", () => {
  expect((THREAD_SLOTS as Record<string, unknown>).assistantListen).toBeUndefined();
  expect((THREAD_SLOTS as Record<string, unknown>).userBubble).toBeUndefined();
});

test("the code thread (embedded or not) uses the one icon action row and never an accent bubble", () => {
  for (const embedded of [false, true]) {
    const c = threadComponents(embedded) as Record<string, unknown>;
    expect(c.assistantListen).toBeUndefined();
    expect(c.userBubble).toBeUndefined();
  }
});
