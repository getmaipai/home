import { beforeEach, expect, test } from "bun:test";
import { resetDb } from "../../reset-db";
import { __setStackClientForTests } from "@/lib/stackEngine";
import { CHANNEL_ID, VIDEO, SHORT, enable, household, rows } from "../browseFixtures";

beforeEach(() => { resetDb(); __setStackClientForTests(null); });

test("search groups share one Stack search and return only their own kind", async () => {
  const { owner } = await household(); enable();
  const calls: unknown[] = [];
  __setStackClientForTests({ youtubeSearch: async (body: unknown) => { calls.push(body); return { items: [
    { id: VIDEO, type: "video", title: "Long garden", channel_id: CHANNEL_ID },
    { id: SHORT, type: "video", title: "Quick garden", channel_id: CHANNEL_ID, short: true },
    { id: CHANNEL_ID, type: "channel", title: "Garden channel" },
    { id: "PLfixture", type: "playlist", title: "Garden list" },
  ] }; } } as never);
  const [videos, channels, playlists] = await Promise.all(["video", "channel", "playlist"].map((group) => rows(owner, { scope: "youtube-search", q: "garden", group })));
  expect(calls).toHaveLength(1);
  expect(videos!.map((row) => row.type)).toEqual(["video", "video"]);
  expect(channels!.map((row) => row.type)).toEqual(["channel"]);
  expect(playlists!.map((row) => row.type)).toEqual(["playlist"]);
});

test("search title works with YouTube off and a child still gets no results", async () => {
  const { owner, child } = await household();
  expect(await (await owner.post("/api/plugins/video/data/channels", { scope: "youtube-search-title", q: "garden" })).json()).toEqual({ title: "Results for “garden”" });
  enable();
  expect(await rows(child.client, { scope: "youtube-search", q: "garden", group: "video" })).toEqual([]);
});
