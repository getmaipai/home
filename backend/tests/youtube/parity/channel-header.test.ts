import { beforeEach, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { resetDb } from "../../reset-db";
import { __setStackClientForTests } from "@/lib/stackEngine";
import { CHANNEL_ID, VIDEO, enable, household, rows } from "../browseFixtures";

beforeEach(() => { resetDb(); __setStackClientForTests(null); });

test("channel header returns only Stack fields and child access is refused", async () => {
  const { owner, child, me } = await household(); enable();
  let calls = 0;
  __setStackClientForTests({ youtubeChannel: async () => { calls++; return { header: { title: "Fixture channel", handle: "@fixture", description: "A channel" }, items: [] }; } } as never);
  expect(await (await owner.post("/api/plugins/video/data/channels", { scope: "youtube-channel-header", id: CHANNEL_ID })).json()).toEqual({ id: CHANNEL_ID, title: "Fixture channel", facts: "@fixture · A channel", subscribed: false, art: `/api/media/channel-art/${CHANNEL_ID}`, person_id: me, url: `https://www.youtube.com/channel/${CHANNEL_ID}` });
  expect(await (await child.client.post("/api/plugins/video/data/channels", { scope: "youtube-channel-header", id: CHANNEL_ID })).json()).toBeNull();
  expect(calls).toBe(1);
});

test("saved channel tab has the requested ordering, title search, and channel filter", () => {
  const path = resolve(import.meta.dir, "../../../packages/video/pages/youtube-channel.json");
  const page = JSON.parse(readFileSync(path, "utf8")) as { body: Array<Record<string, unknown>> };
  const tabs = (page.body[1] as { tabs: Array<{ id: string; body: Array<Record<string, unknown>> }> }).tabs;
  const saved = tabs.find((tab) => tab.id === "saved")!.body[0]!;
  expect((saved.bind as { params: Record<string, unknown> }).params).toMatchObject({ scope: "youtube-channel-saved", id: "$state.id", order: "$state.order" });
  expect(saved.search).toEqual({ placeholder: "Search this channel", fields: ["title"] });
  expect(saved.sort).toMatchObject({ state: "order", options: [{ value: "newest" }, { value: "oldest" }, { value: "longest" }, { value: "title" }] });
});

test("channel videos tab sends its channel id and requested tab", async () => {
  const { owner } = await household(); enable();
  const calls: Array<Record<string, unknown>> = [];
  __setStackClientForTests({ youtubeChannel: async (body: Record<string, unknown>) => { calls.push(body); return { header: { title: "Fixture" }, items: [{ id: VIDEO, type: "video", title: "Garden", author: "", channel_id: "", duration_s: 15 }] }; } } as never);
  const found = await rows(owner, { scope: "youtube-channel", id: CHANNEL_ID, filter: "videos" });
  expect(calls[0]).toMatchObject({ id: CHANNEL_ID, tab: "videos" });
  expect(found[0]).toMatchObject({ author: "Fixture", channel_avatar: `/api/media/channel-art/${CHANNEL_ID}`, meta: "Fixture", title: "Garden" });
});
