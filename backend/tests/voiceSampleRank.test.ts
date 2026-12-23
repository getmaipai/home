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

// COMP-11 part 1 and 2: whole WAV files in, ranked list with plain reasons and a default span out. Everything is computed locally.
import { analyseVoiceSamples, bestVoiceSpan, cutVoiceSpan } from "@/lib/voiceSampleRank";
import { decodeWavClip, encodeWavClip } from "@/lib/voiceShift";

const wavOf = (samples: Float32Array) => encodeWavClip({ samples, sampleRate: RATE });
const gap = (seconds: number) => new Float32Array(Math.round(seconds * RATE));
const join = (...parts: Float32Array[]) => { const out = new Float32Array(parts.reduce((n, p) => n + p.length, 0)); let at = 0; for (const p of parts) { out.set(p, at); at += p.length; } return out; };
const file = (name: string, samples: Float32Array) => ({ name, bytes: wavOf(samples), extension: "wav" });

test("files are ranked best first with a plain reason each, and the best one is named", async () => {
  const out = await analyseVoiceSamples([
    file("short.wav", tone(2, 0.4, 0.005)),
    file("gappy.wav", join(tone(4, 0.4, 0.005), gap(5), tone(4, 0.4, 0.005), gap(5), tone(4, 0.4, 0.005))),
    file("loud.wav", tone(12, 1.6).map((v) => Math.max(-1, Math.min(1, v)))),
    file("good.wav", tone(12, 0.4, 0.005)),
    { name: "broken.wav", bytes: new Uint8Array([1, 2, 3]), extension: "wav" },
  ]);
  expect(out.samples[0]!.name).toBe("good.wav");
  expect(out.samples.map((s) => s.name).sort()).toEqual(["broken.wav", "good.wav", "gappy.wav", "loud.wav", "short.wav"].sort());
  expect(out.best).toBe("good.wav");
  const by = (n: string) => out.samples.find((s) => s.name === n)!;
  expect(by("good.wav").reason).toBe("Best: clear and 12 seconds");
  expect(by("short.wav").reason).toMatch(/^Too short/);
  expect(by("gappy.wav").reason).toMatch(/^Has long silences/);
  expect(by("loud.wav").reason).toMatch(/^Clipped, too loud/);
  expect(by("broken.wav").reason).toMatch(/could not be read/i);
  expect(out.samples.at(-1)!.name).toBe("broken.wav");
  expect(by("good.wav").score).toBeGreaterThan(by("gappy.wav").score);
  expect(by("good.wav").score).toBeGreaterThan(by("short.wav").score);
  expect(by("good.wav").score).toBeGreaterThan(by("loud.wav").score);
});

test("a duration inside 6 to 20 seconds beats one that is far too long", async () => {
  const out = await analyseVoiceSamples([file("long.wav", tone(60, 0.4, 0.005)), file("fit.wav", tone(10, 0.4, 0.005))]);
  expect(out.best).toBe("fit.wav");
  expect(out.samples.find((s) => s.name === "long.wav")!.reason).toMatch(/long/i);
});

test("the default span of a long clip is the voiced 6 to 20 second stretch", () => {
  const clip = join(gap(8), tone(15, 0.4, 0.005), gap(8));
  const span = bestVoiceSpan(clip, RATE);
  expect(span.end - span.start).toBeGreaterThanOrEqual(6);
  expect(span.end - span.start).toBeLessThanOrEqual(20);
  expect(span.start).toBeGreaterThanOrEqual(7.5);
  expect(span.end).toBeLessThanOrEqual(23.5);
  const steady = bestVoiceSpan(tone(45, 0.4, 0.005), RATE);
  expect(steady.end - steady.start).toBeGreaterThanOrEqual(6);
  expect(steady.end - steady.start).toBeLessThanOrEqual(20);
  const whole = bestVoiceSpan(tone(8, 0.4, 0.005), RATE);
  expect(whole.start).toBe(0);
  expect(whole.end).toBeCloseTo(8, 0);
});

test("the analysis of one long clip carries its duration and default span", async () => {
  const out = await analyseVoiceSamples([file("talk.wav", join(gap(8), tone(15, 0.4, 0.005), gap(8)))]);
  expect(out.samples[0]!.duration).toBeCloseTo(31, 0);
  expect(out.span!.start).toBeGreaterThanOrEqual(7.5);
  expect(out.span!.end).toBeLessThanOrEqual(23.5);
});

test("cutting a span returns a WAV of just that stretch, and refuses a span outside the clip", async () => {
  const bytes = wavOf(tone(10, 0.4, 0.005));
  const cut = await cutVoiceSpan(bytes, "wav", 2, 5);
  expect(cut).not.toBeNull();
  const pcm = decodeWavClip(cut!)!;
  expect(pcm.samples.length / pcm.sampleRate).toBeCloseTo(3, 1);
  expect(await cutVoiceSpan(bytes, "wav", 8, 30)).not.toBeNull();
  expect(await cutVoiceSpan(bytes, "wav", 11, 12)).toBeNull();
  expect(await cutVoiceSpan(bytes, "wav", 5, 5)).toBeNull();
});
