import { beforeEach, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { resetDb } from "../../reset-db";
import { __setStackClientForTests } from "@/lib/stackEngine";
import { enable, fakeStack, household, rows } from "../browseFixtures";
import { __setYouTubeFetchForTests } from "@/routes/youtube";

beforeEach(() => { resetDb(); __setStackClientForTests(null); });

const ids = ["aaaaaaaaaaa", "bbbbbbbbbbb", "ccccccccccc"];
const stack = () => __setStackClientForTests({
  youtubePlaylist: async (ask: { continuation?: string }) => ask.continuation
    ? { items: [{ id: ids[2]!, type: "video", title: "Third", author: "Maker" }] }
    : { items: [{ id: ids[0]!, type: "video", title: "First", author: "Maker" }, { id: ids[1]!, type: "video", title: "Second", author: "Maker" }], continuation: "more" },
} as never);

test("a public playlist row carries its list to the watch page", async () => {
  const { owner } = await household(); enable(); fakeStack(); stack();
  const found = await rows(owner, { scope: "youtube-playlist", id: "PLfixture" });
  expect(found[0]).toMatchObject({ id: ids[0], list: "PLfixture" });
  const page = readFileSync(resolve(import.meta.dir, "../../../packages/video/pages/youtube-public-playlist.json"), "utf8");
  expect(JSON.parse(page).body[0].on_select.navigate.state).toEqual({ id: "{id}", list: "{list}" });
});

test("the queue says where this video is, across pages, and who may see it", async () => {
  const { owner, child } = await household(); enable(); fakeStack(); stack();
  const queue = await rows(owner, { scope: "youtube-queue", id: ids[1], list: "PLfixture" });
  expect(queue.map((row: any) => [row.id, row.meta, row.list])).toEqual([
    [ids[0], "1 of 3", "PLfixture"], [ids[1], "Playing now, 2 of 3", "PLfixture"], [ids[2], "3 of 3", "PLfixture"],
  ]);
  expect(await rows(child.client, { scope: "youtube-queue", id: ids[1], list: "PLfixture" })).toEqual([]);
  expect(await rows(owner, { scope: "youtube-queue", id: ids[1], list: "{list}" })).toEqual([]);
});

test("Next on the watch page is the next video in the list, and keeps the list", async () => {
  const { owner } = await household(); enable(); fakeStack(); stack();
  __setYouTubeFetchForTests((async () => Response.json({ session: "fixture-queue", expires_at: new Date(Date.now() + 600_000).toISOString(), duration: 60, tracks: [{ id: "v720", kind: "video", height: 720, mime: "video/mp4" }] })) as unknown as typeof fetch);
  await rows(owner, { scope: "youtube-playlist", id: "PLfixture" });
  const response = await owner.post("/api/plugins/video/data/channels", { scope: "youtube-watch", id: ids[0], list: "PLfixture" });
  expect((await response.json() as { up_next: unknown }).up_next).toMatchObject({ id: ids[1], list: "PLfixture" });
});
