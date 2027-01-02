import { afterEach, beforeEach, expect, test } from "bun:test";
import { resetDb } from "../../reset-db";
import { __resetYouTubeRelayForTests } from "@/routes/youtube";
import { __setStackClientForTests } from "@/lib/stackEngine";
import { CHANNEL_ID, enable, fakeStack, household, rows } from "../browseFixtures";
import { adultWithSavedVideo } from "./watchSupport";

beforeEach(() => { resetDb(); __resetYouTubeRelayForTests(); });
afterEach(() => { __setStackClientForTests(null); });

test("search, topic and Shorts cards carry the channel picture from this hub, and it is served", async () => {
  const { owner, child } = await household(); enable(); fakeStack();
  for (const body of [{ scope: "youtube-search", q: "gardens" }, { scope: "youtube-topics", q: "science" }, { scope: "youtube-shorts", q: "gardens" }]) {
    const videos = (await rows(owner, body)).filter((row) => row.type === "video" && row.channel_avatar);
    expect(videos.length).toBeGreaterThan(0);
    for (const video of videos) expect(String(video.channel_avatar)).toStartWith("/api/media/channel-art/UC");
  }
  expect((await owner.get(`/api/media/channel-art/${CHANNEL_ID}`)).status).toBe(200);
  expect((await child.client.get(`/api/media/channel-art/${CHANNEL_ID}`)).status).not.toBe(200);
});

test("an up next row names its pictures as this hub's own routes, never a YouTube address", async () => {
  const adult = await adultWithSavedVideo();
  const response = await adult.post("/api/plugins/video/data/library", { scope: "youtube-next", id: "zzzzzzzzzzz" });
  expect(response.status).toBe(200);
  expect(JSON.stringify(await response.json())).not.toMatch(/ytimg|ggpht|googleusercontent/);
});
