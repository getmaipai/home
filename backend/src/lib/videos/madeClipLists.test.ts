import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { resetDb } from "../../../tests/reset-db";
import { createBenchPeople } from "../../../scripts/bench/conversationRunner";
import { db } from "@/db";
import { attachments, mediaCollections, mediaProgress } from "@/db/schema";
import { storeFile } from "@/lib/attachments";
import { listCollections } from "@/lib/media/collections";
import { MediaCollection } from "@maipai/spec/gen/ts/media-collection.js";
import { __unlockedForTests } from "@/lib/adultLock";
import { collectionIds, madeFileFor, mediaAppData, saveProgress, setListed } from "@/lib/media/appHost";
import { changeVideoPlaylistMembers, createVideoPlaylist, playlistEntryRows, saveToVideoPlaylist, ownVideoPlaylists } from "./playlists";
import type { PersonRow } from "@/types";

let people: ReturnType<typeof createBenchPeople>;
let clipId = "";
beforeEach(() => {
  resetDb();
  people = createBenchPeople();
  const file = storeFile(people.owner, { mediaType: "video/mp4", bytes: new Uint8Array([0, 0, 0, 24, 102, 116, 121, 112]), retention: "kept", name: "Made clip", deduplicate: false, provenance: `video-gen:${JSON.stringify({ audience: "all-ages", lock: "off" })}`, conversationId: null, turnId: null });
  if (!file.ok) throw new Error("could not create fixture clip");
  clipId = file.value.id;
});
afterEach(() => { db.delete(mediaProgress).run(); });

describe("made clip lists", () => {
  test("stores file ids in liked, watch later and playlist entries and serves the clip", () => {
    expect(madeFileFor(people.owner, "video", clipId)?.id).toBe(clipId);
    expect(setListed(people.owner, "video", "liked", clipId, true).ok).toBe(true);
    expect(setListed(people.owner, "video", "watch_later", clipId, true).ok).toBe(true);
    const made = createVideoPlaylist(people.owner, "Clips");
    if (!made.ok) throw new Error("playlist was not created");
    expect(saveToVideoPlaylist(people.owner, { playlist_id: made.value.id, media_id: clipId }).ok).toBe(true);
    expect(collectionIds(people.owner, "liked")).toContain(clipId);
    expect(collectionIds(people.owner, "watch_later")).toContain(clipId);
    for (const collection of listCollections(people.owner.id)) expect(MediaCollection.safeParse(collection).success).toBe(true);
    const playlist = ownVideoPlaylists(people.owner).find((entry) => entry.id === made.value.id)!;
    expect(playlist.items[0]).toMatchObject({ file_id: clipId });
    expect(playlist.items[0]?.media_id).toBeUndefined();
    expect((mediaAppData(people.owner, "video", "liked", { limit: 10 }) as Array<{ id: string }>).map((row) => row.id)).toContain(clipId);
    expect((mediaAppData(people.owner, "video", "watch-later", { limit: 10 }) as Array<{ id: string }>).map((row) => row.id)).toContain(clipId);
    expect(playlistEntryRows(people.owner, playlist).map((row) => row.id)).toContain(clipId);
    expect(mediaAppData(people.owner, "video", "item", { id: clipId })).toMatchObject({ liked: true, watch_later: true });
    expect(saveProgress(people.owner, "video", { media_id: clipId, position_s: 12 })).toEqual({ ok: true, value: { applied: false, completed: false } });
    expect(db.select().from(mediaProgress).where(eq(mediaProgress.mediaId, clipId)).all()).toHaveLength(0);
  });

  test("a person without file access gets a 404 and minors do not see adult-only made clips", () => {
    expect(setListed(people.child, "video", "liked", clipId, true)).toMatchObject({ ok: false, status: 404 });
    expect(saveProgress(people.child, "video", { media_id: clipId, position_s: 2 })).toMatchObject({ ok: false, status: 404 });
    const adult = storeFile(people.owner, { mediaType: "video/mp4", bytes: new Uint8Array([9, 8, 7, 6]), retention: "kept", name: "Adult clip", deduplicate: false, provenance: `video-gen:${JSON.stringify({ audience: "adult-only", lock: "on" })}`, conversationId: null, turnId: null });
    if (!adult.ok) throw new Error("could not create adult fixture clip");
    const made = createVideoPlaylist(people.owner, "Family clips");
    if (!made.ok) throw new Error("playlist was not created");
    expect(changeVideoPlaylistMembers(people.owner, "add", made.value.id, people.child.id).ok).toBe(true);
    const result = __unlockedForTests(people.owner.id, () => saveToVideoPlaylist(people.owner, { playlist_id: made.value.id, media_id: adult.value.id }));
    expect(result).toMatchObject({ ok: false, status: 422 });
    expect(mediaAppData(people.child, "video", "liked", { limit: 10 })).toEqual([]);
  });

  test("skips an invalid legacy collection entry instead of failing every read", () => {
    const collection = listCollections(people.owner.id, "liked")[0]!;
    db.update(mediaCollections).set({ items: JSON.stringify([{ media_id: clipId, added_at: new Date().toISOString(), position: 0, status: null, votes: [] }]) }).where(eq(mediaCollections.id, collection.id)).run();
    const read = listCollections(people.owner.id, "liked");
    expect(read).toHaveLength(1);
    expect(read[0]!.items).toEqual([]);
  });
});
