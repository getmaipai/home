import { beforeEach, describe, expect, test } from "bun:test";
import { MediaItem } from "@maipai/spec/gen/ts/media-item.js";
import { resetDb } from "../../../tests/reset-db";
import { createBenchPeople } from "../../../scripts/bench/conversationRunner";
import { albumTile, tileOfArtist, trackRows } from "@/lib/media/appHost";
import { albumKey, artistKey } from "@/lib/media/music";

let people: ReturnType<typeof createBenchPeople>;
beforeEach(() => { resetDb(); people = createBenchPeople(); });

const track = (id: string, extra: Record<string, unknown> = {}): MediaItem => MediaItem.parse({
  id: `media-${id}aaaaaa`, kind: "track", title: `Song ${id}`, source_id: "msrc-aaaaaa", location: { url: `https://example.test/${id}.mp3` }, media_type: "audio/mpeg",
  band_ok: "adult", playable: "original", added_at: "2026-01-01T00:00:00.000Z", created_at: "2026-01-01T00:00:00.000Z", hlc: "1:0:aaaaaa", provenance: "test", ...extra,
});

describe("tile captions for an unknown artist or album", () => {
  test("track rows have an empty channel for an unknown artist and keep a known one", () => {
    const rows = trackRows(people.owner, [track("a"), track("b", { artist: "Known Band" })]);
    expect(rows[0]!.channel).toBe("");
    expect(rows[1]!.channel).toBe("Known Band");
  });

  test("the unknown artist tile is titled Various artists but keeps its id", () => {
    const tracks = [track("a"), track("b")];
    const tile = tileOfArtist(people.owner, tracks);
    expect(tile.title).toBe("Various artists");
    expect(tile.id).toBe("Unknown artist");
    expect(tileOfArtist(people.owner, [track("c", { artist: "Known Band" })]).title).toBe("Known Band");
  });

  test("an album tile has an empty channel when the artist is unknown, and keeps the album title", () => {
    const unknown = albumTile(people.owner, "x", [track("a", { album: "Record" })]);
    expect(unknown.title).toBe("Record");
    expect(unknown.channel).toBe("");
    expect(albumTile(people.owner, "y", [track("b", { album: "Record", album_artist: "Known Band" })]).channel).toBe("Known Band");
  });

  test("albumKey and artistKey are unchanged", () => {
    expect(albumKey(track("a"))).toBe(JSON.stringify(["Unknown artist", "Unknown album"]));
    expect(albumKey(track("b", { artist: "A", album: "B" }))).toBe(JSON.stringify(["A", "B"]));
    expect(artistKey(track("c"))).toBe("Unknown artist");
  });
});
