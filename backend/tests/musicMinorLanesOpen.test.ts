// CONTENT-POLICY-04: the song lanes for a teen and a child are open in the product (no test seam), and the checklist that justifies it is pinned.
import { afterEach, describe, expect, test } from "bun:test";
import { MINOR_SONG_CHECKS } from "@/lib/music/minorSong";
import { MINOR_SONG_LANES_OPEN, __setMinorSongLanesForTests, minorSongLanesOpen } from "@/lib/music/policy";

afterEach(() => __setMinorSongLanesForTests(null));

describe("the lanes are open only with every check in place", () => {
  test("the constant is true, and the checklist lists the edit, retry and adult-filter rules too", () => {
    __setMinorSongLanesForTests(null);
    expect(MINOR_SONG_LANES_OPEN).toBe(true);
    expect(minorSongLanesOpen()).toBe(true);
    expect(MINOR_SONG_CHECKS.length).toBeGreaterThanOrEqual(12);
    const list = MINOR_SONG_CHECKS.join("\n");
    for (const word of ["edits", "one retry", "adult", "allowance", "Quick", "cartoon", "rewritten", "as-sung", "turn offers"]) expect(list.toLowerCase()).toContain(word.toLowerCase());
  });
  test("the test seam can close the lanes inside bun test and is a no-op outside it", () => {
    __setMinorSongLanesForTests(false);
    expect(minorSongLanesOpen()).toBe(false);
    __setMinorSongLanesForTests(null);
    const was = process.env.NODE_ENV;
    process.env.NODE_ENV = "production";
    try { __setMinorSongLanesForTests(false); expect(minorSongLanesOpen()).toBe(true); } finally { process.env.NODE_ENV = was; }
  });
});
