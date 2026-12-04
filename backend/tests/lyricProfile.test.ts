import { describe, expect, test } from "bun:test";
import { clicheHits, measureLyricProfile, rhymeTail, scoreDraft, syllables } from "../src/lib/music/lyricProfile";

describe("lyric profile helpers", () => {
  test("counts syllables with common spelling cases", () => {
    const words: [string, number][] = [
      ["cat", 1], ["table", 2], ["little", 2], ["fire", 2],
      ["quiet", 2], ["radio", 3], ["rain", 1], ["beautiful", 3],
      ["the", 1], ["rhythm", 2], ["make", 1], ["idea", 3],
    ];
    for (const [word, count] of words) expect(syllables(word)).toBe(count);
  });

  test("finds matching rhyme tails while keeping unrelated endings apart", () => {
    for (const [left, right] of [["night", "light"], ["fire", "wire"], ["rain", "chain"]] as const) {
      expect(rhymeTail(left)).toBe(rhymeTail(right));
    }
    expect(rhymeTail("night")).not.toBe(rhymeTail("nice"));
    expect(rhymeTail("live")).not.toBe(rhymeTail("five"));
  });

  test("measures a two-section lyric with an AABB verse", () => {
    const text = `[Verse]\nThe small cat crossed the lane\nA bright bird rode the rain\nWe set a cup beside the door\nThen heard the old clock roar\nThe green bus rolled away\nA red kite met the day\nThe lamp was warm and low\nThe river moved below\n[Chorus]\nHold the window wide\nLet the morning step inside\nKeep a steady hand\nWe will cross the sand\nTurn the paper page\nWalk beyond the cage\nTake the open road\nShare the light we hold`;
    const profile = measureLyricProfile(text);
    expect(profile.sections.verse!.scheme).toBe("AABB");
    expect(profile.sections.verse!.rhymeDensity).toBe(1);
    expect(profile.sections.chorus!.lines).toBe(8);
  });

  test("scores a rhymed draft above a draft without rhymes", () => {
    const reference = `[Verse]\nWe watch the silver rain\nIt taps along the train\nA paper boat can glide\nAcross the turning tide\n[Chorus]\nThe road is open wide\nWe walk the fields beside`;
    const rhymed = `[Verse]\nWe hear the window rain\nIt drums along the train\nA folded boat can glide\nAcross the evening tide\n[Chorus]\nThe road is open wide\nWe walk the fields beside`;
    const unrhymed = `[Verse]\nA window opens slowly\nThe garden holds a lantern\nA paper boat is waiting\nThe evening gathers softly\n[Chorus]\nThe road has room for walking\nThe fields are full of clover`;
    expect(scoreDraft(rhymed, [measureLyricProfile(reference)]).parts.rhyme)
      .toBeGreaterThan(scoreDraft(unrhymed, [measureLyricProfile(reference)]).parts.rhyme);
  });

  test("measures repeated chorus line sets", () => {
    const same = `[Chorus 1]\nCarry the lantern\nAcross the open field\n[Verse]\nA quiet path bends\n[Chorus 2]\nCarry the lantern\nAcross the open field`;
    const different = `[Chorus 1]\nCarry the lantern\nAcross the open field\n[Verse]\nA quiet path bends\n[Chorus 2]\nOpen the window\nLet the cool air in`;
    expect(measureLyricProfile(same).hookRepeat).toBe(1);
    expect(measureLyricProfile(different).hookRepeat).toBeLessThan(1);
  });

  test("counts cliches per hundred words", () => {
    const text = `fire ${Array.from({ length: 99 }, (_, i) => `word${i}`).join(" ")}`;
    expect(clicheHits(text)).toBe(1);
  });

  test("scores a draft as identical to its single profile", () => {
    const text = `[Verse]\nA blue cup rests by the door\nA warm lamp shines on the floor\n[Chorus]\nWe carry the morning light\nAnd turn the page tonight`;
    const result = scoreDraft(text, [measureLyricProfile(text)]);
    expect(result.overall).toBeCloseTo(1, 3);
    expect(result.perReference).toEqual([1]);
  });

  test("returns finite zeroes for empty text", () => {
    const profile = measureLyricProfile("");
    const result = scoreDraft("", []);
    expect(profile.lineCount).toBe(0);
    expect(profile.wordsPerLine).toBe(0);
    expect(profile.hookRepeat).toBe(0);
    expect(result.overall).toBe(0);
    expect(Object.values(result.parts).every(Number.isFinite)).toBe(true);
    expect(Object.values(result.parts).every((value) => value === 0)).toBe(true);
  });
});
