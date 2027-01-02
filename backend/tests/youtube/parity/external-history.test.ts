// YTM-11: an online play is in history without becoming a library song.
import { expect, test } from "bun:test";
import { API } from "./musicSupport";
import { A, searched } from "./onlineSupport";

test("a play shows in history, not in the library, and saving it moves the same item", async () => {
  const { owner } = await searched();
  const titles = async (data: string, body: Record<string, unknown> = {}) => ((await (await owner.post(`/api/plugins/audio/data/${data}`, body)).json()) as Array<{ id: string; title: string }>).map((row) => row.title);
  const report = await owner.put(`/api/media/progress/ytm:${A}`, { position: { seconds: 30 }, duration_s: 181, event: "play", immediate: true });
  expect(report.status, await report.clone().text()).toBe(200);
  expect(await titles("history")).toEqual(["Garden Song"]);
  expect(await titles("songs")).toEqual([]);
  expect(await titles("songs", { scope: "youtube-music-saved" })).toEqual([]);
  await owner.post(`${API}/save`, { id: `ytm:${A}` });
  expect(await titles("songs", { scope: "youtube-music-saved" })).toEqual(["Garden Song"]);
  expect(await titles("history")).toEqual(["Garden Song"]);
});
