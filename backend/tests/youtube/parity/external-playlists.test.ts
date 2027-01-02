// YTM-10: online songs can be added to playlists (which is how a queue is saved) and played back from them.
import { expect, test } from "bun:test";
import { A, B, searched } from "./onlineSupport";

test("a queue of online songs saved as a playlist keeps their order and plays", async () => {
  const { owner } = await searched();
  const made = await (await owner.post("/api/media/collections", { kind: "playlist", title: "Garden list" })).json() as { id: string };
  for (const id of [B, A]) expect((await owner.post(`/api/media/collections/${made.id}/items`, { media_id: `ytm:${id}` })).status).toBe(200);
  const held = await (await owner.request(`/api/media/collections/${made.id}`)).json() as { items: Array<{ media_id: string }> };
  expect(held.items).toHaveLength(2);
  const first = await owner.request(`/api/media/items/${held.items[0]!.media_id}/content`);
  expect(first.headers.get("location")).toBe(`/api/plugins/audio/youtube-music/stream/${B}`);
});
