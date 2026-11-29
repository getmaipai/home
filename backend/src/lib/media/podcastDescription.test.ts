import { expect, test } from "bun:test";
import { episodeNumberOf, splitEpisodeDescription } from "./podcastDescription";

test("the show's links and promotions after the episode's own text go to more", () => {
  const notes = "Joey King stars in Wish Upon, a movie with a magic music box. Live from LA, the hosts talk about it.\n\n• VOTE FOR THIS YEAR'S AWARDS HERE!\n• Go to example.com for live show tix, merch, FAQs, and more\n• Leave us a voicemail at speakpipe.com/show\n• Join our Discord at discord.gg/show";
  const out = splitEpisodeDescription(notes);
  expect(out.main).toBe("Joey King stars in Wish Upon, a movie with a magic music box. Live from LA, the hosts talk about it.");
  expect(out.more.startsWith("• VOTE")).toBe(true);
  expect(out.more).toContain("discord.gg/show");
});

test("notes with no promotions stay whole, and a lone link in the middle does not cut the text", () => {
  expect(splitEpisodeDescription("A plain summary.\nIt has two lines.")).toEqual({ main: "A plain summary.\nIt has two lines.", more: "" });
  const mid = "Intro line.\nRead the article at example.com/story first.\nThen we talk about it for an hour and cover a lot of ground in the second half of the show.";
  expect(splitEpisodeDescription(mid).more).toBe("");
  expect(splitEpisodeDescription(null)).toEqual({ main: "", more: "" });
});

test("when every line is a promotion the notes are kept whole", () => {
  const all = "Follow us on Instagram\nBuy merch at example.com";
  expect(splitEpisodeDescription(all)).toEqual({ main: "Follow us on Instagram", more: "Buy merch at example.com" });
});

test("the episode number comes from the feed, the title or the notes", () => {
  expect(episodeNumberOf({ episode: 12, title: "x" }, "")).toBe(12);
  expect(episodeNumberOf({ episode: null, title: "Wish Upon" }, "A movie. (Ep. #303 Originally Released 10/13/2022)")).toBe(303);
  expect(episodeNumberOf({ title: "Episode 45: Hello" }, "")).toBe(45);
  expect(episodeNumberOf({ title: "No number here" }, "Nothing")).toBeNull();
});
