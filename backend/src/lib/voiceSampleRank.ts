// VOICE-SAMPLE-RANK-01: before the recordings are joined, each one is scored so the best can be picked first. The score weighs how much
// real speech it holds (seconds after silence is trimmed), how much of it clips, and how loud its background noise sits under the voice.
import { trimSilence } from "@/lib/voiceSamples";

/** One recording as it arrived: raw samples plus the rate they were recorded at. */
export type SampleAudio = { id: string; samples: Float32Array; rate: number };

/** Where a sample landed in the ranking, with the one sentence that says why. */
export type RankedSample = { id: string; score: number; reason: string };

const FRAME_SECONDS = 0.02;
const MIN_SPEECH_SECONDS = 5;
const CLIP_LIMIT = 0.01;
const NOISE_RATIO_LIMIT = 0.2;
// The floor is the mean of the quietest fifth, which includes gaps between syllables where the room
// noise sits alone. Those gaps pull the floor up, so the limit allows for that stretch.
const NOISE_FLOOR_ALLOWANCE = 1.5;

const clamp01 = (value: number) => Math.max(0, Math.min(1, value));

// Mean of the given slice of a sorted list.
const meanOf = (sorted: number[], from: number, to: number) => {
  let sum = 0;
  for (let i = from; i < to; i++) sum += sorted[i]!;
  return (to - from) > 0 ? sum / (to - from) : 0;
};

/** Measures one recording: speech seconds, clipping share, noise floor relative to the speech level, and the peak. */
function measure(entry: SampleAudio) {
  const speech = trimSilence(entry.samples, entry.rate);
  const speechSeconds = speech.length / entry.rate;
  let clipped = 0;
  let peak = 0;
  for (const value of speech) {
    const magnitude = Math.abs(value);
    if (magnitude >= 0.99) clipped++;
    if (magnitude > peak) peak = magnitude;
  }
  const clipRatio = speech.length > 0 ? clipped / speech.length : 0;
  // RMS of each 20 ms frame; the quietest fifth sets the noise floor, the loudest frames set the speech level.
  const frameSize = Math.max(1, Math.floor(entry.rate * FRAME_SECONDS));
  const frameRms: number[] = [];
  for (let start = 0; start < speech.length; start += frameSize) {
    let sum = 0;
    const end = Math.min(speech.length, start + frameSize);
    for (let i = start; i < end; i++) sum += speech[i]! * speech[i]!;
    frameRms.push(Math.sqrt(sum / Math.max(1, end - start)));
  }
  const sorted = [...frameRms].sort((a, b) => a - b);
  // The floor is the mean of the quietest fifth, so one silent frame cannot drag it to zero.
  const quietEnd = Math.max(1, Math.floor(sorted.length * 0.2));
  const noiseFloor = meanOf(sorted, 0, quietEnd);
  // The speech level is the top fifth's mean, not the single loudest frame: one loud frame should not
  // make the floor look clean.
  const speechLevel = meanOf(sorted, Math.floor(sorted.length * 0.8), sorted.length);
  return { speechSeconds, clipRatio, noiseRatio: speechLevel > 0 ? noiseFloor / speechLevel : 0, peak, speechLevel };
}

/** Scores every recording from 0 to 1 and returns them best first, each with the one sentence that says what to fix. */
export function rankVoiceSamples(list: SampleAudio[]): RankedSample[] {
  const measured = list.map((entry) => ({ entry, ...measure(entry) }));
  const ranked = measured.map(({ entry, speechSeconds, clipRatio, noiseRatio, peak, speechLevel }) => {
    // Each factor starts at full marks and loses points only past its limit, so a clean sample keeps a score near 1.
    // Length is the base: it caps the score, and clipping and noise only take away from that cap.
    const lengthScore = speechSeconds <= 0 ? 0 : clamp01(speechSeconds / MIN_SPEECH_SECONDS);
    const clipPenalty = clipRatio <= CLIP_LIMIT ? 1 : clamp01(1 - (clipRatio - CLIP_LIMIT) / (1 - CLIP_LIMIT));
    // Noise counts fully past its limit and fades in below it, so a sample with a clean stretch still
    // beats one where the room noise fills every gap.
    const noisePenalty = noiseRatio <= NOISE_RATIO_LIMIT ? 1 : clamp01(1 - (noiseRatio - NOISE_RATIO_LIMIT) / (1 - NOISE_RATIO_LIMIT));
    const score = speechSeconds <= 0 ? 0 : clamp01(lengthScore * Math.min(clipPenalty, noisePenalty));
    const silent = speechSeconds <= 0 || speechLevel < 1e-4;
    let reason: string;
    if (silent) reason = "Nothing but silence.";
    else if (speechSeconds < MIN_SPEECH_SECONDS) reason = "Too short: add a few more seconds.";
    else if (clipRatio > CLIP_LIMIT || peak >= 0.99) reason = "Recorded too loud and distorted.";
    else if (noiseRatio > NOISE_RATIO_LIMIT * NOISE_FLOOR_ALLOWANCE) reason = "Background noise is loud.";
    else reason = "Clear and long enough.";
    return { id: entry.id, score, reason };
  });
  return ranked.sort((a, b) => b.score - a.score || a.id.localeCompare(b.id));
}