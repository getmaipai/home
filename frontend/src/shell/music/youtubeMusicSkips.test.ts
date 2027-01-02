import { expect, test } from "bun:test";
import { skipAtTime } from "./youtubeMusicSkips";

test("a range is sought once when playback enters it", () => {
  const done = new Set<number>(), ranges = [{ start_sec: 12, end_sec: 18 }, { start_sec: 40, end_sec: 45 }];
  expect(skipAtTime(12, ranges, done)).toBe(18);
  expect(skipAtTime(14, ranges, done)).toBeNull();
  expect(skipAtTime(41, ranges, done)).toBe(45);
});
