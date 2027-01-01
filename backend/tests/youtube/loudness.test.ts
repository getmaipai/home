import { expect, test } from "bun:test";
import { youtubePlayerGain } from "@/lib/media/youtubeLoudness";

test("reader loudness gives an attenuation-only gain", () => {
  expect(youtubePlayerGain(0)).toBe(1);
  expect(youtubePlayerGain(6)).toBeCloseTo(10 ** (-6 / 20));
  expect(youtubePlayerGain(-6)).toBe(1);
  expect(youtubePlayerGain(null)).toBe(1);
  expect(youtubePlayerGain(Number.NaN)).toBe(1);
});
