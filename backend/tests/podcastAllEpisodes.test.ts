// ALL-EPISODES-01: a show's whole back catalogue is kept (a show with 700 episodes shows all 700, oldest too), not just the newest 200.
import { expect, test } from "bun:test";
import { parsePodcastFeed } from "@/lib/media/podcasts";

const feed = (count: number) => `<?xml version="1.0"?><rss version="2.0" xmlns:itunes="http://www.itunes.com/dtds/podcast-1.0.dtd"><channel><title>Long Show</title><description>d</description>${
  Array.from({ length: count }, (_, i) => `<item><title>Episode ${count - i}</title><guid>g-${count - i}</guid><pubDate>${new Date(Date.UTC(2013, 0, 1) + (count - i) * 7 * 86400000).toUTCString()}</pubDate><enclosure url="https://example.com/${count - i}.mp3" type="audio/mpeg" length="1000"/></item>`).join("")
}</channel></rss>`;

test("a feed of 700 episodes keeps all of them, including the oldest", () => {
  const show = parsePodcastFeed(feed(700), Date.UTC(2026, 10, 28));
  expect(show.episodes.length).toBe(700);
  expect(show.episodes.at(-1)!.title).toBe("Episode 1");
  expect(show.episodes.at(-1)!.publishedAt?.slice(0, 4)).toBe("2013");
});
