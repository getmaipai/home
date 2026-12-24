import { beforeEach, describe, expect, test } from "bun:test";
import { __resetCutoutCacheForTests, cachedCutout } from "./cutoutCache";
beforeEach(() => __resetCutoutCacheForTests());
const a = new Uint8Array([1, 2, 3]), b = new Uint8Array([4, 5, 6]);
describe("cachedCutout", () => {
  test("the same person sending the same bytes again gets the first cutout without a second Stack call", async () => {
    let calls = 0; const run = async () => { calls += 1; return new Uint8Array([9, calls]); };
    const first = await cachedCutout("p-1", a, run), second = await cachedCutout("p-1", new Uint8Array(a), run);
    expect(calls).toBe(1); expect([...second]).toEqual([...first]);
  });
  test("other bytes or another person run their own cutout", async () => {
    let calls = 0; const run = async () => { calls += 1; return new Uint8Array([calls]); };
    await cachedCutout("p-1", a, run); await cachedCutout("p-1", b, run); await cachedCutout("p-2", a, run);
    expect(calls).toBe(3);
  });
  test("a failed cutout is not kept, so a retry runs again", async () => {
    let calls = 0;
    await expect(cachedCutout("p-1", a, async () => { calls += 1; throw new Error("busy"); })).rejects.toThrow("busy");
    await cachedCutout("p-1", a, async () => { calls += 1; return new Uint8Array([1]); });
    expect(calls).toBe(2);
  });
  test("a copy handed out cannot change the kept one", async () => {
    const first = await cachedCutout("p-1", a, async () => new Uint8Array([7, 7]));
    first[0] = 0;
    expect([...(await cachedCutout("p-1", a, async () => new Uint8Array([1])))]).toEqual([7, 7]);
  });
  test("keeps only the last four and drops an entry after ten minutes", async () => {
    let now = 0, calls = 0; const run = async () => { calls += 1; return new Uint8Array([calls]); };
    for (let i = 0; i < 5; i++) await cachedCutout("p-1", new Uint8Array([i]), run, () => now);
    expect(calls).toBe(5);
    await cachedCutout("p-1", new Uint8Array([0]), run, () => now); expect(calls).toBe(6); // the oldest was dropped
    await cachedCutout("p-1", new Uint8Array([4]), run, () => now); expect(calls).toBe(6);
    now = 10 * 60_000 + 1;
    await cachedCutout("p-1", new Uint8Array([4]), run, () => now); expect(calls).toBe(7);
  });
  test("two runs of the same bytes at the same moment share one Stack call", async () => {
    let calls = 0; const run = () => new Promise<Uint8Array>((resolve) => setTimeout(() => { calls += 1; resolve(new Uint8Array([1])); }, 10));
    await Promise.all([cachedCutout("p-1", a, run), cachedCutout("p-1", a, run)]);
    expect(calls).toBe(1);
  });
});
