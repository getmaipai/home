import { describe, expect, test } from "bun:test";
import { replayClips, type ReplayClip } from "../scripts/bench/turnEndReplay";

const RATE = 16_000;
/** Loud for the seconds of speech, zero for the seconds of pause. */
function audio(...parts: Array<["speech" | "pause", number]>): Float32Array {
  const out = new Float32Array(parts.reduce((n, [, s]) => n + Math.round(s * RATE), 0));
  let at = 0;
  for (const [kind, seconds] of parts) {
    const n = Math.round(seconds * RATE);
    if (kind === "speech") out.fill(0.1, at, at + n);
    at += n;
  }
  return out;
}

// An unfinished line: no closing punctuation, so silence alone decides.
const transcribe = async () => "and then";

describe("turn end replay", () => {
  const plain: ReplayClip = { name: "plain", samples: audio(["speech", 1]), sampleRate: RATE, trueEndMs: 1_000, transcribe,
    endpointer: { isComplete: async () => true } };

  test("silence alone cuts a mid-thought pause, Smart Turn waits for it", async () => {
    // Not complete while only the first half has been heard, complete once the second half has.
    const pause: ReplayClip = { name: "pause", samples: audio(["speech", 1], ["pause", 1], ["speech", 1]), sampleRate: RATE, trueEndMs: 3_000,
      transcribe, endpointer: { isComplete: async (heard) => heard.length > 2.5 * RATE } };
    const result = await replayClips([pause, plain]);
    expect(result.silenceFalseCutRate).toBe(0.5);
    expect(result.smartFalseCutRate).toBe(0);
    expect(result.smartMedianWaitMs).toBeGreaterThan(0);
  });

  test("a finished line answered quickly passes", async () => {
    const result = await replayClips([plain]);
    expect(result.smartMedianWaitMs).toBeLessThanOrEqual(700);
    expect(result.verdict).toBe("PASS");
  });
});
