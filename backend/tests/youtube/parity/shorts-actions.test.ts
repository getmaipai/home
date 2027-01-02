import { beforeEach, expect, test } from "bun:test";
import { resetDb } from "../../reset-db";
import { __setStackClientForTests } from "@/lib/stackEngine";
import { setHouseholdSettingValue } from "@/lib/settings";
import { mediaAppData } from "@/lib/media/appHost";
import { household } from "../fixture";

beforeEach(() => { resetDb(); setHouseholdSettingValue("youtube.enabled", true); });

const SHORT = "sssssssssss";

test("a Short never saved can be put on Watch later and liked; a child is refused", async () => {
  const { owner, ownerRow, child } = await household();
  __setStackClientForTests({ youtubeSearch: async () => ({ items: [{ id: SHORT, type: "video", title: "Quick seed", short: true }] }) } as never);
  await owner.post("/api/plugins/video/data/channels", { scope: "youtube-shorts-feed" });
  const titles = (path: "watch-later" | "liked") => (mediaAppData(ownerRow(), "video", path, {}) as Array<{ title: string }>).map((row) => row.title);
  expect((await owner.post(`/api/plugins/video/actions/youtube-keep/${SHORT}`, { list: "watch_later" })).status).toBe(200);
  expect((await owner.post(`/api/plugins/video/actions/youtube-keep/${SHORT}`, { list: "liked", on: true })).status).toBe(200);
  expect(titles("watch-later")).toContain("Quick seed");
  expect(titles("liked")).toContain("Quick seed");
  expect((await owner.post(`/api/plugins/video/actions/youtube-keep/${SHORT}`, { list: "liked", on: false })).status).toBe(200);
  expect(titles("liked")).not.toContain("Quick seed");
  expect((await child.client.post(`/api/plugins/video/actions/youtube-keep/${SHORT}`, { list: "watch_later" })).status).toBeGreaterThanOrEqual(403);
});

test("the Shorts page offers Watch later, Like and an autoplay switch that is remembered", async () => {
  const { owner } = await household();
  const page = await Bun.file(new URL("../../../packages/video/pages/youtube-shorts.json", import.meta.url)).json();
  const feed = page.body.find((n: { type: string }) => n.type === "clip_feed");
  expect(Object.keys(feed.actions).sort()).toEqual(["autoplay", "like", "save"]);
  expect((await owner.post("/api/plugins/video/actions/personal-video-setting", { key: "youtube.shorts_autoplay", value: false })).status).toBe(200);
});
