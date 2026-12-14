import { describe, expect, test } from "bun:test";
import { __resetVoiceLevelsForTests, makeLeveler } from "@/lib/voiceLevel";

const RATE = 16000;

/**
 * Builds a speech-like tone: a sine plus a quieter octave, which keeps the
 * crest factor near what real voices show. Amplitude is set so the RMS sits at
 * the given dBFS level.
 */
function voiceTone(seconds: number, dbfs: number): Float32Array {
  const n = Math.round(seconds * RATE);
  const fundamental = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const t = i / RATE;
    fundamental[i] = Math.sin(2 * Math.PI * 180 * t) + 0.35 * Math.sin(2 * Math.PI * 360 * t);
  }
  // Normalize to unit RMS, then scale to the requested level.
  let sum = 0;
  for (let i = 0; i < n; i++) sum += (fundamental[i] ?? 0) ** 2;
  const unitRms = Math.sqrt(sum / n);
  const amplitude = Math.pow(10, dbfs / 20) / unitRms;
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) out[i] = (fundamental[i] ?? 0) * amplitude;
  return out;
}

function rmsDb(samples: Float32Array): number {
  let sum = 0;
  for (let i = 0; i < samples.length; i++) sum += (samples[i] ?? 0) ** 2;
  return 20 * Math.log10(Math.sqrt(sum / samples.length));
}

function peakOf(samples: Float32Array): number {
  let peak = 0;
  for (let i = 0; i < samples.length; i++) peak = Math.max(peak, Math.abs(samples[i] ?? 0));
  return peak;
}

describe("makeLeveler", () => {
  test("levels a quiet voice up to about -16 dBFS", () => {
    __resetVoiceLevelsForTests();
    const leveler = makeLeveler("sage-quiet");
    // Feed several chunks so the running measurement settles.
    let out: Float32Array = voiceTone(0.2, -35);
    for (let c = 0; c < 5; c++) out = leveler(voiceTone(0.2, -35));
    expect(rmsDb(out)).toBeCloseTo(-16, 0);
    expect(Math.abs(rmsDb(out) - -16)).toBeLessThanOrEqual(2);
    expect(peakOf(out)).toBeLessThanOrEqual(0.97 + 1e-6);
  });

  test("levels a loud voice down to about -16 dBFS", () => {
    __resetVoiceLevelsForTests();
    const leveler = makeLeveler("nova-loud");
    let out: Float32Array = voiceTone(0.2, -8);
    for (let c = 0; c < 5; c++) out = leveler(voiceTone(0.2, -8));
    expect(Math.abs(rmsDb(out) - -16)).toBeLessThanOrEqual(2);
    expect(peakOf(out)).toBeLessThanOrEqual(0.97 + 1e-6);
  });

  test("output never exceeds the 0.97 ceiling", () => {
    __resetVoiceLevelsForTests();
    const leveler = makeLeveler("marlow-ceiling");
    // A very loud chunk pushes the gain to the top of the clamp range.
    const loud = voiceTone(0.25, -3);
    for (let i = 0; i < loud.length; i++) loud[i] = (loud[i] ?? 0) * 3;
    const out = leveler(loud);
    expect(peakOf(out)).toBeLessThanOrEqual(0.97 + 1e-6);
  });

  test("silence-only input comes back unchanged", () => {
    __resetVoiceLevelsForTests();
    const leveler = makeLeveler("sage-silence");
    const silence = new Float32Array(1000);
    const out = leveler(silence);
    expect(Array.from(out)).toEqual(Array.from(silence));
  });

  test("later sentences reuse the running measurement so gain stays steady", () => {
    __resetVoiceLevelsForTests();
    const leveler = makeLeveler("sage-steady");
    for (let c = 0; c < 5; c++) leveler(voiceTone(0.2, -35));
    // A second sentence of the same voice starts where the first one left off.
    const second = leveler(voiceTone(0.2, -35));
    expect(rmsDb(second)).toBeCloseTo(-16, 0);
  });
});