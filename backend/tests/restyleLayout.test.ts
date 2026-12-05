import { describe, expect, test } from "bun:test";
import { layoutRestyleLines } from "../src/lib/music/restyleLayout";
import type { TimedLine } from "../src/lib/media/lyricsLookup";

describe("layoutRestyleLines", () => {
  test("marks repeated three-line blocks as chorus with stable phrase breaks", () => {
    const lines: TimedLine[] = [
      { t: 0, line: "Small clouds drift" }, { t: 1, line: "Past the hill" }, { t: 2, line: "We walk home" },
      { t: 5, line: "Paper lanterns glow" }, { t: 6, line: "Warm windows shine" }, { t: 7, line: "The evening hums" },
      { t: 10, line: "Small clouds drift" }, { t: 11, line: "Past the hill" }, { t: 12, line: "We walk home" },
      { t: 15, line: "Footsteps grow soft" }, { t: 16, line: "Stars appear" }, { t: 17, line: "Night settles in" },
    ];
    const out = layoutRestyleLines(lines);
    expect(out.lyrics.match(/\[chorus\]/g)).toHaveLength(2);
    expect(out.lyrics.match(/Small clouds drift\nPast the hill\nWe walk home/g)).toHaveLength(2);
    expect(out.lyrics.match(/\[(?:verse|outro)\]/g)).toHaveLength(2);
    expect(out.sections).toBe(4);
  });

  test("keeps pauses and merges short adjacent lines when timing permits", () => {
    const paused = layoutRestyleLines([{ t: 0, line: "Soft rain falls" }, { t: 3, line: "The lamps glow" }]);
    expect(paused.lyrics).toContain("Soft rain falls\nThe lamps glow");
    const close = layoutRestyleLines([{ t: 0, line: "Soft rain" }, { t: 0.3, line: "falls slowly" }]);
    expect(close.lyrics).toContain("Soft rain falls slowly");
  });

  test("inserts an instrumental break after a chorus only for a long gap", () => {
    const repeat = [{ line: "Bright lights rise" }, { line: "We sing tonight" }, { line: "Bright lights rise" }, { line: "We sing tonight" }];
    const four = layoutRestyleLines([{ t: 0, line: "Bright lights rise" }, { t: 2, line: "We sing tonight" }, { t: 4, line: "Bright lights rise" }, { t: 6, line: "We sing tonight" }, { t: 12, line: "A quiet road" }]);
    expect(four.lyrics.match(/\[inst\]/g)).toHaveLength(1);
    const one = layoutRestyleLines([{ t: 0, line: "Bright lights rise" }, { t: 2, line: "We sing tonight" }, { t: 4, line: "Bright lights rise" }, { t: 6, line: "We sing tonight" }, { t: 9, line: "A quiet road" }]);
    expect(one.instBreaks).toBe(0);
    expect(layoutRestyleLines([{ t: 0, line: "Bright lights rise" }, { t: 2, line: "We sing tonight" }, { t: 4, line: "Bright lights rise" }, { t: 6, line: "We sing tonight" }, { t: 12, line: "A quiet road" }], { breakAfterChorus: false }).instBreaks).toBe(0);
    expect(repeat).toHaveLength(4);
  });

  test("bar style gives repeated hooks their own line and splits comma phrases", () => {
    const out = layoutRestyleLines([
      { t: 0, line: "We keep the light" }, { t: 2, line: "We keep the light" },
      { t: 4, line: "Under the silver morning, over the quiet water" },
    ], { style: "bar", maxSyllables: 6 });
    expect(out.lyrics).toContain("We keep the light");
    expect(out.lyrics).toContain("Under the silver morning,\nover the quiet water");
  });

  test("cuts whole trailing sections to the character limit and retains outro tag", () => {
    const lines: TimedLine[] = [];
    for (let i = 0; i < 130; i++) lines.push({ t: i * 3, line: `Long line ${i} with many gentle words that fill this section` });
    const out = layoutRestyleLines(lines, { durationS: 400, maxSyllables: 10 });
    expect(out.lyrics.length).toBeLessThanOrEqual(4000);
    expect(out.lyrics.endsWith("[outro]")).toBe(true);
  });

  test("returns the empty layout for empty input", () => {
    expect(layoutRestyleLines([])).toEqual({ lyrics: "", sections: 0, lines: 0, instBreaks: 0 });
  });
});
