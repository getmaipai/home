import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

// PH6: nothing a phone screen pins at the bottom sits under the home indicator, and a populated thread follows the keyboard too.
const read = (path: string) => readFileSync(join(import.meta.dir, path), "utf8");
const SAFE = "env(safe-area-inset-bottom";

describe("phone bottom edge", () => {
  test("the chat page follows the keyboard for a populated thread and a direct load", () => {
    const page = read("pages/ChatPage.tsx");
    expect(page).toContain('import { useKeyboardInset } from "@/shell/composer/useKeyboardInset"');
    expect(page.slice(page.indexOf("export function ChatPage("))).toContain("useKeyboardInset();");
  });
  test("the bottom sheets leave the indicator clear and use dynamic height", () => {
    const page = read("pages/ChatPage.tsx");
    expect(page).not.toContain("max-h-[85vh]");
    expect(page.match(/side="bottom" className="max-h-\[85dvh\][^"]*pb-\[env\(safe-area-inset-bottom\)\]/g)?.length).toBe(2);
  });
  test("the chat list sheet and the workspace tabs drawer clear the indicator", () => {
    expect(read("pages/ChatColumn.tsx")).toContain("pb-[env(safe-area-inset-bottom)]");
    expect(read("../apps/chat/chatHeaderBar.tsx")).toContain("pb-[max(1rem,env(safe-area-inset-bottom))]");
  });
  test("the code thread (composer and workspace footer) clears the indicator when it is the whole screen", () => {
    const view = read("../apps/code/SessionView.tsx");
    expect(view).toContain(SAFE);
    expect(view).toContain("pb-(--phone-nav-offset)");
  });
});
