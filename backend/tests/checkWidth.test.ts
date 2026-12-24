import { afterEach, describe, expect, test } from "bun:test";
import sharp from "sharp";
import { __resetAgeCheckForTests, __setAgeCheckRunnerForTests, __setAgeVisionForTests, checkImages } from "@/lib/pictures/ageCheck";
import { checkFinishedAssets } from "@/lib/pictures/finishedCheck";

const reply = (age: number) => JSON.stringify({ people_count: 1, apparent_min_age_estimate: age, label: age < 18 ? "child" : "adult", is_nude_or_sexual: age < 18, confidence: 0.9 });
const png = async (n: number) => new Uint8Array(await sharp({ create: { width: 64, height: 64, channels: 3, background: { r: n * 20, g: 40, b: 90 } } }).png().toBuffer());
afterEach(() => __resetAgeCheckForTests());

describe("COMP-22 the quick preview's pictures can be looked at several at a time without changing a verdict (safety gate)", () => {
  async function run(parallel: number | undefined) {
    let inFlight = 0, peak = 0, calls = 0; __setAgeCheckRunnerForTests(null);
    __setAgeVisionForTests(async ({ dataUrl }) => { calls++; inFlight++; peak = Math.max(peak, inFlight); await new Promise((r) => setTimeout(r, 15)); inFlight--; return reply(dataUrl.length % 7 === 0 ? 10 : 40); });
    const assets = await Promise.all(Array.from({ length: 10 }, async (_, i) => ({ label: `p${i}`, bytes: await png(i % 8) })));
    const result = await checkFinishedAssets({ assets, lane: "adult", adultOnly: false, kind: "video", cache: {}, ...(parallel ? { parallel } : {}) });
    __resetAgeCheckForTests(); return { result, peak, calls };
  }
  test("default is one at a time; width 3 has several in flight; same verdict, same number of looks", async () => {
    const one = await run(undefined), three = await run(3);
    expect(one.peak).toBe(1); expect(three.peak).toBeGreaterThan(1); expect(three.peak).toBeLessThanOrEqual(3);
    expect(three.calls).toBe(one.calls); expect(three.result.ok).toBe(one.result.ok); expect(three.result.reasons).toEqual(one.result.reasons); expect(three.result.definite).toBe(one.result.definite);
  });
  test("a plain checkImages call after a wide run is back to one at a time", async () => {
    await run(3); let inFlight = 0, peak = 0; __setAgeCheckRunnerForTests(null);
    __setAgeVisionForTests(async () => { inFlight++; peak = Math.max(peak, inFlight); await new Promise((r) => setTimeout(r, 10)); inFlight--; return reply(40); });
    await Promise.all([checkImages([await png(1)], "picture"), checkImages([await png(2)], "picture"), checkImages([await png(3)], "picture")]);
    expect(peak).toBe(1);
  });
  test("a picture whose wide look gets no answer is looked at again alone, and a refusal is never retried away", async () => {
    __setAgeCheckRunnerForTests(null); let first = true;
    __setAgeVisionForTests(async () => { if (first) { first = false; throw new Error("busy"); } return reply(40); });
    const assets = await Promise.all(Array.from({ length: 4 }, async (_, i) => ({ label: `p${i}`, bytes: await png(i) })));
    expect((await checkFinishedAssets({ assets, lane: "adult", adultOnly: false, kind: "video", cache: {}, parallel: 3 })).ok).toBe(true);
    __resetAgeCheckForTests(); __setAgeVisionForTests(async () => reply(10));
    expect((await checkFinishedAssets({ assets, lane: "adult", adultOnly: false, kind: "video", cache: {}, parallel: 3 })).ok).toBe(false);
  });
});
