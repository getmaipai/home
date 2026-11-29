// SEARCH-REMOTE-01: Search also asks Apple's episode search, keeps only episodes with a feed address, and caches the answer.
import { beforeEach, expect, test } from "bun:test";
import { __resetDirectoryForTests, searchEpisodesDirectory } from "@/lib/media/podcastDirectory";

beforeEach(() => __resetDirectoryForTests());

const answer = { results: [
  { trackName: "Wish Upon LIVE!", collectionName: "How Did This Get Made?", feedUrl: "http://feeds.example.com/hdtgm.xml", releaseDate: "2024-01-02T00:00:00Z", artworkUrl600: "http://img.example.com/a.jpg", description: "A movie." },
  { trackName: "No feed", collectionName: "Hidden", releaseDate: "2024-01-02T00:00:00Z" },
] };

test("episode results keep the feed address (made https), drop rows without one, and are cached", async () => {
  const urls: string[] = [];
  const fetcher = (async (url: string) => { urls.push(url); return new Response(JSON.stringify(answer), { status: 200 }); }) as unknown as typeof fetch;
  const first = await searchEpisodesDirectory("wish upon", { fetch: fetcher, nowMs: () => 1_000 });
  expect(first).toMatchObject({ ok: true });
  if (!first.ok) return;
  expect(first.episodes).toHaveLength(1);
  expect(first.episodes[0]).toMatchObject({ title: "Wish Upon LIVE!", show: "How Did This Get Made?", feed_url: "https://feeds.example.com/hdtgm.xml", art: "https://img.example.com/a.jpg" });
  expect(urls[0]).toContain("entity=podcastEpisode");
  await searchEpisodesDirectory("WISH UPON", { fetch: fetcher, nowMs: () => 2_000 });
  expect(urls).toHaveLength(1);
});

test("a failed answer is not ok, and one word is too short to ask", async () => {
  const failing = (async () => new Response("no", { status: 500 })) as unknown as typeof fetch;
  expect(await searchEpisodesDirectory("wish upon", { fetch: failing, nowMs: () => 1_000 })).toEqual({ ok: false });
  expect(await searchEpisodesDirectory("a")).toEqual({ ok: true, episodes: [] });
});
