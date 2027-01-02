// YTM-13: a station is saved offline, and a liked online song is kept downloaded.
import { expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { __setStackClientForTests } from "@/lib/stackEngine";
import { API, musicHousehold, song } from "./musicSupport";

test("a station save fetches its songs, and a like keeps a copy that unliking leaves", async () => {
  const copy = join(tmpdir(), "maipai-ytm-station-row.m4a");
  writeFileSync(copy, new Uint8Array([1, 2, 3]));
  const fetched: string[] = [];
  const stack = {
    youtubeMusicSearch: async () => ({ items: [song("a", "Garden Song")] }),
    youtubeMusicRadio: async () => ({ items: [song("b", "Second Song")] }),
    privacy: async () => ({ rows: [{ id: "youtube-read" }] }),
    submitJob: async (job: { input: { url: string } }) => { const id = job.input.url.split("v=")[1]!; fetched.push(id); return { id: `job-${id}`, kind: "media.fetch", state: "done", result: { items: [{ id, title: "Fixture", path: copy, ext: "m4a" }] } }; },
  };
  const { owner } = await musicHousehold(stack);
  __setStackClientForTests(stack as never);
  await owner.post(`${API}/search`, { query: "garden" });
  await owner.post(`${API}/save`, { station: true, id: `ytm:${"a".repeat(11)}`, name: "Garden radio" });
  expect((await owner.post(`${API}/offline/${"a".repeat(11)}`, { station: true })).status).toBe(200);
  expect(fetched).toEqual(["b".repeat(11)]);
  await owner.post("/api/plugins/audio/like", { media_id: `ytm:${"a".repeat(11)}`, on: true });
  const offline = async () => ((await (await owner.post("/api/plugins/audio/data/songs", { scope: "youtube-music-offline" })).json()) as unknown[]).length;
  const deadline = Date.now() + 5000;
  while ((await offline()) < 2 && Date.now() < deadline) await Bun.sleep(20);
  expect(await offline()).toBe(2);
  await owner.post("/api/plugins/audio/like", { media_id: `ytm:${"a".repeat(11)}`, on: false });
  expect(await offline()).toBe(2);
});
