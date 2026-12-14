/** Window size for loudness measurement: 20 ms at 16 kHz. */
const WINDOW_SAMPLES = 320;
/** Target loudness in dBFS RMS. */
const TARGET_DBFS = -16;
/** Windows quieter than this do not count toward the measurement. */
const GATE_DBFS = -45;
/** Gain limits so a voice never drops out or blasts. */
const MIN_GAIN = 0.5;
const MAX_GAIN = 10;
/** Output peak ceiling to leave headroom before Int16 conversion. */
const PEAK_CEILING = 0.97;

const GATE_AMPLITUDE = Math.pow(10, GATE_DBFS / 20);

/** Running measurement per voiceKey, so later sentences reuse it and the gain stays steady. */
const levels = new Map<string, { sumSquares: number; count: number }>();

function dbfs(amplitude: number): number {
  return 20 * Math.log10(Math.max(amplitude, 1e-10));
}

/** Clears every running measurement. Test hook. */
export function __resetVoiceLevelsForTests(): void {
  levels.clear();
}

/**
 * Levels one spoken voice to a constant loudness. Feed chunks of float samples
 * in [-1, 1]; each chunk comes back scaled toward -16 dBFS RMS, measured only
 * over 20 ms windows louder than -45 dBFS so silence never counts. The gain
 * ramps linearly from the previous chunk's gain, the output peak never passes
 * 0.97, and silence-only input is returned unchanged.
 */
export function makeLeveler(voiceKey: string): (samples: Float32Array) => Float32Array {
  let previousGain: number | null = null;

  return (samples: Float32Array): Float32Array => {
    if (samples.length === 0) return samples;

    // Measure over whole windows only; a partial trailing window is ignored.
    const wholeWindows = Math.floor(samples.length / WINDOW_SAMPLES);
    if (wholeWindows > 0) {
      let state = levels.get(voiceKey);
      if (!state) {
        state = { sumSquares: 0, count: 0 };
        levels.set(voiceKey, state);
      }
      for (let w = 0; w < wholeWindows; w++) {
        let sumSquares = 0;
        for (let i = 0; i < WINDOW_SAMPLES; i++) {
          const s = samples[w * WINDOW_SAMPLES + i] ?? 0;
          sumSquares += s * s;
        }
        const rms = Math.sqrt(sumSquares / WINDOW_SAMPLES);
        if (dbfs(rms) > GATE_DBFS) {
          state.sumSquares += sumSquares;
          state.count += WINDOW_SAMPLES;
        }
      }
    }

    const state = levels.get(voiceKey);
    if (!state || state.count === 0) {
      // Silence-only input so far: hand it back untouched.
      return samples;
    }

    const overallRms = Math.sqrt(state.sumSquares / state.count);
    const targetGain = Math.min(MAX_GAIN, Math.max(MIN_GAIN, Math.pow(10, TARGET_DBFS / 20) / overallRms));
    const from = previousGain ?? targetGain;
    const out = new Float32Array(samples.length);
    for (let i = 0; i < samples.length; i++) {
      const t = samples.length <= 1 ? 1 : i / (samples.length - 1);
      const gain = from + (targetGain - from) * t;
      out[i] = (samples[i] ?? 0) * gain;
    }

    // Scale down so the peak sits at or below the ceiling. Never clip.
    let peak = 0;
    for (let i = 0; i < out.length; i++) {
      const a = Math.abs(out[i] ?? 0);
      if (a > peak) peak = a;
    }
    if (peak > PEAK_CEILING) {
      const scale = PEAK_CEILING / peak;
      for (let i = 0; i < out.length; i++) out[i] = (out[i] ?? 0) * scale;
    }

    previousGain = targetGain;
    return out;
  };
}