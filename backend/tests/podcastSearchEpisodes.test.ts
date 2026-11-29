// SEARCH-EP-01: Search finds episodes of followed shows by every typed word, ignoring punctuation and accents, best match first.
import { expect, test } from "bun:test";
import { searchStoredEpisodes, searchTokens } from "@/routes/podcastApp";

const ep = (title: string, over: Record<string, unknown> = {}) => ({ title, description: "", artist: "How Did This Get Made?", subtitle: null, external: { published_at: "2026-01-01T00:00:00Z" }, added_at: "2026-01-01T00:00:00Z", ...over });

test("words are folded: punctuation, case and accents do not matter", () => {
  expect(searchTokens("Wish Upon LIVE! (Classic)")).toEqual(["wish", "upon", "live", "classic"]);
  expect(searchTokens("Café  déjà-vu")).toEqual(["cafe", "deja", "vu"]);
});

test("an episode matches when every word is in its title, show or notes; title matches come first, then newer", () => {
  const items = [
    ep("Wish Upon LIVE! (Classic)"),
    ep("Easy Rider 2", { description: "they wish upon a star" }),
    ep("Wish Upon (the movie)", { external: { published_at: "2026-06-01T00:00:00Z" } }),
    ep("Unrelated"),
  ];
  expect(searchStoredEpisodes(items, "wish upon live").map((i) => i.title)).toEqual(["Wish Upon LIVE! (Classic)"]);
  expect(searchStoredEpisodes(items, "wish upon").map((i) => i.title)).toEqual(["Wish Upon (the movie)", "Wish Upon LIVE! (Classic)", "Easy Rider 2"]);
  expect(searchStoredEpisodes(items, "how did this").length).toBe(4);
  expect(searchStoredEpisodes(items, "   ")).toEqual([]);
  expect(searchStoredEpisodes(items, "zzzz")).toEqual([]);
});
