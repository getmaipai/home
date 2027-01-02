// YTM-01: artist and album shelves are derived only from the person's held search.
import { expect, test } from "bun:test";
import { API, musicHousehold, song } from "./musicSupport";

test("search shelves derive artists and albums beside the held song rows", async () => {
  let calls = 0;
  const { owner } = await musicHousehold({ youtubeMusicSearch: async () => { calls++; return { items: [song("a", "Garden Song", { album: "Garden", artist: "Fixture Artist" }), song("b", "River Song", { album: "Water", artist: "Other Fixture" })] }; } });
  await owner.post(`${API}/search`, { query: "garden" });
  const data = (scope: string, extra: Record<string, unknown> = {}) => owner.post("/api/plugins/audio/data/songs", { scope, query: "garden", ...extra });
  expect(await (await data("youtube-music-artists")).json()).toEqual([{ id: "Fixture Artist", title: "Fixture Artist", count: 1, query: "garden" }, { id: "Other Fixture", title: "Other Fixture", count: 1, query: "garden" }]);
  expect(await (await data("youtube-music-albums")).json()).toEqual([{ id: "Garden", title: "Garden", count: 1, query: "garden" }, { id: "Water", title: "Water", count: 1, query: "garden" }]);
  expect((await (await data("youtube-music-artist-songs", { value: "Fixture Artist" })).json() as Array<{ id: string }>).map((row) => row.id)).toEqual([`ytm:${"a".repeat(11)}`]);
  expect((await (await data("youtube-music-album-songs", { value: "Water" })).json() as Array<{ id: string }>).map((row) => row.id)).toEqual([`ytm:${"b".repeat(11)}`]);
  expect(calls).toBe(1);
});
