import { beforeEach, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { mediaCollections } from "@/db/schema";
import { putStamp } from "@/lib/filter/stamps";
import { createCollection, addItem, resolveCollection } from "@/lib/media/collections";
import { cloneVideoPlaylist, downloadVideoPlaylist, playVideoPlaylist, playlistEntryRows, saveToVideoPlaylist } from "@/lib/videos/playlists";
import { resetDb } from "../reset-db";
import { setHouseholdSettingValue } from "@/lib/settings";
import { fakeStack, household, savedVideo, VIDEO } from "./fixture";
import { mediaItems } from "@/db/schema";
import { __drainBackgroundWorkForTests } from "@/lib/backgroundWork";

beforeEach(() => { resetDb(); setHouseholdSettingValue("youtube.enabled", true); });
const rating = { level: "G" as const, source: "worked_out" as const, rater: "fixture", rater_version: 1, rated_at: "2027-01-01T00:00:00.000Z" };

test("shared playlist rows are viewer-specific; YouTube saves to standing lists, clones and shuffled play are gated", async () => {
  const { owner, child, teen, adult } = await household();
  await owner.put("/api/settings", { scope: `person:${child.id}`, key: "media.allowlist_only", value: false });
  await owner.put("/api/settings", { scope: `person:${child.id}`, key: "youtube.restriction", value: "unfiltered" });
  const item = await savedVideo(owner, child.id);
  const playlist = createCollection(child.id, "playlist", "Shared fixture", "video");
  const withItem = addItem(playlist, item.id);
  db.update(mediaCollections).set({ members: JSON.stringify([teen.id]) }).where(eq(mediaCollections.id, playlist.id)).run();
  putStamp({ kind: "media_item", id: item.id }, rating, "fixture");
  expect(playlistEntryRows(child.row(), withItem)).toHaveLength(1);
  expect(playlistEntryRows(teen.row(), withItem)).toHaveLength(0);
  expect((await saveToVideoPlaylist(child.row(), { media_id: item.id })).ok).toBe(true);
  const liked = resolveCollection(child.id, "liked")!;
  const later = resolveCollection(child.id, "watch_later")!;
  expect(addItem(liked, item.id).items.length).toBe(1);
  expect(addItem(later, item.id).items.length).toBe(1);
  const copied = cloneVideoPlaylist(child.row(), { playlist_id: playlist.id, title: "Copy" }, false);
  expect(copied.ok).toBe(true);
  const played = playVideoPlaylist(child.row(), playlist.id, true, false);
  expect(played.ok && played.value.ids).toEqual([item.id]);
  expect(playVideoPlaylist(child.row(), playlist.id, true, true).ok).toBe(false);
  const childDownload = await downloadVideoPlaylist(child.row(), { playlist_id: playlist.id, quality: 4320 }, false);
  const sharedDownload = await downloadVideoPlaylist(adult.row(), { playlist_id: playlist.id, quality: 4320 }, true);
  expect(!childDownload.ok && childDownload.status).toBe(403);
  expect(!sharedDownload.ok && sharedDownload.status).toBe(403);
});

test("download all asks the Stack for each missing video once, never above the ceiling", async () => {
  const { owner, adult } = await household();
  const item = await savedVideo(owner, adult.id);
  putStamp({ kind: "media_item", id: item.id }, rating, "fixture");
  const playlist = addItem(createCollection(adult.id, "playlist", "To fetch", "video"), item.id);
  db.update(mediaItems).set({ locFileId: null, locUrl: `https://www.youtube.com/watch?v=${VIDEO}` }).where(eq(mediaItems.id, item.id)).run();
  const asked = fakeStack();
  const result = await downloadVideoPlaylist(adult.row(), { playlist_id: playlist.id, quality: 4320 }, false);
  expect(result.ok && result.value.queued).toBe(1);
  await __drainBackgroundWorkForTests();
  expect(asked.map((input) => input.quality)).toEqual(["1080"]);
});

test("YouTube playlist page scopes expose a playlist only to its owner or named viewer", async () => {
  const { owner, ownerRow, adult, child } = await household();
  const item = await savedVideo(owner, adult.id);
  putStamp({ kind: "media_item", id: item.id }, rating, "fixture");
  const playlist = addItem(createCollection(ownerRow().id, "playlist", "Household list", "video"), item.id);
  db.update(mediaCollections).set({ members: JSON.stringify([adult.id, child.id]) }).where(eq(mediaCollections.id, playlist.id)).run();

  const ask = async (client: typeof owner, scope: string, id?: string) => {
    const response = await client.post("/api/plugins/video/data/library", { scope, id });
    expect(response.status).toBe(200);
    return await response.json() as Array<Record<string, unknown>>;
  };
  expect((await ask(owner, "youtube-playlists")).map((row) => row.id)).toContain(playlist.id);
  expect((await ask(adult.client, "youtube-playlists")).map((row) => row.id)).toContain(playlist.id);
  const shuffled = await owner.post("/api/plugins/video/playlists/play", { playlist_id: playlist.id, shuffle: true });
  expect(shuffled.status).toBe(200);
  expect(Array.isArray((await shuffled.json() as { ids: string[] }).ids)).toBe(true);
  const childRows = await ask(child.client, "youtube-playlist", playlist.id);
  expect(childRows.map((row) => row.id)).not.toContain(item.id);
  expect(await ask(child.client, "youtube-playlists")).toHaveLength(1);
});
