import { beforeEach, expect, test } from "bun:test";
import { resetDb } from "../../reset-db";
import { __setStackClientForTests } from "@/lib/stackEngine";
import { VIDEO, enable, household, rows } from "../browseFixtures";

beforeEach(() => { resetDb(); __setStackClientForTests(null); });

const channel = "UCbramble0000000000000aa";
let reads = 0;
const stack = () => __setStackClientForTests({
  youtubeSearch: async () => ({ items: [{ id: VIDEO, type: "video", title: "Garden", author: "Maker" }] }),
  youtubeComments: async () => { reads++; return { items: [{ id: "c1", type: "comment", text: "Lovely beds", author: "Nova", channel_id: channel, total_count: 7 }] }; },
} as never);

test("comments show the author's picture from the hub and a total count, from one read", async () => {
  reads = 0;
  const { owner } = await household(); enable(); stack();
  await rows(owner, { scope: "youtube-search", q: "garden" });
  const [list, count] = await Promise.all([rows(owner, { scope: "youtube-comments", id: VIDEO }), rows(owner, { scope: "youtube-comment-count", id: VIDEO })]);
  expect(list[0]).toMatchObject({ avatar: `/api/media/channel-art/${channel}` });
  expect(count).toEqual([{ id: "count", title: "7 comments" }]);
  expect(reads).toBe(1);
});

test("a child gets no comment count", async () => {
  const { owner, child } = await household(); enable(); stack();
  await rows(owner, { scope: "youtube-search", q: "garden" });
  expect(await rows(child.client, { scope: "youtube-comment-count", id: VIDEO })).toEqual([]);
});
