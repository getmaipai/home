import { afterEach, expect, test } from "bun:test";
import { cleanup, render } from "@testing-library/react";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@maipai/ui/src/ui/sheet";
import { chatColumnSheetContent } from "@/shell/pages/ChatColumn";

afterEach(cleanup);

function draw() {
  render(<Sheet open><SheetContent {...chatColumnSheetContent}><SheetHeader><SheetTitle>t</SheetTitle><SheetDescription>d</SheetDescription></SheetHeader></SheetContent></Sheet>);
  return document.querySelector<HTMLElement>('[data-slot="sheet-content"]')!;
}

test("the phone chats sheet is bottom-anchored and full width, not a left drawer", () => {
  expect(chatColumnSheetContent.side).toBe("bottom");
  const cls = draw().className;
  expect(cls).toContain("inset-x-0");
  expect(cls).toContain("bottom-0");
  expect(cls).not.toMatch(/\bw-80\b|\bw-3\/4\b|max-w-/);
});

test("the sheet keeps the kit's safe-area bottom padding (no blanket p-0)", () => {
  const cls = draw().className;
  expect(cls).toContain("pb-[env(safe-area-inset-bottom)]");
  expect(chatColumnSheetContent.className).not.toMatch(/(^|\s)p-0(\s|$)/);
});

test("it still hides at lg, where the column sits beside the chat", () => {
  expect(chatColumnSheetContent.className).toContain("lg:hidden");
});
