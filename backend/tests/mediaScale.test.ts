// MEDIA-SCALE-01: full-text search and keyset pages over media items of any kind, through the person's own gated item query.
import { beforeEach, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { mediaItems, mediaSources, people } from "@/db/schema";
import { pageItems, searchItemIds, ftsQueryFor, wordsOf } from "@/lib/media/scale";
import { TestClient } from "./client";
import { resetDb } from "./reset-db";
import { stampSeededMedia } from "./support/stampSeeded";

beforeEach(() => resetDb());

async function adult() {
  const owner = new TestClient();
  expect((await owner.post("/api/auth/setup", { displayName: "atlas", secret: "correcthorse" })).status).toBe(201);
  const me = db.select().from(people).all()[0]!;
  const now = new Date().toISOString();
  db.insert(mediaSources).values({ id: "msrc-feed00000001", kind: "feed", scope: "household", ownerPersonId: null, label: "Long Show", rootPath: null, rootKinds: '["podcast_episode"]', url: "https://example.com/feed.xml", visibleTo: JSON.stringify("household"), createdAt: now, hlc: "1:0:aaaaaa", provenance: "test" }).run();
  return me;
}
function episode(n: number, title: string, published: string, over: Record<string, unknown> = {}) {
  const now = new Date().toISOString();
  db.insert(mediaItems).values({ id: `media-ep${String(n).padStart(8, "0")}`, sourceId: "msrc-feed00000001", kind: "podcast_episode", title, description: "notes", artist: "Long Show", locUrl: `https://example.com/${n}.mp3`, mediaType: "audio/mpeg", playable: "unknown", size: 1, bandOk: "adult", advisoryExplicit: false, external: JSON.stringify({ extractor: "feed", id: `g${n}`, url: null, channel_id: null, channel_name: null, published_at: published }), addedAt: now, createdAt: now, hlc: "1:0:aaaaaa", provenance: "test", ...over }).run();
}

test("words are folded and every one is quoted and open-ended; nothing typed is syntax", () => {
  expect(wordsOf("Wish Upon LIVE! (Café)")).toEqual(["wish", "upon", "live", "cafe"]);
  expect(ftsQueryFor('wish" OR *')).toBe('"wish"* "or"*');
  expect(ftsQueryFor("   !!! ")).toBeNull();
});

test("search finds items by every word from its start, title hits first, and follows edits", async () => {
  await adult();
  episode(1, "Wish Upon LIVE! (Classic)", "2024-01-01T00:00:00Z");
  episode(2, "Easy Rider", "2024-02-01T00:00:00Z", { description: "they wish upon a star" });
  episode(3, "Unrelated", "2024-03-01T00:00:00Z");
  expect(searchItemIds("wish upon")).toEqual(["media-ep00000001", "media-ep00000002"]);
  expect(searchItemIds("wis up liv")).toEqual(["media-ep00000001"]);
  expect(searchItemIds("long show").length).toBe(3);
  db.update(mediaItems).set({ title: "Renamed thing" }).where(eq(mediaItems.id, "media-ep00000003")).run();
  expect(searchItemIds("renamed")).toEqual(["media-ep00000003"]);
  expect(searchItemIds("unrelated")).toEqual([]);
  db.delete(mediaItems).where(eq(mediaItems.id, "media-ep00000003")).run();
  expect(searchItemIds("renamed")).toEqual([]);
});

test("pages walk the list by position in both directions with no repeats, and the last page has no cursor", async () => {
  const me = await adult();
  for (let n = 1; n <= 25; n++) episode(n, `Episode ${n}`, new Date(Date.UTC(2020, 0, n)).toISOString());
  stampSeededMedia();
  const where = eq(mediaItems.sourceId, "msrc-feed00000001");
  const seen: string[] = [];
  let after: string | null = null;
  for (let page = 0; page < 5; page++) {
    const got = pageItems(me, "podcasts", { where, sort: "newest", limit: 10, after });
    seen.push(...got.items.map((item) => item.title));
    after = got.next;
    if (!after) break;
  }
  expect(seen).toHaveLength(25);
  expect(new Set(seen).size).toBe(25);
  expect(seen[0]).toBe("Episode 25");
  expect(seen.at(-1)).toBe("Episode 1");
  const oldest = pageItems(me, "podcasts", { where, sort: "oldest", limit: 3 });
  expect(oldest.items.map((item) => item.title)).toEqual(["Episode 1", "Episode 2", "Episode 3"]);
  expect(oldest.next).not.toBeNull();
  // An episode added in the middle while someone scrolls neither repeats nor skips a later one.
  const first = pageItems(me, "podcasts", { where, sort: "newest", limit: 5 });
  episode(99, "Late arrival", "2020-01-12T12:00:00Z");
  stampSeededMedia();
  const second = pageItems(me, "podcasts", { where, sort: "newest", limit: 5, after: first.next });
  expect(second.items.map((item) => item.title)).toEqual(["Episode 20", "Episode 19", "Episode 18", "Episode 17", "Episode 16"]);
});

test("the show page asks for pages by position: Latest and Oldest page, Top answers whole, and the pages join up with no repeat", async () => {
  const owner = new TestClient();
  expect((await owner.post("/api/auth/setup", { displayName: "atlas", secret: "correcthorse" })).status).toBe(201);
  const now = new Date().toISOString();
  db.insert(mediaSources).values({ id: "msrc-feed00000001", kind: "feed", scope: "household", ownerPersonId: null, label: "Long Show", rootPath: null, rootKinds: '["podcast_episode"]', url: "https://example.com/feed.xml", visibleTo: JSON.stringify("household"), createdAt: now, hlc: "1:0:aaaaaa", provenance: "test" }).run();
  for (let n = 1; n <= 23; n++) episode(n, `Episode ${n}`, new Date(Date.UTC(2020, 0, n)).toISOString());
  stampSeededMedia();
  const ask = async (extra: Record<string, unknown>) => (await (await owner.post("/api/plugins/podcasts/data/directory", { scope: "show-episodes", id: "msrc-feed00000001", ...extra })).json()) as Array<{ title: string; cursor?: string; year?: string }>;
  const titles: string[] = [];
  let after: string | undefined;
  for (let guard = 0; guard < 5; guard++) {
    const page = await ask({ sort: "latest", limit: 10, ...(after ? { after } : {}) });
    titles.push(...page.map((row) => row.title));
    if (page.length < 10) break;
    after = page.at(-1)!.cursor;
    expect(after).toBeTruthy();
  }
  expect(titles).toHaveLength(23);
  expect(new Set(titles).size).toBe(23);
  expect(titles[0]).toBe("Episode 23");
  expect(titles.at(-1)).toBe("Episode 1");
  const oldest = await ask({ sort: "oldest", limit: 5 });
  expect(oldest.map((row) => row.title)).toEqual(["Episode 1", "Episode 2", "Episode 3", "Episode 4", "Episode 5"]);
  expect(oldest[0]!.year).toBe("2020");
  // Top has no date order to page by: the whole list comes back with no cursors, so the list stops asking.
  const top = await ask({ sort: "top", limit: 10 });
  expect(top).toHaveLength(23);
  expect(top.every((row) => row.cursor === undefined)).toBe(true);
});
