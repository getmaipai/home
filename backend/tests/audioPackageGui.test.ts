import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";

const read = (name: string) => JSON.parse(readFileSync(new URL(`../packages/audio/${name}`, import.meta.url), "utf8"));

test("PAR1: Browse chips reach Downloads as well as the other music pages (Genres joined them once its page became the real Explore page)", () => {
  const groups = read("manifest.json").contributes.sidebar.groups as Array<{ mode: string; pages: string[] }>;
  const pages = groups.filter((group) => group.mode === "play").flatMap((group) => group.pages);
  for (const page of ["songs", "albums", "artists", "playlists", "liked", "history", "downloads", "genres"]) expect(pages).toContain(page);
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

test("U8-7/PAR9: every Audio shelf that shows art draws an id-seeded generated cover when a tile has none, never blank", () => {
  const { readdirSync } = require("node:fs") as typeof import("node:fs");
  const missing: string[] = [];
  const walk = (file: string, node: unknown): void => {
    if (Array.isArray(node)) { node.forEach((one) => walk(file, one)); return; }
    if (node && typeof node === "object") {
      const record = node as Record<string, unknown>;
      if (record.type === "media_shelf" && record.item_media_field && record.fallback_art !== "generated") missing.push(`${file}: ${String(record.heading ?? "shelf")}`);
      Object.values(record).forEach((one) => walk(file, one));
    }
  };
  for (const name of readdirSync(new URL("../packages/audio/pages/", import.meta.url))) if (name.endsWith(".json")) walk(name, read(`pages/${name}`));
  expect(missing).toEqual([]);
});

test("MUSIC-LOOK-01: song lists are dense rows that show a duration and a Play button", () => {
  const short: string[] = [];
  for (const [file, heading] of [["youtube-station", "Station songs"], ["youtube-genre", "Songs in this genre"], ["liked", "Liked songs"], ["history", "Recently played"], ["songs", "Songs"]] as const) {
    const shelf = (read(`pages/${file}.json`) as { body: Array<Record<string, any>> }).body.find((node) => node.heading === heading)!;
    const play = (shelf.row_actions as Array<{ icon: string }> | undefined)?.some((action) => action.icon === "play");
    if (shelf.density !== "compact" || !shelf.item_meta_field || !play) short.push(file);
  }
  expect(short).toEqual([]);
});

test("MUSIC-LOOK-02: the Albums and Artists grids play from the art", () => {
  for (const [file, heading] of [["albums", "Albums"], ["artists", "Artists"]] as const) {
    const shelf = (read(`pages/${file}.json`) as { body: Array<Record<string, any>> }).body.find((node) => node.heading === heading)!;
    expect(shelf.on_play).toEqual({ play: { media_id: "{id}" } });
  }
});
