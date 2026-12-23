import { afterEach, expect, test } from "bun:test";
import { cleanup, render, waitFor } from "@testing-library/react";
import { RightPane } from "@maipai/ui/src/elements/right-pane";

afterEach(cleanup);

test("companion tabs remain reachable at large text and keep the active tab in view", async () => {
  const scrolled: string[] = [];
  // Both prototypes: another suite can leave an own copy on HTMLElement.prototype that would hide a patch on Element.prototype.
  const original = Element.prototype.scrollIntoView;
  const originalHtml = HTMLElement.prototype.scrollIntoView;
  const spy = function scroll(this: Element) { scrolled.push(this.textContent ?? ""); };
  Element.prototype.scrollIntoView = spy;
  HTMLElement.prototype.scrollIntoView = spy;
  try {
  const view = render(<RightPane
    open
    onOpenChange={() => {}}
    pinned={false}
    onPinnedChange={() => {}}
    companionTab={{ id: "talk", label: "Talk", content: <p>Conversation</p> }}
    tabs={[
      { id: "activity", label: "Activity", content: <p>Recent activity</p> },
      { id: "files", label: "Files", content: <p>Files</p> },
      { id: "settings", label: "Customize", content: <p>Settings</p> },
    ]}
    activeTab="settings"
    onActiveTabChange={() => {}}
    avatar={null}
    pinLabel="Pin pane"
    closeLabel="Close pane"
    label="Companion pane"
  />);

  const tabs = view.getByRole("tablist");
  expect(tabs.className).toMatch(/overflow-x-auto|flex-wrap/);
  expect(tabs.className).not.toMatch(/overflow-hidden/);
  expect(view.getByRole("tab", { name: "Customize" })).toBeTruthy();
  await waitFor(() => expect(view.getByRole("tab", { name: "Customize" }).getAttribute("data-state")).toBe("active"));
  const activeTab = view.getByRole("tab", { name: "Customize" });
  expect(activeTab.getAttribute("data-state")).toBe("active");
  expect(tabs.contains(activeTab)).toBe(true);
  expect(tabs.scrollLeft).toBeGreaterThanOrEqual(0);
  expect(tabs.scrollWidth).toBeGreaterThanOrEqual(tabs.clientWidth);
  expect(scrolled).toContain("Customize");
  } finally { Element.prototype.scrollIntoView = original; HTMLElement.prototype.scrollIntoView = originalHtml; }
});
