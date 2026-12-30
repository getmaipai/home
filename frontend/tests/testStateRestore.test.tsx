// Two states that leaked between test files and failed later files that pass alone (2026-12-30): a method put on a DOM prototype, and the
// shell's folder-pane flag. The preload puts both back after every test; the first test leaks them on purpose, the second looks.
import { expect, test } from "bun:test";
import { isWorkspacePaneOpen, setWorkspacePaneOpen } from "@/shell/workspacePaneSignal";

const rect = Element.prototype.getBoundingClientRect;

test("a test that leaks", () => {
  HTMLElement.prototype.scrollIntoView = () => {};
  HTMLElement.prototype.getBoundingClientRect = rect;
  setWorkspacePaneOpen(true);
});

test("leaves nothing for the next one", () => {
  expect(Object.hasOwn(HTMLElement.prototype, "scrollIntoView")).toBe(false);
  expect(Object.hasOwn(HTMLElement.prototype, "getBoundingClientRect")).toBe(false);
  expect(isWorkspacePaneOpen()).toBe(false);
});
