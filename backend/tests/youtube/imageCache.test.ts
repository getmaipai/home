import { afterEach, beforeEach, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { resetDb } from "../reset-db";
import { __resetYouTubeRelayForTests } from "@/routes/youtube";
import { __setStackClientForTests } from "@/lib/stackEngine";
import { enable, household, rows } from "./browseFixtures";

// A channel no other test uses: the picture cache is on disk and outlives a database reset.
const CHANNEL_ID = `UC${crypto.randomUUID().replaceAll("-", "").slice(0, 22)}`;

beforeEach(() => { resetDb(); __resetYouTubeRelayForTests(); });
afterEach(() => { __setStackClientForTests(null); });

test("channel picture asks the fake Stack once and serves its kept bytes on later requests", async () => {
  const { owner } = await household(); enable();
  let asked = 0;
  __setStackClientForTests({ youtubeSearch: async () => ({ items: [{ id: "aaaaaaaaaaa", type: "video", title: "Garden", channel_id: CHANNEL_ID }] }), youtubeImage: async () => { asked++; return { bytes: new Uint8Array([7, 8]), contentType: "image/jpeg" }; } } as never);
  const list = await rows(owner, { scope: "youtube-search", q: "garden" });
  expect(list.length).toBeGreaterThan(0);
  const path = `/api/media/channel-art/${CHANNEL_ID}`;
  expect(Array.from(new Uint8Array(await (await owner.get(path)).arrayBuffer()))).toEqual([7, 8]);
  expect(Array.from(new Uint8Array(await (await owner.get(path)).arrayBuffer()))).toEqual([7, 8]);
  expect(asked).toBe(1);
});

test("every YouTube media shelf declares fallback art", async () => {
  const paths = readdirSync("packages/video/pages").filter((name) => name.startsWith("youtube") && name.endsWith(".json")).map((name) => `packages/video/pages/${name}`);
  expect(paths.length).toBeGreaterThan(0);
  for (const path of paths) {
    const page = JSON.parse(readFileSync(path, "utf8")) as unknown;
    const serialized = JSON.stringify(page);
    const shelves = serialized.match(/"type":"media_shelf"/g) ?? [];
    const fallbacks = serialized.match(/"fallback_art":"(?:icon|generated)"/g) ?? [];
    expect(fallbacks.length, path).toBeGreaterThanOrEqual(shelves.length);
  }
});
