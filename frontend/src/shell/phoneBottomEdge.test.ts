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
  test("the chat list sheet keeps its own bottom room and the workspace tabs drawer clears the indicator", () => {
    expect(read("../apps/chat/chatHeaderBar.tsx")).toContain("pb-[max(1rem,env(safe-area-inset-bottom))]");
  });
  test("the code thread (composer and workspace footer) clears the indicator when it is the whole screen", () => {
    const view = read("../apps/code/SessionView.tsx");
    expect(view).toContain(SAFE);
    expect(view).toContain("pb-(--phone-nav-offset)");
  });
});
