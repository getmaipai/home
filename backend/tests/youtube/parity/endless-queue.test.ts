// YTM-08: a station refills without repeats or junk, and a song saved in the library plays from there.
import { expect, test } from "bun:test";
import { API, items, musicHousehold, song } from "./musicSupport";

test("refills drop repeats and junk, and a saved song carries its library address", async () => {
  const { owner } = await musicHousehold({
    youtubeMusicSearch: async () => ({ items: [song("a", "Garden Song"), song("b", "Second Song")] }),
    youtubeMusicRadio: async (body: { continuation?: string }) => body.continuation
      ? { items: [song("b", "Second Song"), song("c", "Rain Sounds"), song("d", "Fourth Song")] }
      : { items: [song("b", "Second Song")], continuation: "page-1" },
  });
  await owner.post(`${API}/search`, { query: "garden" });
  const { id } = await (await owner.post(`${API}/save`, { id: `ytm:${"b".repeat(11)}` })).json() as { id: string };
  const first = await items(await owner.post(`${API}/search`, { radio: true, video_id: "a".repeat(11) }));
  expect(first[0]!.media_url).toBe(`/api/media/items/${id}/content`);
  const next = await items(await owner.post(`${API}/search`, { radio: true, video_id: "a".repeat(11), continuation: "page-1" }));
  expect(next.map((row) => row.id)).toEqual([`ytm:${"d".repeat(11)}`]);
});
