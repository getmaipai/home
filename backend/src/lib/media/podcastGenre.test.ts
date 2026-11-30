import { expect, test } from "bun:test";
import { genreOfCategories, parsePodcastFeed } from "./podcasts";

test("a show's category comes from the feed's itunes:category, in the directory's spelling", () => {
  const feed = `<?xml version="1.0"?><rss version="2.0" xmlns:itunes="http://www.itunes.com/dtds/podcast-1.0.dtd"><channel><title>Show</title><itunes:category text="Comedy"><itunes:category text="Comedy Interviews"/></itunes:category><item><title>a</title><enclosure url="https://example.com/a.mp3" type="audio/mpeg" length="1"/><guid>a</guid></item></channel></rss>`;
  expect(parsePodcastFeed(feed, Date.now()).genre).toBe("Comedy");
  expect(genreOfCategories([{ text: "tv &amp; film" }])).toBeNull();
  expect(genreOfCategories([{ text: "Made Up", categories: [{ text: "TV & Film" }] }])).toBe("TV & Film");
  expect(genreOfCategories(undefined)).toBeNull();
});
