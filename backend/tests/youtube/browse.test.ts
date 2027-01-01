// YT-BROWSE-01: topic chips ask only on a tap, and follow levels filter the followed-channel row before it is cut.
import { beforeEach, expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { resetDb } from "../reset-db";
import { __setStackClientForTests } from "@/lib/stackEngine";
import { __drainBackgroundWorkForTests as drain } from "@/lib/backgroundWork";
import { CHANNEL_ID, enable, fakeStack, household, rows } from "./browseFixtures";

beforeEach(() => { resetDb(); __setStackClientForTests(null); });

test("a topic asks nothing until it is tapped", async () => {
  const { owner } = await household(); enable(); const asked = fakeStack();
  expect(await rows(owner, { scope: "youtube-topics", q: "none" })).toEqual([]);
  expect(await rows(owner, { scope: "youtube-topics", q: "" })).toEqual([]);
  expect(asked).toEqual([]);
  expect((await rows(owner, { scope: "youtube-topics", q: "science" })).length).toBeGreaterThan(0);
  expect(asked).toHaveLength(1);
});

test("newest only and hidden cut a followed channel before the row is paged", async () => {
  const { owner } = await household(); enable();
  const dir = mkdtempSync(join(tmpdir(), "yt-browse-"));
  const ids = ["aaaaaaaaaaa", "bbbbbbbbbbb"];
  const entry = (id: string, i: number) => {
    const path = join(dir, `${id}.mp4`);
    writeFileSync(path, `hand-written ${id}`);
    return { id, title: `Garden tour ${id}`, channel: "Fixture channel", channel_id: CHANNEL_ID, upload_date: `2026-12-${30 - i}`, path, ext: "mp4" };
  };
  __setStackClientForTests({
    privacy: async () => ({ rows: [{ id: "youtube-read" }] }),
    youtubeFeed: async () => ({ channel_id: CHANNEL_ID, channel_title: "Fixture channel", items: ids.map((id, i) => ({ id, title: id, published: `2026-12-${30 - i}` })) }),
    submitJob: async ({ input }: { input: Record<string, unknown> }) => {
      const asked = input.playlist ? ids : [String(input.url).split("v=")[1]!];
      return { id: `job-${asked[0]}`, kind: "media.fetch", reason: null, state: "done", result: { items: asked.map((id) => entry(id, ids.indexOf(id))) } };
    },
    releaseMediaOutput: async () => ({ released: true }),
  } as never);
  const made = await owner.post("/api/plugins/video/follows", { url: `https://www.youtube.com/channel/${CHANNEL_ID}`, kind: "channel" });
  expect(made.status).toBe(202);
  const { id } = (await made.json()) as { id: string };
  await drain();
  const feed = () => rows(owner, { scope: "youtube-subscriptions" });
  expect((await feed()).length).toBe(2);
  expect((await owner.request(`/api/plugins/video/follows/${id}`, { method: "PATCH", body: { home_newest: true } })).status).toBe(200);
  expect((await feed()).length).toBe(1);
  expect((await owner.request(`/api/plugins/video/follows/${id}`, { method: "PATCH", body: { home_shown: false } })).status).toBe(200);
  expect(await feed()).toEqual([]);
  expect(await rows(owner, { scope: "youtube-rail" })).toEqual([]);
});

test("a child gets nothing from a topic", async () => {
  const { child } = await household(); enable(); fakeStack();
  expect(await rows(child.client, { scope: "youtube-topics", q: "science" })).toEqual([]);
});
