import { expect, test } from "bun:test";
import { THREAD_SLOTS } from "@/apps/chat/elementBindings";
import { threadComponents } from "@/apps/code/CodeThread";

// I2: one reply action bar for every reply type. The kit draws the read-aloud
// action as an icon with a tooltip unless the host asks for a labeled Listen.
test("chat and coding replies use the same icon-only action bar (no labeled Listen)", () => {
  const chat = (THREAD_SLOTS as Record<string, unknown>).assistantListen;
  expect(chat).toBeUndefined();
  for (const embedded of [false, true]) {
    const code = (threadComponents(embedded) as Record<string, unknown>).assistantListen;
    expect(code).toBe(chat);
  }
});
