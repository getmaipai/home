import { afterEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { cleanup, render } from "@testing-library/react";
import { THREAD_SLOTS } from "./elementBindings";
import { stepCount } from "./chatThreadSlots";
import { ChatWorkspaceFooterView } from "@/shell/ChatWorkspaceFooter";

afterEach(cleanup);
const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");

describe("the chat look's composer and status line", () => {
  test("both composers ask the kit for disc controls", () => {
    expect(THREAD_SLOTS.composerControls).toBe("disc");
    expect(read("../code/CodeThread.tsx")).toContain("composerControls: THREAD_SLOTS.composerControls");
  });

  test("the status line is the kit's dotted footnote", () => {
    const view = render(<ChatWorkspaceFooterView facts={{ model: "Local coder", contextPercent: 32 }} />);
    expect(view.container.querySelector("[data-slot=status-footer]")?.getAttribute("data-variant")).toBe("line");
  });

  test("the thought line counts the run of thinking and tool steps once, on its first thought", () => {
    const parts = ["text", "reasoning", "tool-call", "reasoning", "tool-call", "text", "reasoning"].map((type) => ({ type }));
    expect(stepCount(parts, 1)).toBe(4);
    expect(stepCount(parts, 3)).toBeUndefined();
    expect(stepCount(parts, 6)).toBe(1);
  });
});
