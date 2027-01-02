// YTM-05: the connection has a privacy row, and the off switch stops every request.
import { expect, test } from "bun:test";
import manifest from "../../../packages/audio/manifest.json";
import { setHouseholdSettingValue } from "@/lib/settings";
import { API, items, musicHousehold, song } from "./musicSupport";

test("Audio declares the YouTube Music connection", () => {
  const row = manifest.data_sources.find((source) => source.id === "youtube-music");
  expect(row?.destination).toContain("YouTube Music");
  expect(row?.what).toContain("search words");
});

test("with YouTube off nothing is asked of the AI engine", async () => {
  let calls = 0;
  const answer = async () => { calls++; return { items: [song("a", "Garden Song")] }; };
  const { owner } = await musicHousehold({ youtubeMusicSearch: answer, youtubeMusicRadio: answer });
  setHouseholdSettingValue("youtube.enabled", false);
  expect(await items(await owner.post(`${API}/search`, { query: "garden" }))).toEqual([]);
  expect(await items(await owner.post(`${API}/search`, { radio: true, video_id: "a".repeat(11) }))).toEqual([]);
  expect((await owner.request(`${API}/stream/${"a".repeat(11)}`)).status).toBe(404);
  expect(calls).toBe(0);
});
