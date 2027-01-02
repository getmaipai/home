import { afterEach, beforeEach, expect, test } from "bun:test";
import { __setStackClientForTests } from "@/lib/stackEngine";
import { __resetYouTubeRelayForTests } from "@/routes/youtube";
import { resetDb } from "../../reset-db";
import { CHANNEL_ID, enable, household, rows } from "../browseFixtures";
import { childClient } from "../relaySupport";
import { adultWithSavedVideo, watch } from "./watchSupport";

beforeEach(() => { resetDb(); __resetYouTubeRelayForTests(); });
afterEach(() => { __setStackClientForTests(null); });

const SEARCH_ONLY = "bbbbbbbbbbb";
const found = { items: [{ id: SEARCH_ONLY, type: "video", title: "Bean trellis", author: "Bramble Workshop", channel_id: CHANNEL_ID, views: "1.2M views", published: "3 days ago" }] };

test("a video only search has shown opens on Watch with its title, channel, views and age", async () => {
  const { owner } = await household(); enable();
  __setStackClientForTests({ youtubeSearch: async () => found, youtubeRelated: async () => ({ items: [] }), youtubeChannel: async () => ({ header: { title: "Bramble Workshop", subscribers: "12K subscribers" }, items: [] }) } as never);
  const { __setYouTubeFetchForTests } = await import("@/routes/youtube");
  __setYouTubeFetchForTests((async () => Response.json({ session: "fixture-search", expires_at: new Date(Date.now() + 60_000).toISOString(), duration: 100, tracks: [{ id: "v720", kind: "video", mime: "video/mp4", codecs: "avc1", height: 720, bytes: 100 }] })) as unknown as typeof fetch);
  await rows(owner, { scope: "youtube-search", q: "beans" });
  const item = await (await owner.post("/api/plugins/video/data/channels", { scope: "youtube-watch", id: SEARCH_ONLY })).json() as Record<string, unknown>;
  expect(item).toMatchObject({ title: "Bean trellis", channel: "Bramble Workshop", channel_id: CHANNEL_ID, channel_avatar: `/api/media/channel-art/${CHANNEL_ID}`, facts: "1.2M views · 3 days ago" });
  const header = await (await owner.post("/api/plugins/video/data/channels", { scope: "youtube-channel-header", id: CHANNEL_ID })).json() as { title: string; facts: string };
  expect(header.title).toBe("Bramble Workshop");
  expect(header.facts).toContain("12K subscribers");
});

test("the person's own switch turns autoplay off, and back on", async () => {
  const adult = await adultWithSavedVideo();
  const autoplay = async () => ((await (await watch(adult)).json()) as { autoplay_next: boolean }).autoplay_next;
  expect(await autoplay()).toBe(true);
  expect((await adult.post("/api/plugins/video/watch-flags", { on: false })).status).toBe(200);
  expect(await autoplay()).toBe(false);
  expect((await (await watch(adult)).json() as { up_next: unknown }).up_next ?? null).toBeNull();
  await adult.post("/api/plugins/video/watch-flags", { on: true });
  expect(await autoplay()).toBe(true);
});

test("a child gets no summary and no channel header for a video they may not watch", async () => {
  const child = await childClient();
  for (const scope of ["youtube-summary", "youtube-channel-header"]) {
    const answer = await child.post("/api/plugins/video/data/channels", { scope, id: scope === "youtube-summary" ? "aaaaaaaaaaa" : CHANNEL_ID });
    expect(answer.status === 200 ? (await answer.json()) ?? [] : []).toEqual([]);
  }
});
