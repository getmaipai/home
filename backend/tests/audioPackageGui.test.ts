import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";

const read = (name: string) => JSON.parse(readFileSync(new URL(`../packages/audio/${name}`, import.meta.url), "utf8"));

test("PAR1: Browse chips reach Downloads as well as the other music pages (Genres stays out until its page is more than a coming-soon stub)", () => {
  const groups = read("manifest.json").contributes.sidebar.groups as Array<{ mode: string; pages: string[] }>;
  const pages = groups.filter((group) => group.mode === "play").flatMap((group) => group.pages);
  for (const page of ["songs", "albums", "artists", "playlists", "liked", "history", "downloads"]) expect(pages).toContain(page);
  expect(pages).not.toContain("genres");
});

test("POL16: Library rows keep Pin, Save for offline and Open in the row's More menu, not as three buttons on every row", () => {
  const rowActions: Array<{ label: string; group?: string }> = [];
  const walk = (node: unknown): void => {
    if (Array.isArray(node)) { node.forEach(walk); return; }
    if (node && typeof node === "object") {
      const record = node as Record<string, unknown>;
      if (Array.isArray(record.row_actions)) rowActions.push(...(record.row_actions as typeof rowActions));
      Object.values(record).forEach(walk);
    }
  };
  walk(read("pages/library.json"));
  expect(rowActions.map((action) => action.label)).toEqual(["Pin", "Save for offline", "Open"]);
  for (const action of rowActions) expect(action.group).toBe("More");
});

test("POL16: the Bands page is not offered in the sidebar or the nav until it works", () => {
  const manifest = read("manifest.json");
  const sidebarPages = (manifest.contributes.sidebar.groups as Array<{ pages: string[] }>).flatMap((group) => group.pages);
  expect(sidebarPages).not.toContain("bands");
  const bands = (manifest.contributes.pages as Array<{ id: string; nav: boolean }>).find((page) => page.id === "bands");
  expect(bands?.nav).toBe(false);
});
