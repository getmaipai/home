// F60: the video Studio is a UI-schema `studio` node. The kit's StudioNodeView hands TrackStudio an `onShortcuts` that fires the window
// event below, and the shell's shortcut sheet opens on that same event. This test pins both ends of that contract: the kit pinned by
// Home still wires onShortcuts to the event, and the shell sheet listens for the same name and opens on it.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { render, act } from "@testing-library/react";
import { OPEN_SHORTCUTS_EVENT, ChatShortcutReference } from "@/shell/pages/ChatShortcutReference";

describe("Studio Shortcuts button reaches the shell sheet", () => {
  test("the kit's StudioNodeView passes onShortcuts that fires the shell's event name", () => {
    const view = readFileSync(join(import.meta.dir, "..", "..", "..", "node_modules", "@maipai", "ui", "src", "schema", "StudioNodeView.tsx"), "utf8");
    expect(view).toContain("onShortcuts");
    expect(view).toContain(OPEN_SHORTCUTS_EVENT);
  });

  test("the shell sheet opens when that event fires", async () => {
    render(<ChatShortcutReference />);
    await act(async () => { window.dispatchEvent(new Event(OPEN_SHORTCUTS_EVENT)); });
    expect(document.body.textContent ?? "").toContain("Keyboard shortcuts");
  });

  test("a ? key press whose target is not an element (the window or document) opens the sheet and throws nothing", async () => {
    render(<ChatShortcutReference />);
    await act(async () => { window.dispatchEvent(new KeyboardEvent("keydown", { key: "?" })); });
    expect(document.body.textContent ?? "").toContain("Keyboard shortcuts");
  });
});
