// YTM-04: a child gets no explicit and no unrated online music.
import { expect, test } from "bun:test";
import { API, items, musicHousehold, song } from "./musicSupport";

test("a child's search and station hold no explicit or unrated song, and it cannot be played", async () => {
  const audiences: string[] = [];
  const answer = async (body: { audience: string }) => { audiences.push(body.audience); return { items: [song("a", "Garden Song"), song("b", "Rude Fixture", { explicit: true })] }; };
  const { child } = await musicHousehold({ youtubeMusicSearch: answer, youtubeMusicRadio: answer });
  expect(await items(await child.post(`${API}/search`, { query: "garden" }))).toEqual([]);
  expect(await items(await child.post(`${API}/search`, { radio: true, video_id: "a".repeat(11) }))).toEqual([]);
  expect(audiences).toEqual(["child", "child"]);
  expect((await child.request(`${API}/stream/${"a".repeat(11)}`)).status).toBe(404);
  expect((await child.request(`${API}/stream/${"b".repeat(11)}`)).status).toBe(404);
});
