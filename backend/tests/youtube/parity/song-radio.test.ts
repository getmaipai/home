// YTM-07: an online song starts a station that pages onward.
import { expect, test } from "bun:test";
import { API, items, musicHousehold, song } from "./musicSupport";

test("a station starts from a song and asks for the next page only with its continuation", async () => {
  const asked: Array<string | undefined> = [];
  const { owner } = await musicHousehold({
    youtubeMusicSearch: async () => ({ items: [song("a", "Garden Song")] }),
    youtubeMusicRadio: async (body: { continuation?: string }) => { asked.push(body.continuation); return body.continuation ? { items: [song("c", "Third Song")] } : { items: [song("b", "Second Song")], continuation: "page-1" }; },
  });
  await owner.post(`${API}/search`, { query: "garden" });
  expect((await items(await owner.post(`${API}/search`, { radio: true, video_id: "a".repeat(11) }))).map((row) => row.id)).toEqual([`ytm:${"b".repeat(11)}`]);
  expect((await items(await owner.post(`${API}/search`, { radio: true, video_id: "a".repeat(11), continuation: "page-1" }))).map((row) => row.id)).toEqual([`ytm:${"c".repeat(11)}`]);
  expect(asked).toEqual([undefined, "page-1"]);
});
