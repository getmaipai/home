import { beforeEach, expect, test } from "bun:test";
import { resetDb } from "../../reset-db";
import { TestClient } from "../../client";
import { buildMediaTree } from "../../support/mediaTree";
import { scanRoot } from "@/lib/media/scan";
import { __setStackClientForTests } from "@/lib/stackEngine";
import { setHouseholdSettingValue } from "@/lib/settings";
import { household } from "../fixture";

beforeEach(() => { resetDb(); });

type Slide = { id: string; page: string; media_id?: string; thumbnail?: string };
const ask = async (client: TestClient) => (await (await client.post("/api/plugins/video/data/channels", { scope: "video-billboard" })).json()) as Slide[];

test("the Videos home billboard mixes the hub's own videos with YouTube, at most six, each one openable", async () => {
  __setStackClientForTests({
    youtubeDiscover: async () => ({ items: Array.from({ length: 9 }, (_, i) => ({ id: `vvvvvvvvvv${i}`, type: "video", title: `Seed ${i}` })) }),
    youtubeSearch: async () => ({ items: [] }),
  } as never);
  const { owner, child } = await household();
  setHouseholdSettingValue("youtube.enabled", true);
  const added = await owner.post("/api/media/sources", { label: "videos", path: buildMediaTree().videos, kinds: ["video"] });
  await scanRoot(((await added.json()) as { source: { id: string } }).source.id, { prober: null, pruneGraceMs: 0 });
  const slides = await ask(owner);
  expect(slides).toHaveLength(6);
  expect(new Set(slides.map((s) => s.page))).toEqual(new Set(["watch", "youtube-watch"]));
  for (const slide of slides) expect(slide.media_id).toBeTruthy();
  for (const slide of await ask(child.client)) expect(slide.page).toBe("watch");
});

test("with YouTube off the billboard still shows the hub's videos", async () => {
  setHouseholdSettingValue("youtube.enabled", false);
  const { owner } = await household();
  const added = await owner.post("/api/media/sources", { label: "videos", path: buildMediaTree().videos, kinds: ["video"] });
  await scanRoot(((await added.json()) as { source: { id: string } }).source.id, { prober: null, pruneGraceMs: 0 });
  const slides = await ask(owner);
  expect(slides.length).toBeGreaterThan(0);
  expect(slides.every((s) => s.page === "watch")).toBe(true);
});
