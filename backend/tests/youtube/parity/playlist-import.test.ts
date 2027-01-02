// YTM-21: a pasted track list is matched one line at a time and becomes a playlist.
import { expect, test } from "bun:test";
import { API, musicHousehold, song } from "./musicSupport";

test("matched lines become a playlist and the rest are named", async () => {
  const asked: string[] = [];
  const { owner } = await musicHousehold({ youtubeMusicSearch: async (body: { query: string }) => { asked.push(body.query); return { items: body.query.includes("Garden") ? [song("a", "Garden Song")] : [] }; } });
  const result = await owner.post(`${API}/import`, { text: "Fixture Artist - Garden Song\nNobody - Missing Tune\n\nno dash here" });
  expect(result.status).toBe(200);
  const body = await result.json() as { id: string; added: number; unmatched: string[] };
  expect(body.added).toBe(1);
  expect(body.unmatched).toEqual(["Nobody - Missing Tune", "no dash here"]);
  expect(asked).toHaveLength(2);
  expect(((await (await owner.request(`/api/media/collections/${body.id}`)).json()) as { items: unknown[] }).items).toHaveLength(1);
});
