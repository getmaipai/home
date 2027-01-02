// YT-MUSIC-01: a video's sound is saved to the Audio library as a song, behind the web video gate.
import { expect, test } from "bun:test";
import { API, musicHousehold, song } from "./parity/musicSupport";

test("from the Videos app a video is saved as a song, and a child cannot save an unapproved one", async () => {
  const { owner, child } = await musicHousehold({ youtubeMusicSearch: async () => ({ items: [song("a", "Garden Song")] }) });
  await owner.post(`${API}/search`, { query: "garden" });
  const path = `/api/plugins/video/youtube-music-save/${"a".repeat(11)}`;
  expect((await child.post(path, {})).status).toBe(404);
  const own = await owner.post(path, {});
  expect(own.status, await own.clone().text()).toBe(200);
  const saved = await (await owner.post("/api/plugins/audio/data/songs", { scope: "youtube-music-saved" })).json() as Array<{ title: string }>;
  expect(saved.map((row) => row.title)).toEqual(["Garden Song"]);
});
