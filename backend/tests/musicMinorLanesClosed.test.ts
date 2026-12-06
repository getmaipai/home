// CONTENT-POLICY-04: the song lanes for a teen and a child are CLOSED again in the product (no test seam). An independent review blocked the opening
// (commit d1f9dd951) for three reasons that are still open: (1) there is no real-person hard-line check for children and teens (design note 18.7); only
// the rewriter prompt asks the model not to name a real person; (2) instrumental songs skip the sung-word check (sungCheck.ts, stack.ts), so vocals a
// model adds go unchecked; (3) MUSIC-GEN-15 makes the 4.2-clip bench rows a hard precondition and they were not run. Flip the constant and this test
// only when all three are built and run for real. The checklist pin stays so the list cannot shrink meanwhile.
import { afterEach, describe, expect, test } from "bun:test";
import { MINOR_SONG_CHECKS } from "@/lib/music/minorSong";
import { MINOR_SONG_LANES_OPEN, __setMinorSongLanesForTests, minorSongLanesOpen } from "@/lib/music/policy";

afterEach(() => __setMinorSongLanesForTests(null));

describe("the lanes stay closed until every check is built and benched", () => {
  test("the constant is false, and the checklist lists the edit, retry and adult-filter rules too", () => {
    __setMinorSongLanesForTests(null);
    expect(MINOR_SONG_LANES_OPEN).toBe(false);
    expect(minorSongLanesOpen()).toBe(false);
    expect(MINOR_SONG_CHECKS.length).toBeGreaterThanOrEqual(12);
    const list = MINOR_SONG_CHECKS.join("\n");
    for (const word of ["edits", "one retry", "adult", "allowance", "Quick", "cartoon", "rewritten", "as-sung", "turn offers"]) expect(list.toLowerCase()).toContain(word.toLowerCase());
  });
  test("the test seam can open the lanes inside bun test and is a no-op outside it", () => {
    __setMinorSongLanesForTests(true);
    expect(minorSongLanesOpen()).toBe(true);
    __setMinorSongLanesForTests(null);
    const was = process.env.NODE_ENV;
    process.env.NODE_ENV = "production";
    try { __setMinorSongLanesForTests(true); expect(minorSongLanesOpen()).toBe(false); } finally { process.env.NODE_ENV = was; }
  });
});
