import { afterEach, beforeEach, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resetDb } from "../reset-db";
import { __resetYouTubeRelayForTests } from "@/routes/youtube";
import { __setStackClientForTests } from "@/lib/stackEngine";
import { CHANNEL_ID, enable, fakeStack, household, rows } from "./browseFixtures";

beforeEach(() => { resetDb(); __resetYouTubeRelayForTests(); });
afterEach(() => { __setStackClientForTests(null); });

const HUB = `/api/media/channel-art/${CHANNEL_ID}`;

test("search, channel page and playlist cards carry the channel picture from this hub, and a child is refused it", async () => {
  const { owner, child } = await household(); enable(); fakeStack();
  for (const body of [{ scope: "youtube-search", q: "gardens" }, { scope: "youtube-channel", id: CHANNEL_ID }, { scope: "youtube-playlist", id: "PLfixturelist" }]) {
    const videos = (await rows(owner, body)).filter((row) => row.type === "video" && row.title === "Garden tour");
    expect(videos.map((row) => row.channel_avatar)).toEqual([HUB]);
  }
  expect((await owner.get(HUB)).status).toBe(200);
  expect((await child.client.get(HUB)).status).not.toBe(200);
});

test("every YouTube page that lists videos shows their channel picture", () => {
  const shelves = (node: unknown): Array<Record<string, unknown>> => {
    if (!node || typeof node !== "object") return [];
    const here = (node as { type?: unknown }).type === "media_shelf" ? [node as Record<string, unknown>] : [];
    return [...here, ...Object.values(node).flatMap(shelves)];
  };
  for (const [page, heading] of [["youtube-history", "Watched videos"], ["youtube-history", "Watched on your account"], ["youtube-watch", null], ["youtube-subscriptions", null], ["youtube-channel", null], ["youtube-home", null], ["youtube-playlist", null]] as const) {
    const found = shelves(JSON.parse(readFileSync(`packages/video/pages/${page}.json`, "utf8"))).filter((shelf) => heading === null || shelf.heading === heading);
    const withAvatar = found.filter((shelf) => shelf.item_avatar_field === "channel_avatar");
    if (heading === null) expect(withAvatar.length, page).toBeGreaterThan(0);
    else expect(withAvatar.length, `${page}: ${heading}`).toBe(found.length);
  }
});
