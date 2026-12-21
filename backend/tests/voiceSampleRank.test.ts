import { expect, test } from "bun:test";
import { rankVoiceSamples, type SampleAudio } from "@/lib/voiceSampleRank";

const RATE = 16000;
const tone = (seconds: number, amp: number, noise = 0): Float32Array => {
  const out = new Float32Array(Math.round(seconds * RATE));
  for (let i = 0; i < out.length; i++) out[i] = amp * Math.sin((2 * Math.PI * 220 * i) / RATE) * (0.6 + 0.4 * Math.sin(i / 900)) + noise * (((i * 7919) % 100) / 50 - 1);
  return out;
};
const sample = (id: string, samples: Float32Array): SampleAudio => ({ id, samples, rate: RATE });

test("a clean, long, unclipped sample ranks first and says why", () => {
  const ranked = rankVoiceSamples([
    sample("short", tone(2, 0.4)),
    sample("clipped", tone(12, 1.6).map((v) => Math.max(-1, Math.min(1, v)))),
    sample("noisy", tone(12, 0.3, 0.25)),
    sample("good", tone(12, 0.4, 0.005)),
  ]);
  expect(ranked.map((r) => r.id)[0]).toBe("good");
  expect(ranked.at(-1)!.id).toBe("short");
  expect(ranked.find((r) => r.id === "short")!.reason).toMatch(/short/i);
  expect(ranked.find((r) => r.id === "clipped")!.reason).toMatch(/loud|clip/i);
  expect(ranked.find((r) => r.id === "noisy")!.reason).toMatch(/noise|background/i);
  expect(ranked[0]!.reason).toMatch(/clear/i);
  for (const r of ranked) expect(r.score).toBeGreaterThanOrEqual(0), expect(r.score).toBeLessThanOrEqual(1);
});

test("silence scores lowest and an empty list is empty", () => {
  expect(rankVoiceSamples([])).toEqual([]);
  const ranked = rankVoiceSamples([sample("silent", new Float32Array(RATE * 10)), sample("good", tone(10, 0.4, 0.005))]);
  expect(ranked[0]!.id).toBe("good");
  expect(ranked[1]!.reason).toMatch(/silent|quiet|nothing/i);
});
