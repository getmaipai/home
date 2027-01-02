import { afterEach, describe, expect, test } from "bun:test";
import { clearSharedReads, setSharedReadsEnabled, sharedRead } from "@/lib/sharedRead";

afterEach(() => { clearSharedReads(); setSharedReadsEnabled(false); });

describe("sharedRead (UI-SPEED-02)", () => {
  test("two callers inside the window share one slow read", async () => {
    setSharedReadsEnabled(true);
    let calls = 0;
    const load = async () => { calls += 1; await new Promise((resolve) => setTimeout(resolve, 10)); return { n: calls }; };
    const [a, b] = await Promise.all([sharedRead("k", 5_000, load), sharedRead("k", 5_000, load)]);
    const c = await sharedRead("k", 5_000, load);
    expect([a.n, b.n, c.n]).toEqual([1, 1, 1]);
    expect(calls).toBe(1);
  });

  test("an answer past its window is read again, and a failure is never kept", async () => {
    setSharedReadsEnabled(true);
    let calls = 0;
    const load = async () => { calls += 1; if (calls === 1) throw new Error("probe failed"); return calls; };
    await expect(sharedRead("k", 5_000, load)).rejects.toThrow("probe failed");
    expect(await sharedRead("k", 5_000, load)).toBe(2);
    expect(await sharedRead("k", 0, load)).toBe(3);
  });

  test("an older answer is served at once while a new one is read behind it", async () => {
    setSharedReadsEnabled(true);
    let calls = 0;
    const load = async () => { calls += 1; return calls; };
    let now = 1_000;
    const clock = () => now;
    expect(await sharedRead("k", 1_000, load, { serveStaleMs: 10_000, now: clock })).toBe(1);
    now += 5_000;
    expect(await sharedRead("k", 1_000, load, { serveStaleMs: 10_000, now: clock })).toBe(1);
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(calls).toBe(2);
    expect(await sharedRead("k", 1_000, load, { serveStaleMs: 10_000, now: clock })).toBe(2);
    now += 60_000;
    expect(await sharedRead("k", 1_000, load, { serveStaleMs: 10_000, now: clock })).toBe(3);
  });

  test("a change clears what is held, and the cache is off unless turned on", async () => {
    let calls = 0;
    const load = async () => { calls += 1; return calls; };
    expect(await sharedRead("k", 5_000, load)).toBe(1);
    expect(await sharedRead("k", 5_000, load)).toBe(2);
    setSharedReadsEnabled(true);
    expect(await sharedRead("k", 5_000, load)).toBe(3);
    clearSharedReads();
    expect(await sharedRead("k", 5_000, load)).toBe(4);
  });
});
