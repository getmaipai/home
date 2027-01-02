import { join } from "node:path";
// The YouTube screens as a person sees them: each test is one gap found by looking at the pages.
import { beforeEach, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { resetDb } from "../reset-db";
import { __setStackClientForTests } from "@/lib/stackEngine";
import { CHANNEL_ID, VIDEO, enable, fakeStack, household, rows } from "./browseFixtures";

beforeEach(() => { resetDb(); __setStackClientForTests(null); });

type Node = Record<string, any>;
const page = (name: string): Node => JSON.parse(readFileSync(resolve(import.meta.dir, `../../packages/video/pages/${name}.json`), "utf8"));
const nodes = (value: unknown): Node[] => Array.isArray(value) ? value.flatMap(nodes)
  : value && typeof value === "object" ? [value as Node, ...Object.values(value).flatMap(nodes)] : [];

test("a public playlist from a search opens its own page, which lists its videos", async () => {
  const { owner, child } = await household(); enable(); fakeStack();
  __setStackClientForTests({
    youtubeSearch: async () => ({ items: [{ id: "PLfixture", type: "playlist", title: "Weekend projects" }] }),
    youtubePlaylist: async () => ({ items: [{ id: VIDEO, type: "video", title: "Garden", author: "Maker" }] }),
  } as never);
  const [found] = await rows(owner, { scope: "youtube-search", q: "gardens" });
  expect(found!.page).toBe("youtube-public-playlist");
  const shelf = nodes(page("youtube-public-playlist")).find((node) => node.type === "media_shelf")!;
  expect(shelf.bind).toMatchObject({ path: "channels", params: { scope: "youtube-playlist" } });
  expect(shelf.reorder).toBeUndefined();
  expect((await rows(owner, { scope: "youtube-playlist", id: "PLfixture" })).map((row) => row.id)).toEqual([VIDEO]);
  expect(await rows(child.client, { scope: "youtube-playlist", id: "PLfixture" })).toEqual([]);
});

test("a video card opens the watch page", async () => {
  const { owner } = await household(); enable(); fakeStack();
  const found = await rows(owner, { scope: "youtube-search", q: "gardens" });
  expect(found.find((row) => row.id === VIDEO)!.page).toBe("youtube-watch");
});

test("the offline page says so when nothing is saved", () => {
  for (const node of nodes(page("youtube-offline")).filter((n) => n.type === "media_shelf" && String(n.bind?.params?.scope).startsWith("youtube-offline"))) {
    expect(node.hide_when_empty).not.toBe(true);
    expect(node.empty_state?.text).toBeTruthy();
  }
});

test("a followed channel reads Subscribed on its button, not beside a Subscribe button", async () => {
  const { owner } = await household(); enable(); fakeStack();
  const header = async () => (await (await owner.post("/api/plugins/video/data/channels", { scope: "youtube-channel-header", id: CHANNEL_ID })).json()) as Node;
  __setStackClientForTests({ youtubeChannel: async () => ({ header: { title: "Fixture channel" }, items: [] }) } as never);
  expect((await header()).subscribed).toBe(false);
  expect((await owner.post("/api/plugins/video/follows", { url: `https://www.youtube.com/channel/${CHANNEL_ID}`, kind: "channel" })).status).toBeLessThan(300);
  const after = await header();
  expect(after.subscribed).toBe(true);
  expect(String(after.facts ?? "")).not.toContain("Subscribed");
  const head = nodes(page("youtube-channel")).find((node) => node.type === "channel_header")!;
  expect(head.action).toMatchObject({ label: "Subscribe", on_label: "Subscribed", field: "subscribed" });

  const follows = await rows(owner, { scope: "youtube-follows" });
  expect(follows[0]).toMatchObject({ thumbnail: `/api/media/channel-art/${CHANNEL_ID}` });
});

test("a comment line carries only its own counts", async () => {
  const { owner } = await household(); enable();
  __setStackClientForTests({
    youtubeSearch: async () => ({ items: [{ id: VIDEO, type: "video", title: "Garden", author: "Maker" }] }),
    youtubeComments: async () => ({ items: [{ id: "c1", type: "comment", text: "Nice", author: "Nova", like_count: 1 }, { id: "c2", type: "comment", text: "Same", author: "Willow" }] }),
  } as never);
  await rows(owner, { scope: "youtube-search", q: "garden" });
  const found = await rows(owner, { scope: "youtube-comments", id: VIDEO });
  expect(found.map((row) => row.meta)).toEqual([" · 1 like", ""]);
});

test("a comment never sends the browser to an outside picture", async () => {
  const { owner } = await household(); enable();
  __setStackClientForTests({
    youtubeSearch: async () => ({ items: [{ id: VIDEO, type: "video", title: "Garden", author: "Maker" }] }),
    youtubeComments: async () => ({ items: [{ id: "c1", type: "comment", text: "Nice", author: "Nova", author_thumbnail: "https://yt3.example.com/a.jpg" }] }),
  } as never);
  await rows(owner, { scope: "youtube-search", q: "garden" });
  expect((await rows(owner, { scope: "youtube-comments", id: VIDEO }))[0]!.avatar).toBe("");
});

test("the Videos sidebar lists Home, Shorts, the You links and the followed creators; downloads live in Library", () => {
  const manifest = JSON.parse(readFileSync(join(import.meta.dir, "../../packages/video/manifest.json"), "utf8"));
  const groups = manifest.contributes.sidebar.groups.filter((g: any) => g.mode === "play");
  expect(groups.flatMap((g: any) => g.pages ?? [])).toEqual(["index", "youtube-shorts", "history", "playlists", "watch-later", "library", "family-picks", "sources"]);
  expect(JSON.stringify(page("library"))).toContain('"scope":"youtube-offline"');
  expect(JSON.stringify(page("library"))).toContain('"scope":"youtube-downloads"');
});
