import { beforeEach, expect, test } from "bun:test";
import { resetDb } from "../../reset-db";
import { __setStackClientForTests } from "@/lib/stackEngine";
import { setHouseholdSettingValue } from "@/lib/settings";
import { mediaAppData } from "@/lib/media/appHost";
import { household } from "../fixture";
import { youtubeHistory } from "@/lib/videos/history";

beforeEach(() => { resetDb(); setHouseholdSettingValue("youtube.enabled", true); });

const VIDEO = "ooooooooooo";

test("a video Home has never saved can be put on Watch later, a playlist and Family Picks from its card", async () => {
  const { owner, ownerRow, child } = await household();
  __setStackClientForTests({ youtubeSearch: async () => ({ items: [{ id: VIDEO, type: "video", title: "Quick seed" }] }) } as never);
  const rows = await (await owner.post("/api/plugins/video/data/channels", { scope: "youtube-search", query: "seed" })).json() as Array<{ media_id?: string }>;
  const media_id = rows.find((row) => row.media_id)?.media_id;
  expect(media_id).toBe(`yt:${VIDEO}`);
  expect((await owner.post("/api/plugins/video/watch-later", { media_id, on: true })).status).toBe(200);
  expect((await owner.post("/api/plugins/video/playlists/save", { media_id, title: "Garden" })).status).toBe(200);
  expect((await owner.post("/api/plugins/video/picks/add", { media_id })).status).toBe(200);
  expect((mediaAppData(ownerRow(), "video", "watch-later", {}) as Array<{ title: string }>).map((row) => row.title)).toContain("Quick seed");
  expect((await child.client.post("/api/plugins/video/watch-later", { media_id, on: true })).status).toBeGreaterThanOrEqual(400);
});

test("a video kept without a saved copy still has a picture, on a card and in history", async () => {
  const { owner, ownerRow } = await household();
  __setStackClientForTests({ youtubeSearch: async () => ({ items: [{ id: VIDEO, type: "video", title: "Quick seed" }] }) } as never);
  await owner.post("/api/plugins/video/data/channels", { scope: "youtube-search", query: "seed" });
  await owner.post("/api/plugins/video/watch-later", { media_id: `yt:${VIDEO}`, on: true });
  const id = (mediaAppData(ownerRow(), "video", "watch-later", {}) as Array<{ id: string }>)[0]!.id;
  await owner.put(`/api/media/progress/${id}`, { position: { seconds: 30 }, duration_s: 100, event: "play", immediate: true });
  expect(youtubeHistory(ownerRow())[0]?.thumbnail).toBe(`/api/media/youtube/thumb/${VIDEO}`);
});
