import { expect, test } from "bun:test";
import { readFileSync, readdirSync } from "node:fs";
import { resolve } from "node:path";
import { PageNodeSchema } from "@maipai/ui/src/schema/types";
import { playRoute } from "./mediaApps";
const pages = resolve(import.meta.dir, "../../../backend/packages/audio/pages");
test("every Music page uses the shipped page schema", () => {
  for (const file of readdirSync(pages)) {
    const parsed = PageNodeSchema.safeParse(JSON.parse(readFileSync(resolve(pages,file),"utf8")));
    expect({file, errors: parsed.success ? [] : parsed.error.issues}).toEqual({file,errors:[]});
  }
});
test("Music uses the audio player and routes tracks to Now playing", () => {
  const doc=JSON.parse(readFileSync(resolve(pages,"play.json"),"utf8"));
  expect(doc.body[0].main[0]).toMatchObject({type:"player",kind:"audio",layout:"audio",autoplay_next:true});
  expect(playRoute("track","media-song000001")).toBe("/apps/audio/play?id=media-song000001");
});

test("Now playing has a Did you know shelf after the player that hides when empty", () => {
  const doc=JSON.parse(readFileSync(resolve(pages,"play.json"),"utf8"));
  const main=doc.body[0].main;
  expect(main[1]).toMatchObject({type:"media_shelf",hide_when_empty:true,orientation:"vertical",variant:"plain",bind:{source:"package",path:"up-next",params:{id:"$state.id",scope:"fact"}}});
});

test("a music element requests autoplay for queue transitions", async () => {
  const { createMediaStore } = await import("./mediaHost");
  const store = createMediaStore();
  const element = store.elementFor({id:"media-song000001",src:"/api/media/items/media-song000001/content",kind:"audio",title:"Garden"},"audio");
  expect(element.autoplay).toBe(true);
  store.clear();
});

type Node = Record<string, unknown> & { type?: string; body?: Node[]; main?: Node[]; aside?: Node[] };
const nodesOf = (file: string): Node[] => {
  const out: Node[] = [];
  const walk = (list: Node[] | undefined) => { for (const node of list ?? []) { out.push(node); walk(node.main); walk(node.aside); walk((node as Node & { children?: Node[] }).children); } };
  walk((JSON.parse(readFileSync(resolve(pages, file), "utf8")) as Node).body);
  return out;
};

test("Listen shelves ask for the generated placeholder cover seeded by id, so the option cannot be dropped silently", () => {
  for (const file of ["index.json", "albums.json", "artists.json", "radio.json"]) {
    const shelves = nodesOf(file).filter((node) => node.type === "media_shelf");
    expect(shelves.length).toBeGreaterThan(0);
    for (const shelf of shelves) {
      expect({ file, heading: shelf.heading, fallback_art: shelf.fallback_art, art_seed_field: shelf.art_seed_field, media: shelf.item_media_field })
        .toEqual({ file, heading: shelf.heading, fallback_art: "generated", art_seed_field: "id", media: "thumbnail" });
    }
  }
});

test("Audio pages use the shipped media variants: grids, round artist art, compact rows with index, running time and the playing ring", () => {
  const shelf = (file: string, heading: string) => nodesOf(file).find((node) => node.type === "media_shelf" && node.heading === heading)!;
  expect(shelf("albums.json", "Albums")).toMatchObject({ layout: "grid", aspect: "square", variant: "plain" });
  expect(shelf("artists.json", "Artists")).toMatchObject({ layout: "grid", art_shape: "circle" });
  expect(shelf("index.json", "Radio from your music")).toMatchObject({ art_shape: "circle" });
  const tracks = nodesOf("album.json").find((node) => node.type === "track_rows")!;
  expect(tracks).toMatchObject({ item_number_field: "track_number", item_meta_field: "duration_s", item_highlight_field: "playing", item_group_field: "disc_label" });
  expect(shelf("songs.json", "Songs")).toMatchObject({ orientation: "vertical", density: "compact", item_highlight_field: "playing" });
  expect(shelf("play.json", "Up next")).toMatchObject({ orientation: "vertical", density: "compact" });
  // MUSIC-POLISH-01: a playlist's songs are track rows (number, running time, playing ring) with a quiet Remove after Play next and Add to queue (PARITY-01).
  const playlistTracks = nodesOf("playlist.json").find((node) => node.type === "track_rows" && node.label === "Songs")!;
  expect(playlistTracks).toMatchObject({ item_number_field: "track_number", item_meta_field: "duration_s", item_highlight_field: "playing" });
  const remove = (playlistTracks.row_actions as Array<{ label: string }>) ?? [];
  expect(remove.map((action) => action.label)).toEqual(["Play next", "Add to queue", "Remove"]);
});

test("every data id a Music page binds is declared by the manifest, and the manifest stays inside the 16-id cap", () => {
  const manifest = JSON.parse(readFileSync(resolve(pages, "../manifest.json"), "utf8")) as { contributes: { data: Array<{ id: string }> } };
  const declared = manifest.contributes.data.map((entry) => entry.id);
  expect(declared.length).toBeLessThanOrEqual(16);
  for (const file of readdirSync(pages)) {
    for (const node of nodesOf(file)) {
      const path = (node.bind as { path?: string } | undefined)?.path;
      if (path) expect({ file, path, ok: declared.includes(path) }).toEqual({ file, path, ok: true });
    }
  }
});

test("the shipped page schema accepts the music block nodes and shelf props", () => {
  const fixture = resolve(import.meta.dir, "../../node_modules/@maipai/spec/ui/pages/music-listen.json");
  const doc = JSON.parse(readFileSync(fixture, "utf8"));
  const parsed = PageNodeSchema.safeParse(doc);
  expect({ errors: parsed.success ? [] : parsed.error.issues }).toEqual({ errors: [] });
  const types = new Set<string>();
  const walk = (value: unknown): void => {
    if (Array.isArray(value)) value.forEach(walk);
    else if (value && typeof value === "object") {
      const node = value as Record<string, unknown>;
      if (typeof node.type === "string") types.add(node.type);
      Object.values(node).forEach(walk);
    }
  };
  walk(doc);
  for (const type of ["quick_tiles", "top_result", "category_tiles", "track_rows"]) expect(types.has(type)).toBe(true);
});

test("Listen now, Artist and Search pages carry the new blocks and bind only to existing data ids", () => {
  const manifest = JSON.parse(readFileSync(resolve(pages, "../manifest.json"), "utf8")) as { contributes: { data: Array<{ id: string }> } };
  const ids = new Set(manifest.contributes.data.map((entry) => entry.id));
  const kinds = (file: string) => nodesOf(file).map((node) => node.type);
  expect(kinds("index.json")).toContain("quick_tiles");
  expect(kinds("search.json")).toEqual(expect.arrayContaining(["search", "top_result", "category_tiles", "media_shelf"]));
  expect(kinds("artist.json")).toEqual(expect.arrayContaining(["creation_header", "tabs", "track_rows"]));
  for (const file of ["index.json", "artist.json", "album.json", "playlist.json", "search.json"]) {
    for (const node of nodesOf(file)) {
      const path = (node.bind as { path?: string } | undefined)?.path;
      if (path) expect({ file, path, known: ids.has(path) }).toEqual({ file, path, known: true });
    }
  }
});

// U1: the Audio sidebar and the phone chip row.
type ManifestPage = { id: string; nav?: boolean; module: string };
type ManifestGroup = { id: string; mode?: string; title?: string; pages?: string[] };
const manifest = JSON.parse(readFileSync(resolve(pages, "../manifest.json"), "utf8")) as { contributes: { pages: ManifestPage[]; sidebar: { groups: ManifestGroup[] } } };
const sidebarPageIds = manifest.contributes.sidebar.groups.flatMap((group) => group.pages ?? []);

test("no sidebar entry points at a coming-soon page", async () => {
  // A native studio page draws itself; its JSON stub is only a fallback, so its wording does not count.
  const { STUDIO_PAGE_IDS } = await import("./pages/MusicStudioPages");
  const soon = sidebarPageIds.filter((id) => !(STUDIO_PAGE_IDS as readonly string[]).includes(id)).filter((id) => {
    const entry = manifest.contributes.pages.find((page) => page.id === id);
    return !entry || /coming soon/i.test(readFileSync(resolve(pages, `${entry.module}.json`), "utf8"));
  });
  expect(soon).toEqual([]);
});

test("every nav page and every sidebar page exists as a file", () => {
  const files = new Set(readdirSync(pages));
  const wanted = [...manifest.contributes.pages.filter((page) => page.nav), ...sidebarPageIds.map((id) => manifest.contributes.pages.find((page) => page.id === id) ?? { id, module: `missing-${id}` })];
  expect(wanted.filter((page) => !files.has(`${page.module}.json`)).map((page) => page.id)).toEqual([]);
});

test("library is reachable from a sidebar group", () => {
  expect(sidebarPageIds).toContain("library");
});

test("a coming-soon page is not a nav page", async () => {
  const { STUDIO_PAGE_IDS } = await import("./pages/MusicStudioPages");
  const soon = manifest.contributes.pages.filter((page) => !(STUDIO_PAGE_IDS as readonly string[]).includes(page.id)).filter((page) => /coming soon/i.test(readFileSync(resolve(pages, `${page.module}.json`), "utf8")) && page.nav).map((page) => page.id);
  expect(soon).toEqual([]);
});

test("chipSections returns the sidebar pages of the current mode without index or search, and Create mode has no Home chip", async () => {
  const { chipSections } = await import("./mediaApps");
  const { sidebarInMode } = await import("./appHeaderModes");
  const entry = (page: string, label: string) => ({ page, label, icon: null });
  const sidebar = { groups: [
    { id: "play", mode: "play", pages: [entry("index", "Home"), entry("radio", "Radio"), entry("search", "Search")] },
    { id: "shared", pages: [entry("library", "Library")] },
    { id: "make", mode: "create", pages: [entry("create", "Song"), entry("voices", "Voices")] },
  ] } as unknown as Parameters<typeof sidebarInMode>[0];
  const sections = [{ page: "stems", label: "Stems", icon: null }];
  expect(chipSections(sections, sidebarInMode(sidebar, "play")?.groups, true)).toEqual([{ page: "radio", label: "Radio" }, { page: "library", label: "Library" }]);
  expect(chipSections(sections, sidebarInMode(sidebar, "create")?.groups, true)).toEqual([{ page: "library", label: "Library" }, { page: "create", label: "Song" }, { page: "voices", label: "Voices" }]);
  expect(chipSections(sections, sidebarInMode(sidebar, "play")?.groups, false)).toBe(sections);
  expect(chipSections(sections, undefined, true)).toBe(sections);
});
