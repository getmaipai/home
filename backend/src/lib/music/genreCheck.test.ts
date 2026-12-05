import { describe, expect, test } from "bun:test";
import { genreCheck, __setGenreScorerForTests } from "@/lib/music/genreCheck";

describe("restyle genre and tune check", () => {
  test("on genre, tempo and key kept", () => {
    const r = genreCheck({ style: "slow reggae with warm bass", bpm: 76, key: "A minor", srcBpm: 150, srcKey: "A minor" });
    expect(r.onGenre).toBe(true);
    expect(r.tempoKept).toBe(true); // half time of the source counts as the same pulse
    expect(r.keyKept).toBe(true);
    expect(r.line).toContain("same song, new sound");
  });
  test("off genre is said plainly", () => {
    const r = genreCheck({ style: "fast drum and bass", bpm: 90, key: "C major", srcBpm: 90, srcKey: "C major" });
    expect(r.onGenre).toBe(false);
    expect(r.line).toContain("not quite");
  });
  test("a lost tune is flagged", () => {
    const r = genreCheck({ style: "lofi", bpm: 80, key: "D major", srcBpm: 120, srcKey: "A minor" });
    expect(r.tempoKept).toBe(false);
    expect(r.keyKept).toBe(false);
    expect(r.score).toBeLessThan(0.5);
  });
  test("unknown style or missing numbers are not judged", () => {
    const r = genreCheck({ style: "something unusual", bpm: undefined, srcBpm: undefined });
    expect(r.onGenre).toBeNull();
    expect(r.score).toBeNull();
    expect(r.line).toContain("same song, new sound");
  });
  test("a fake scorer replaces the built-in one", () => {
    __setGenreScorerForTests(() => ({ onGenre: true, score: 1 }));
    expect(genreCheck({ style: "anything", bpm: 1 }).onGenre).toBe(true);
    __setGenreScorerForTests(null);
  });
});
