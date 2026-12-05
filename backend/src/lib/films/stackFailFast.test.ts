import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { __pollFilmJobForTests, __setFilmPollTimingForTests, __setFilmStackReachableForTests } from "./engines";
import { VIDEO_STACK_UNREACHABLE_LINE } from "@/lib/videos/tool";

beforeEach(() => {
  __setFilmPollTimingForTests({ intervalMs: 0, unreachableIntervalMs: 0 });
  __setFilmStackReachableForTests(async () => false);
});
afterEach(() => {
  __setFilmPollTimingForTests(null);
  __setFilmStackReachableForTests(null);
});

describe("film Stack fail-fast polling", () => {
  test("three consecutive unreachable polls fail with the plain line in under two seconds", async () => {
    const start = performance.now();
    await expect(__pollFilmJobForTests(() => null, new AbortController().signal, 25 * 60_000, () => null)).rejects.toThrow(VIDEO_STACK_UNREACHABLE_LINE);
    expect(performance.now() - start).toBeLessThan(2_000);
  });
  test("a reachable Stack keeps ordinary job polling unchanged", async () => {
    __setFilmStackReachableForTests(async () => true);
    const start = performance.now();
    const job = await __pollFilmJobForTests(() => ({ state: "done" }), new AbortController().signal, 25 * 60_000, () => null);
    expect(job).toEqual({ state: "done" });
    expect(performance.now() - start).toBeLessThan(2_000);
  });
});
