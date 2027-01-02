import { beforeEach, expect, test } from "bun:test";
import { db } from "@/db";
import { mediaItems } from "@/db/schema";
import { __forgetYouTubeBrowseForTests } from "@/lib/media/youtubeBrowse";
import { setHouseholdSettingValue } from "@/lib/settings";
import { __resetProgressForTests } from "@/lib/media/progress";
import { household, enable, fakeStack } from "./browseFixtures";
import { resetDb } from "../reset-db";

beforeEach(() => { resetDb(); __resetProgressForTests(); __forgetYouTubeBrowseForTests(); });

const unsaved = { media_id: "yt:aaaaaaaaaaa" };

test("watch later and save to playlist work on a video Home has not saved, with one record", async () => {
  const { owner, me } = await household();
  setHouseholdSettingValue("youtube.enabled", true);
  await owner.put("/api/settings", { scope: `person:${me}`, key: "youtube.restriction", value: "unfiltered" });
  fakeStack(); enable();
  await owner.post("/api/plugins/video/data/channels", { scope: "youtube-search", q: "garden", filter: "video" });
  expect((await owner.post("/api/plugins/video/watch-later", { ...unsaved, on: true })).status).toBe(200);
  expect((await owner.post("/api/plugins/video/playlists/save", unsaved)).status).toBe(200);
  expect(db.select().from(mediaItems).all()).toHaveLength(1);
});

test("a child gets no record for a video they may not watch", async () => {
  const { child } = await household();
  enable(); fakeStack();
  for (const path of ["watch-later", "playlists/save"]) expect((await child.client.post(`/api/plugins/video/${path}`, { media_id: "yt:bbbbbbbbbbb", on: true })).status).toBeGreaterThanOrEqual(400);
  expect(db.select().from(mediaItems).all()).toHaveLength(0);
});

test("the watch page sends the id that saves an unsaved video", async () => {
  const page = await Bun.file(new URL("../../packages/video/pages/youtube-watch.json", import.meta.url)).text();
  for (const target of ["watch-later", "playlists/save"]) expect(page.slice(page.indexOf(`/api/plugins/video/${target}"`)).slice(0, 120)).toContain('"media_id": "{save_id}"');
});
