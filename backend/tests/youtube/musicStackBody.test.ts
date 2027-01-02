// The bodies the real client sends must be the ones the AI engine's music routes accept: search {query, audience}, radio {video, audience}.
import { expect, test } from "bun:test";
import { createStackClient } from "@/lib/stack/client";

test("search and radio send the field names the engine reads", async () => {
  const sent: Array<[string, unknown]> = [];
  const client = createStackClient({ baseUrl: "http://127.0.0.1:9", fetch: (async (input, init) => { sent.push([String(input), JSON.parse(String(init?.body))]); return Response.json({ items: [] }); }) as typeof fetch });
  await client.youtubeMusicSearch!({ query: "garden", audience: "adult" });
  await client.youtubeMusicRadio!({ video_id: "aaaaaaaaaaa", audience: "child", continuation: "page-1" });
  expect(sent).toEqual([
    ["http://127.0.0.1:9/stack/v1/youtube/music/search", { query: "garden", audience: "adult" }],
    ["http://127.0.0.1:9/stack/v1/youtube/music/radio", { video: "aaaaaaaaaaa", audience: "child", continuation: "page-1" }],
  ]);
});
