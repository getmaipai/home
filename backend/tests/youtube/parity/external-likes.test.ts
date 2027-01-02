// YTM-09: liking an online song keeps it and shows it in Liked songs.
import { expect, test } from "bun:test";
import { A, searched } from "./onlineSupport";

test("like shows the song in Liked songs and unlike takes it out", async () => {
  const { owner } = await searched();
  const liked = async () => ((await (await owner.post("/api/plugins/audio/data/liked", {})).json()) as Array<{ title: string }>).map((row) => row.title);
  expect((await owner.post("/api/plugins/audio/like", { media_id: `ytm:${A}`, on: true })).status).toBe(200);
  expect(await liked()).toEqual(["Garden Song"]);
  expect((await owner.post("/api/plugins/audio/like", { media_id: `ytm:${A}`, on: false })).status).toBe(200);
  expect(await liked()).toEqual([]);
});
