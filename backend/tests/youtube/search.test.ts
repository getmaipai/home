import { setHouseholdSettingValue } from "@/lib/settings";
// YT-SEARCH-01: search, channel and playlist rows from a fake Stack.
import { beforeEach, describe, expect, test } from "bun:test";
import { resetDb } from "../reset-db";
import { __setStackClientForTests } from "@/lib/stackEngine";
import { CHANNEL_ID, VIDEO, enable, fakeStack, household, items, rows } from "./browseFixtures";

beforeEach(() => { resetDb(); __setStackClientForTests(null); });

test("an adult gets rows with Home picture addresses, and nothing else", async () => {
  const { owner } = await household(); enable(); const asked = fakeStack();
  const found = await rows(owner, { scope: "youtube-search", q: "gardens", filter: "all" });
  expect(found.map((row) => row.page)).toEqual(["youtube-watch", "youtube-watch", "youtube-channel"]);
  expect(found[0]!.thumbnail).toBe(`/api/media/youtube/thumb/${VIDEO}`);
  expect(JSON.stringify(found)).not.toContain("ytimg");
  expect(asked[0]!.body).toMatchObject({ query: "gardens", safe: "off", audience: "adult" });
});

test("channel and playlist pages list their videos", async () => {
  const { owner } = await household(); enable(); fakeStack();
  expect((await rows(owner, { scope: "youtube-channel", id: CHANNEL_ID, filter: "videos" })).length).toBeGreaterThan(0);
  expect((await rows(owner, { scope: "youtube-playlist", id: "PLfixture" })).length).toBeGreaterThan(0);
});

test("a child sees only approved rows, through a strict search", async () => {
  const { child } = await household(); enable(); const asked = fakeStack();
  expect(await rows(child.client, { scope: "youtube-search", q: "gardens" })).toEqual([]);
  expect(await rows(child.client, { scope: "youtube-channel", id: CHANNEL_ID })).toEqual([]);
  expect(asked[0]!.body).toMatchObject({ safe: "strict", audience: "child" });
});

test("the picture route refuses a child and serves an adult from the Stack", async () => {
  const { owner, child } = await household(); enable(); const asked = fakeStack();
  await rows(owner, { scope: "youtube-search", q: "gardens" });
  expect((await child.client.get(`/api/media/youtube/thumb/${VIDEO}`)).status).toBe(404);
  expect((await child.client.get(`/api/media/channel-art/${CHANNEL_ID}`)).status).toBe(404);
  expect(asked.filter((a) => a.route === "image")).toHaveLength(0);
  expect((await owner.get(`/api/media/youtube/thumb/${VIDEO}`)).status).toBe(200);
  expect((await owner.get(`/api/media/channel-art/${CHANNEL_ID}`)).status).toBe(200);
});

test("with YouTube off nothing is asked", async () => {
  const { owner } = await household(); const asked = fakeStack();
  setHouseholdSettingValue("youtube.enabled", false);
  expect(await rows(owner, { scope: "youtube-search", q: "gardens" })).toEqual([]);
  expect(asked).toEqual([]);
});

test("a Stack without the route answers one plain line", async () => {
  const { owner } = await household(); enable();
  __setStackClientForTests({ youtubeSearch: async () => { throw new Error("404"); } } as never);
  expect((await rows(owner, { scope: "youtube-search", q: "gardens" }))[0]!.title).toContain("Update the AI engine");
});

test("with no AI engine set up the page still answers, and rows from stored data stay empty", async () => {
  const { owner } = await household(); enable();
  expect(await rows(owner, { scope: "youtube-continue" })).toEqual([]);
  expect((await rows(owner, { scope: "youtube-links" })).length).toBe(1);
  expect((await rows(owner, { scope: "youtube-search", q: "gardens" }))[0]!.title).toContain("Update the AI engine");
});

test("the next page is asked for with the token the last row carried, and a token from elsewhere is never sent on", async () => {
  const { owner } = await household(); enable(); const asked: Array<Record<string, unknown>> = [];
  __setStackClientForTests({ youtubeSearch: async (body: Record<string, unknown>) => { asked.push(body); return { items, continuation: body.continuation ? undefined : "next-1" }; } } as never);
  const first = await rows(owner, { scope: "youtube-search", q: "gardens", limit: 10 });
  expect(first.at(-1)!.cursor).toBe("next-1");
  const second = await rows(owner, { scope: "youtube-search", q: "gardens", limit: 10, after: "next-1" });
  expect(second.at(-1)!.cursor).toBe("");
  expect(asked[1]).toMatchObject({ continuation: "next-1", query: "gardens" });
  expect(await rows(owner, { scope: "youtube-search", q: "gardens", after: "made-up" })).toEqual([]);
  expect(await rows(owner, { scope: "youtube-search", q: "other words", after: "next-1" })).toEqual([]);
  expect(asked).toHaveLength(2);
});
