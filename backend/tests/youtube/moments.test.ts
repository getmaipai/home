import { beforeEach, expect, test } from "bun:test";
import { resetDb } from "../reset-db";
import { setupVideoPeople, seedSavedVideo } from "./extraHelpers";
import { TestClient } from "../client";
import { addMoment } from "@/lib/videos/moments";

beforeEach(() => resetDb());

test("saved YouTube moments are listed for their owner and jump to the saved time; a child gets none", async () => {
  const { adult, child, video } = await setupVideoPeople();
  const mediaId = seedSavedVideo(video.videoId, "Fixture", 60);
  expect(addMoment(adult, { media_id: mediaId, at_s: 12 }).ok).toBe(true);
  const owner = new TestClient();
  expect((await owner.post("/api/auth/verify-secret", { personId: adult.id, secret: "0000" })).status).toBe(200);
  const rows = await owner.post("/api/plugins/video/data/channels", { scope: "youtube-saved-moments", id: video.videoId });
  expect(await rows.json()).toEqual([{ id: `${mediaId}-12`, title: "0:12", seconds: 12, thumbnail: `/api/media/youtube/thumb/${video.videoId}` }]);
  const minor = new TestClient();
  expect((await minor.post("/api/auth/verify-secret", { personId: child.id, secret: "0000" })).status).toBe(200);
  expect(await (await minor.post("/api/plugins/video/data/channels", { scope: "youtube-saved-moments", id: video.videoId })).json()).toEqual([]);
});

test("with no video named, every moment a person saved is listed with its video, for the Library tab", async () => {
  const { adult, video } = await setupVideoPeople();
  const mediaId = seedSavedVideo(video.videoId, "Fixture", 60);
  expect(addMoment(adult, { media_id: mediaId, at_s: 12 }).ok).toBe(true);
  const owner = new TestClient();
  expect((await owner.post("/api/auth/verify-secret", { personId: adult.id, secret: "0000" })).status).toBe(200);
  const rows = await (await owner.post("/api/plugins/video/data/channels", { scope: "youtube-saved-moments" })).json();
  expect(rows).toEqual([{ id: `${mediaId}-12`, title: "0:12", seconds: 12, thumbnail: `/api/media/youtube/thumb/${video.videoId}`, video_id: video.videoId, t: 12, meta: "Fixture video" }]);
});
