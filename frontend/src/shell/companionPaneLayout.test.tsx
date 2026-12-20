import { describe, expect, test } from "bun:test";
import { afterEach, beforeEach } from "bun:test";
import { cleanup, render, within } from "@testing-library/react";
import { RightPane } from "@maipai/ui/src/elements/right-pane";
import { companionPaneLayout, companionActivityItems } from "@/shell/AmbientCompanionPane";

const originalMatchMedia = window.matchMedia;
const originalWidth = window.innerWidth;
beforeEach(() => {
  Object.defineProperty(window, "innerWidth", { configurable: true, value: 375 });
  window.matchMedia = ((query: string) => ({ matches: query.includes("639.98") || query.includes("max-width"), media: query, onchange: null, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {}, dispatchEvent: () => false })) as typeof window.matchMedia;
});
afterEach(() => {
  cleanup();
  window.matchMedia = originalMatchMedia;
  Object.defineProperty(window, "innerWidth", { configurable: true, value: originalWidth });
});

test("375px companion opens in the kit bottom sheet rather than a side column", () => {
  expect(companionPaneLayout(375).companion).toBe("sheet");
  render(<RightPane open pinned={false} onOpenChange={() => {}} onPinnedChange={() => {}} companionTab={{ id: "talk", label: "Talk", content: <p>Conversation</p> }} tabs={[{ id: "activity", label: "Activity", content: <p>Recent activity</p> }]} activeTab="activity" onActiveTabChange={() => {}} avatar={null} pinLabel="Pin pane" closeLabel="Close pane" label="Companion pane" />);
  const portal = document.body.querySelector('[data-slot="sheet-content"]');
  expect(portal).not.toBeNull();
  expect(within(portal as HTMLElement).getByRole("heading", { name: "Companion pane" })).toBeTruthy();
  expect(within(portal as HTMLElement).getByRole("tab", { name: "Activity" })).toBeTruthy();
});

describe("companionPaneLayout", () => {
  test.each([
    [375, "sheet", "sheet"], [768, "column", "sheet"], [1024, "column", "sheet"], [1280, "column", "column"], [1600, "column", "column"],
  ] as const)("assigns artifact and companion surfaces at %i px", (width, artifacts, companion) => {
    const result = companionPaneLayout(width);
    expect(result.artifacts).toBe(artifacts);
    expect(result.companion).toBe(companion);
  });
});

describe("companionActivityItems", () => {
  test("keeps only this companion and sorts newest first", () => {
    const rows = [
      { id: "old", at: "2026-12-01", companion: { companion_id: "one", name: "One" } },
      { id: "other", at: "2026-12-20", companion: { companion_id: "two", name: "Two" } },
      { id: "new", at: "2026-12-10", companion: { companion_id: "one", name: "One" } },
    ] as never[];
    expect(companionActivityItems(rows, "one").map((row) => row.id)).toEqual(["new", "old"]);
  });
});
