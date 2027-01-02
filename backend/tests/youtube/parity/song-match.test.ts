// YTM-02: matching uses one fixture-backed music search and caches the best playable result.
import { expect, test } from "bun:test";
import { API, musicHousehold, song } from "./musicSupport";

test("matches title, artist and duration, rejects junk, and reuses the result", async () => {
  let calls = 0;
  const { owner } = await musicHousehold({ youtubeMusicSearch: async () => { calls++; return { items: [
    song("a", "Garden Song (Official Audio)", { artist: "Fixture Artist", duration: "3:20" }),
    song("b", "Garden Song karaoke backing track", { artist: "Fixture Artist", duration: "3:20" }),
    song("c", "Garden", { artist: "Different Fixture", duration: "3:18" }),
  ] }; } });
  const match = () => owner.post(`${API}/search`, { match: true, title: "Garden Song", artist: "Fixture Artist", duration: 200 });
  expect(await (await match()).json()).toMatchObject({ item: { id: `ytm:${"a".repeat(11)}` } });
  expect(await (await match()).json()).toMatchObject({ item: { id: `ytm:${"a".repeat(11)}` } });
  expect(calls).toBe(1);
});
