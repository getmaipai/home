// YTM-12: a saved song plays from its copy on the hub, with no internet.
import { expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { __setStackClientForTests } from "@/lib/stackEngine";
import { API, musicHousehold, song } from "./musicSupport";

test("after an offline save the song is served from the file and the engine is not asked again", async () => {
  const { owner } = await musicHousehold({ youtubeMusicSearch: async () => ({ items: [song("a", "Garden Song")] }) });
  await owner.post(`${API}/search`, { query: "garden" });
  const copy = join(tmpdir(), "maipai-ytm-offline-row.m4a");
  writeFileSync(copy, new Uint8Array([1, 2, 3, 4]));
  __setStackClientForTests({ privacy: async () => ({ rows: [{ id: "youtube-read" }] }), submitJob: async () => ({ id: "fetch", kind: "media.fetch", state: "done", result: { items: [{ id: "a".repeat(11), title: "Garden Song", path: copy, ext: "m4a" }] } }) } as never);
  const saved = await owner.post(`${API}/offline/${"a".repeat(11)}`, {});
  expect(saved.status).toBe(200);
  const { id } = await saved.json() as { id: string };
  __setStackClientForTests(null);
  const content = await owner.request(`/api/media/items/${id}/content`);
  expect(content.status).toBe(200);
  expect(new Uint8Array(await content.arrayBuffer())).toEqual(new Uint8Array([1, 2, 3, 4]));
});
