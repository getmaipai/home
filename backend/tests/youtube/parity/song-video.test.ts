import { afterAll, beforeEach, expect, test } from "bun:test";
import { __setStackClientForTests } from "@/lib/stackEngine";
import { setHouseholdSettingValue } from "@/lib/settings";
import { forgetYouTubeMusicForTests } from "@/lib/media/youtubeMusic";
import { __forgetYouTubeBrowseForTests } from "@/lib/media/youtubeBrowse";
import { __resetYouTubeRelayForTests, __setYouTubeFetchForTests } from "@/routes/youtube";
import { resetDb } from "../../reset-db";
import { TestClient } from "../../client";

beforeEach(() => { resetDb(); __forgetYouTubeBrowseForTests(); forgetYouTubeMusicForTests(); __resetYouTubeRelayForTests(); });
afterAll(() => { forgetYouTubeMusicForTests(); __resetYouTubeRelayForTests(); __setStackClientForTests(null); });

test("a song opened as a video keeps its name and artist", async () => {
  const owner = new TestClient();
  await owner.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
  setHouseholdSettingValue("youtube.enabled", true);
  __setStackClientForTests({ youtubeMusicSearch: async () => ({ items: [{ id: "cccccccccc1", title: "Garden Song", artist: "Bramble", explicit: false }] }) } as never);
  __setYouTubeFetchForTests((async () => Response.json({ session: "fixture-song", live: false, expires_at: new Date(Date.now() + 600_000).toISOString(), duration: 60, tracks: [{ id: "v720", kind: "video", height: 720, mime: "video/mp4" }] })) as unknown as typeof fetch);
  await owner.post("/api/plugins/audio/youtube-music/search", { query: "garden" });
  const row = await (await owner.post("/api/plugins/video/data/channels", { scope: "youtube-watch", id: "cccccccccc1" })).json() as { title?: string; channel?: string };
  expect(row.title).toBe("Garden Song");
  expect(row.channel).toBe("Bramble");
});
