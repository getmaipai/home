// SEARCH-SAME-01: the header search and the Search page ask the same questions and open the same places.
import { expect, test } from "bun:test";
import { categoryHref, episodeHref, searchParams, showHref } from "./podcastSearchData";

test("both ask the three shelves the same way", () => {
  expect(searchParams("wish", "episodes")).toEqual({ q: "wish", query: "wish", scope: "search", shelf: "episodes" });
  expect(searchParams("wish", "shows").shelf).toBe("shows");
  expect(searchParams("wish", "categories").shelf).toBe("categories");
});

test("a result opens its own page; a remote episode opens its show", () => {
  expect(episodeHref({ id: "media-1", title: "Wish Upon" })).toBe("/apps/podcasts/episode?id=media-1");
  expect(episodeHref({ id: "remote:https://f.example/x.xml", title: "Wish Upon", remote: true, feed_url: "https://f.example/x.xml" })).toBe("/apps/podcasts/show?id=https%3A%2F%2Ff.example%2Fx.xml");
  expect(showHref({ id: "1", title: "A Show", feed_url: "https://f.example/a.xml" })).toBe("/apps/podcasts/show?id=https%3A%2F%2Ff.example%2Fa.xml");
  expect(showHref({ id: "msrc-1", title: "Mine" })).toBe("/apps/podcasts/show?id=msrc-1");
  expect(categoryHref({ id: "1303", title: "TV & Film" })).toBe("/apps/podcasts/search?genre=1303&category=TV%20%26%20Film");
});
