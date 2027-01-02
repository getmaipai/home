import { expect, test } from "bun:test";
import { youtubeMusicTracks } from "./musicHandoff";

test("search rows queue behind the hub's gated stream route; other rows are left out", () => {
  const tracks = youtubeMusicTracks([{ id: "ytm:aaaaaaaaaaa", title: "Garden Song", artist: "Fixture Artist" }, { id: "media-1", title: "Library song" }]);
  expect(tracks.map((track) => track.url)).toEqual(["/api/plugins/audio/youtube-music/stream/aaaaaaaaaaa"]);
  expect(tracks[0]!.subtitle).toBe("Fixture Artist");
});
