// I13 (owner, 2026-12-26): at about 700 px the chats button opened the phone's bottom sheet stretched across the whole width. From 600 px
// up it is a left drawer about 320 px wide, the thread beside it behind a dimmed backdrop; the full-width sheet is for phones only.
import { afterEach, expect, test } from "bun:test";
import { cleanup, render } from "@testing-library/react";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@maipai/ui/src/ui/sheet";
import { chatColumnSheetFor } from "@/shell/pages/ChatColumn";

afterEach(cleanup);

function classesAt(width: number) {
  cleanup();
  render(<Sheet open><SheetContent {...chatColumnSheetFor(width)}><SheetHeader><SheetTitle>t</SheetTitle><SheetDescription>d</SheetDescription></SheetHeader></SheetContent></Sheet>);
  return document.querySelector<HTMLElement>('[data-slot="sheet-content"]')!.className.split(/\s+/);
}

test.each([600, 700, 820, 959])("at %ipx the chats list is a left drawer no wider than 360px over a dimmed backdrop", (width) => {
  const cls = classesAt(width);
  expect(chatColumnSheetFor(width).side).toBe("left");
  expect(cls).toContain("left-0");
  expect(cls).toContain("w-[320px]");
  expect(cls).toContain("sm:max-w-[320px]");
  expect(cls).not.toContain("inset-x-0");
  expect(document.querySelector('[data-slot="sheet-overlay"]')).toBeTruthy();
});

test.each([375, 599])("at %ipx it stays the phone's bottom sheet", (width) => {
  expect(chatColumnSheetFor(width).side).toBe("bottom");
  expect(classesAt(width)).toContain("inset-x-0");
});

test("Chat and Code both take the sheet for their width", async () => {
  const chat = await Bun.file(new URL("../shell/pages/ChatPage.tsx", import.meta.url)).text();
  const code = await Bun.file(new URL("../apps/code/CodePage.tsx", import.meta.url)).text();
  expect(chat).toContain("chatColumnSheetFor(chatColumnBreakpoint.width)");
  expect(code).toContain("chatColumnSheetFor(breakpoint.width)");
});
