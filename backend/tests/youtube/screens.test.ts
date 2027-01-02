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

test("a public playlist lists its videos on the playlist page, and a child gets none", async () => {
  const { owner, child } = await household(); enable(); fakeStack();
  const ask = async (client: typeof owner) => (await (await client.post("/api/plugins/video/data/library", { scope: "youtube-playlist", id: "PLfixture" })).json()) as Node[];
  const found = await ask(owner);
  expect(found.map((row) => row.id)).toContain(VIDEO);
  expect(found[0]).toMatchObject({ channel: "Fixture channel" });
  expect(await ask(child.client)).toEqual([]);
});

test("removing from a playlist is offered only on rows of a saved playlist", () => {
  const remove = nodes(page("youtube-playlist")).find((node) => node.label === "Remove from playlist")!;
  expect(remove.show_when_field).toBe("media_id");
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
