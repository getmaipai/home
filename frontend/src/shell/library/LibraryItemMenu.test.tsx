import { afterEach, describe, expect, mock, test } from "bun:test";
import { cleanup, fireEvent } from "@testing-library/react";
import { itemMenuModel, LibraryItems } from "@/shell/library/LibraryItems";
import type { ContextMenuItem } from "@maipai/ui/src/elements/context-menu";
import { renderWithQueryClient } from "../../../tests/renderWithQueryClient";
import type { LibraryItem, Roster } from "@/lib/api";

afterEach(cleanup);

const item = (ownerId = "me"): LibraryItem => ({
  id: "image-1", name: "Picture", kind: "image", media_type: "image/png", size_bytes: 12,
  created_at: "2026-12-01T00:00:00Z", owner: { id: ownerId, display_name: ownerId === "me" ? "Jesse" : "Alex" },
  shared_with: { count: 0, household: false }, retention: "normal", origin: "made", audience: "all-ages",
} as unknown as LibraryItem);
const me = { id: "me", display_name: "Jesse", role: "owner", age_band: "adult" } as unknown as Roster;
const actions = { open: mock(() => {}), rename: mock(() => {}), keep: mock(() => {}), share: mock(() => {}), trash: mock(() => {}), recheck: mock(() => {}), adultMark: mock(() => {}), adultUnmark: mock(() => {}) };
const rowsOnly = (rows: ContextMenuItem[]) => rows.filter((row): row is Exclude<ContextMenuItem, { separator: true }> => !("separator" in row));

describe("Library item menu model", () => {
  test("owned image rows have icons and the requested shortcuts", () => {
    const rows = itemMenuModel(item(), me, actions);
    expect(rowsOnly(rows).map((row) => row.label)).toEqual(["Open", "Download", "Share", "Rename", "Keep", "Delete"]);
    const deletion = rowsOnly(rows).find((row) => row.id === "delete");
    expect(deletion).toMatchObject({ shortcut: "Del", danger: true });
    expect(rowsOnly(rows).find((row) => row.id === "open")).toMatchObject({ shortcut: "Space" });
  });

  test("another owner's file keeps change rows disabled with the owner reason", () => {
    const rows = rowsOnly(itemMenuModel(item("alex"), me, actions));
    expect(rows.filter((row) => ["share", "rename", "keep", "delete"].includes(row.id)).map((row) => row.disabledReason)).toEqual(Array(4).fill("Only Alex can change this file."));
  });

  test("right-clicking a tile opens the shared context menu", () => {
    const view = renderWithQueryClient(<LibraryItems items={[item()]} me={me} layout="grid" phone={false} selectedIds={[]} onSelectionChange={() => {}} selectionMode={false} onExitSelectionMode={() => {}} actions={actions} sort="newest" onSort={() => {}} />);
    fireEvent.contextMenu(view.container.querySelector('[data-slot="file-tile-main"]')!, { clientX: 20, clientY: 30 });
    expect(view.getByRole("menuitem", { name: /Delete.*Del/ })).toBeInTheDocument();
    expect(view.getByRole("menuitem", { name: /Open.*Space/ })).toBeInTheDocument();
  });

  test("a selected tile does not offer the item context menu", () => {
    const view = renderWithQueryClient(<LibraryItems items={[item()]} me={me} layout="grid" phone={false} selectedIds={["image-1"]} onSelectionChange={() => {}} selectionMode onExitSelectionMode={() => {}} actions={actions} sort="newest" onSort={() => {}} />);
    fireEvent.contextMenu(view.container.querySelector('[data-slot="file-tile-main"]')!, { clientX: 20, clientY: 30 });
    expect(view.queryByRole("menuitem", { name: /Delete/ })).toBeNull();
  });
});
