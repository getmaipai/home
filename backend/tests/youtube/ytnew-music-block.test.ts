import { beforeEach, expect, test } from "bun:test";
import { resetDb } from "../reset-db";
import { TestClient } from "../client";
import { setHouseholdSettingValue } from "@/lib/settings";
import { __setStackClientForTests } from "@/lib/stackEngine";

beforeEach(() => { resetDb(); __setStackClientForTests(null); });

test("blocked songs and artists are removed from Music results and can be unblocked", async () => {
  const owner = new TestClient();
  await owner.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
  setHouseholdSettingValue("youtube.enabled", true);
  const items = [{ id: "aaaaaaaaaaa", title: "Garden Song", artist: "Fixture Artist", artist_id: "artist-1", explicit: false }];
  __setStackClientForTests({ youtubeMusicSearch: async () => ({ items }) } as never);
  await owner.post("/api/plugins/audio/youtube-music/search", { query: "garden" });
  await owner.post("/api/plugins/audio/youtube-music/block", { kind: "artist", artist_id: "artist-1", artist: "Fixture Artist" });
  const result = await owner.post("/api/plugins/audio/youtube-music/search", { query: "garden" });
  expect((await result.json() as { items: unknown[] }).items).toEqual([]);
  expect(await (await owner.post("/api/plugins/audio/youtube-music/blocked", {})).json()).toMatchObject([{ kind: "artist", artist: "Fixture Artist", index: 0 }]);
  expect((await owner.post("/api/plugins/audio/youtube-music/blocked", { index: "0" })).status).toBe(200);
  const after = await owner.post("/api/plugins/audio/youtube-music/search", { query: "garden" });
  expect((await after.json() as { items: unknown[] }).items).toHaveLength(1);
});
