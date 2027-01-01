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
