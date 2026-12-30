import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { THREAD_SLOTS } from "./elementBindings";
import { stepCount } from "./chatThreadSlots";
const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");

describe("the chat look's composer and status line", () => {
  test("both composers ask the kit for disc controls", () => {
    expect(THREAD_SLOTS.composerControls).toBe("disc");
    expect(read("../code/CodeThread.tsx")).toContain("composerControls: THREAD_SLOTS.composerControls");
  });

  test("the thought line counts the run of thinking and tool steps once, on its first thought", () => {
    const parts = ["text", "reasoning", "tool-call", "reasoning", "tool-call", "text", "reasoning"].map((type) => ({ type }));
    expect(stepCount(parts, 1)).toBe(4);
    expect(stepCount(parts, 3)).toBeUndefined();
    expect(stepCount(parts, 6)).toBe(1);
  });
});
