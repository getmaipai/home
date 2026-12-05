import { expect, test } from "bun:test";
import { betterTake, needsRetake, wordsHeardShare, wordsOf } from "@/lib/music/lyricMatch";

test("scores identical, partial, empty, and instrumental lyrics", () => {
  expect(wordsHeardShare("bright morning finds the quiet river", "bright morning finds the quiet river")).toBe(1);
  expect(wordsHeardShare("bright morning finds the quiet river", "bright morning finds")).toBeCloseTo(0.5);
  expect(wordsHeardShare("bright morning", "")).toBe(0);
  expect(wordsHeardShare("[Instrumental]", "")).toBe(1);
});

test("removes section tags and punctuation", () => {
  expect(wordsOf("[Verse]\nHello, world!")).toEqual(["hello", "world"]);
  expect(wordsHeardShare("[Verse]\nHello, world!", "hello world")).toBe(1);
});

test("allows one-letter slips only in words of five or more letters", () => {
  expect(wordsHeardShare("remember", "remembar")).toBe(1);
  expect(wordsHeardShare("the", "she")).toBe(0);
});

test("preserves word order in the subsequence score", () => {
  expect(wordsHeardShare("amber birds cross the open field before sunrise", "sunrise before field open the cross birds amber")).toBeLessThan(0.5);
});

test("selects the better take and flags low scores", () => {
  expect(betterTake({ id: "a", heard: 0.4 }, { id: "b", heard: 0.6 })).toBe("b");
  expect(betterTake({ id: "a", heard: 0.6 }, { id: "b", heard: 0.6 })).toBe("a");
  expect(needsRetake(0.49)).toBe(true);
  expect(needsRetake(0.5)).toBe(false);
});

test("bounds large inputs without throwing", () => {
  const many = Array.from({ length: 1000 }, (_, i) => `word${i}`).join(" ");
  expect(() => wordsHeardShare(many, many)).not.toThrow();
  expect(wordsHeardShare(many, many)).toBe(1);
});
