// Note 18.7, third review round: the capability probe must fail closed for a minor. The adult path keeps the last ready status for five minutes when a read fails
// (a busy Stack must not take the song tool away); a minor's song depends on the Stack really having the sung-word check, so after a Stack rollback a stale
// "ready" must never be served: a status older than 30 seconds is read again, and a failed read is "not ready".
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { MINOR_STATUS_MAX_AGE_MS, __setMusicClockForTests, __setMusicProbeForTests, __setMusicStatusForTests, dropMusicStatusCache, minorStatusIfFresh, musicEngineReadyForMinor, musicEngineStatus, musicEngineStatusForMinor, readyMusicStatusForTests } from "@/lib/music/ready";

let now = 1_000_000;
let probes = 0;
let answer: ReturnType<typeof readyMusicStatusForTests> | null = null;
beforeEach(() => {
  __setMusicStatusForTests(undefined); dropMusicStatusCache(); now = 1_000_000; probes = 0;
  answer = readyMusicStatusForTests({ transcribe: { available: true, instrumental: true } });
  __setMusicClockForTests(() => now);
  __setMusicProbeForTests(async () => { probes += 1; return answer; });
});
afterEach(() => { __setMusicClockForTests(null); __setMusicProbeForTests(null); dropMusicStatusCache(); __setMusicStatusForTests(undefined); });

describe("a minor's capability status is never stale", () => {
  test("the limit is thirty seconds, and a remembered read is fresh only inside it (a remembered failed read is fresh too: it stays 'not ready')", () => {
    expect(MINOR_STATUS_MAX_AGE_MS).toBe(30_000);
    const ready = readyMusicStatusForTests();
    expect(minorStatusIfFresh({ at: 1000, status: ready }, 1000 + 29_999)).toEqual({ fresh: true, status: ready });
    expect(minorStatusIfFresh({ at: 1000, status: ready }, 1000 + 30_000)).toEqual({ fresh: true, status: ready });
    expect(minorStatusIfFresh({ at: 1000, status: ready }, 1000 + 30_001)).toEqual({ fresh: false });
    expect(minorStatusIfFresh({ at: 1000, status: null }, 1000 + 5_000)).toEqual({ fresh: true, status: null });
    expect(minorStatusIfFresh(null, 1000)).toEqual({ fresh: false });
    expect(minorStatusIfFresh({ at: 5000, status: ready }, 1000)).toEqual({ fresh: false });
  });
  test("a ready read is reused for thirty seconds, then the Stack is asked again", async () => {
    expect(await musicEngineReadyForMinor()).toBe(true);
    now += 20_000;
    expect((await musicEngineStatusForMinor())?.transcribe?.available).toBe(true);
    expect(probes).toBe(1);
    now += 11_000;
    await musicEngineStatusForMinor();
    expect(probes).toBe(2);
  });
  test("after a rollback the old ready is not served: a failed read, or a status that no longer has the check, reaches a minor as it is", async () => {
    expect(await musicEngineReadyForMinor()).toBe(true);
    now += 31_000; answer = null;
    expect(await musicEngineStatusForMinor()).toBeNull();
    expect(await musicEngineReadyForMinor()).toBe(false);
    now += 31_000; answer = readyMusicStatusForTests({ transcribe: { available: false } });
    expect((await musicEngineStatusForMinor())?.transcribe?.available).toBe(false);
  });
  test("a failed read just after a ready one is not papered over for a minor, while the adult path keeps its five-minute grace", async () => {
    expect((await musicEngineStatus())?.available).toBe(true);
    now += 21_000; answer = null;
    // The adult keeps the last ready status (a busy Stack must not take the tool away).
    expect((await musicEngineStatus())?.available).toBe(true);
    // The minor's read was made 21 s ago and was ready; the next read (31 s old) fails, and a minor gets no status.
    now += 11_000;
    expect(await musicEngineStatusForMinor()).toBeNull();
    expect(await musicEngineReadyForMinor()).toBe(false);
  });
  test("callers that ask in the same moment share one read", async () => {
    const [a, b, c] = await Promise.all([musicEngineStatusForMinor(), musicEngineStatusForMinor(), musicEngineStatus()]);
    expect(probes).toBe(1);
    expect(a).toBe(b); expect(c?.available).toBe(true);
  });
  test("the test seam for a fixed status still wins, so other tests are unchanged", async () => {
    __setMusicStatusForTests(readyMusicStatusForTests());
    expect(await musicEngineReadyForMinor()).toBe(true);
    expect(probes).toBe(0);
  });
});
