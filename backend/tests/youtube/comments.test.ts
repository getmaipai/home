// YT-COMMENTS-01: comments are read only when asked for, and a child gets none.
import { beforeEach, describe, expect, test } from "bun:test";
import { resetDb } from "../reset-db";
import { __setStackClientForTests } from "@/lib/stackEngine";
import { VIDEO, enable, fakeStack, household, rows } from "./browseFixtures";

beforeEach(() => { resetDb(); __setStackClientForTests(null); });

test("an adult reads comments, and listing videos never fetches them", async () => {
  const { owner } = await household(); enable(); const asked = fakeStack();
  await rows(owner, { scope: "youtube-search", q: "gardens" });
  await rows(owner, { scope: "youtube-video", id: VIDEO });
  expect(asked.filter((a) => a.route === "comments")).toHaveLength(0);
  expect((await rows(owner, { scope: "youtube-comments", id: VIDEO })).map((row) => row.text)).toEqual(["Lovely beds"]);
});

test("a child gets no comments, even when the video was listed for an adult", async () => {
  const { owner, child } = await household(); enable(); const asked = fakeStack();
  await rows(owner, { scope: "youtube-search", q: "gardens" });
  expect(await rows(child.client, { scope: "youtube-comments", id: VIDEO })).toEqual([]);
  expect(asked.filter((a) => a.route === "comments")).toHaveLength(0);
});

test("comment rows combine pinned, likes and replies without blank counters and report total count", async () => {
  const { owner, child } = await household(); enable();
  __setStackClientForTests({
    youtubeSearch: async () => ({ items: [{ id: VIDEO, type: "video", title: "Garden", author: "Maker" }] }),
    youtubeComments: async () => ({ items: [
      { id: "c1", type: "comment", text: "Pinned note", author: "Maker", pinned: true, like_count: 12, replies_count: 3 },
      { id: "c2", type: "comment", text: "Second note", author: "Nova" },
    ] }),
  } as never);
  await rows(owner, { scope: "youtube-search", q: "garden" });
  const comments = await rows(owner, { scope: "youtube-comments", id: VIDEO });
  expect(comments[0]).toMatchObject({ pinned: true, likes: 12, reply_count: 3, total_count: 2, meta: "2 comments · Pinned · 12 likes · 3 replies" });
  expect(comments[1]).toMatchObject({ likes: 0, reply_count: 0, total_count: 2, meta: "2 comments · 0 likes · 0 replies" });
  const childRows = await rows(child.client, { scope: "youtube-comments", id: VIDEO });
  expect(childRows).toEqual([]);
});
