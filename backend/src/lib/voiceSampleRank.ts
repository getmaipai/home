// VOICE-SAMPLE-RANK-01: before the recordings are joined, each one is scored so the best can be picked first. The score weighs how much
// real speech it holds (seconds after silence is trimmed), how much of it clips, and how loud its background noise sits under the voice.
import { readClipPcm, trimSilence } from "@/lib/voiceSamples";
import { encodeWavClip } from "@/lib/voiceShift";

/** One recording as it arrived: raw samples plus the rate they were recorded at. */
export type SampleAudio = { id: string; samples: Float32Array; rate: number };

/** Where a sample landed in the ranking, with the one sentence that says why. */
export type RankedSample = { id: string; score: number; reason: string; seconds: number };

const FRAME_SECONDS = 0.02;
// COMP-11: the length that serves a clone best is 6 to 20 seconds of voiced speech; shorter has too little to copy, longer is cut anyway.
const MIN_SPEECH_SECONDS = 6;
const MAX_SPEECH_SECONDS = 20;
const LONG_SILENCE_SECONDS = 1.5;
const SILENCE_SHARE_LIMIT = 0.3;
const STEADY_CV_LIMIT = 0.8;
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
  // Silence inside the speech: frames far under the speech level, how much of the take they fill and the longest unbroken stretch.
  const silentBelow = Math.max(0.01, 0.1 * speechLevel);
  let silentFrames = 0, run = 0, longestRun = 0, voicedSum = 0, voicedSquares = 0;
  for (const rms of frameRms) {
    if (rms < silentBelow) { silentFrames++; run++; if (run > longestRun) longestRun = run; }
    else { run = 0; voicedSum += rms; voicedSquares += rms * rms; }
  }
  const voicedFrames = frameRms.length - silentFrames;
  const silenceShare = frameRms.length > 0 ? silentFrames / frameRms.length : 1;
  // Steady loudness: how much the voiced frames' level swings relative to its mean (coefficient of variation).
  const mean = voicedFrames > 0 ? voicedSum / voicedFrames : 0;
  const variance = voicedFrames > 0 ? Math.max(0, voicedSquares / voicedFrames - mean * mean) : 0;
  const loudnessSwing = mean > 0 ? Math.sqrt(variance) / mean : 0;
  const voicedSeconds = voicedFrames * FRAME_SECONDS;
  return { speechSeconds: voicedSeconds, clipRatio, noiseRatio: speechLevel > 0 ? noiseFloor / speechLevel : 0, peak, speechLevel, silenceShare, longSilence: longestRun * FRAME_SECONDS >= LONG_SILENCE_SECONDS, loudnessSwing };
}

/** Scores every recording from 0 to 1 and returns them best first, each with the one sentence that says what to fix. */
export function rankVoiceSamples(list: SampleAudio[]): RankedSample[] {
  const measured = list.map((entry) => ({ entry, ...measure(entry) }));
  const ranked = measured.map(({ entry, speechSeconds, clipRatio, noiseRatio, peak, speechLevel, silenceShare, longSilence, loudnessSwing }) => {
    // Each factor starts at full marks and loses points only past its limit, so a clean sample keeps a score near 1.
    // Length is the base: it caps the score, and the other signals only take away from that cap.
    const lengthScore = speechSeconds <= 0 ? 0 : speechSeconds < MIN_SPEECH_SECONDS ? clamp01(speechSeconds / MIN_SPEECH_SECONDS) : 1 - Math.min(0.4, Math.max(0, speechSeconds - MAX_SPEECH_SECONDS) / 100);
    const clipPenalty = clipRatio <= CLIP_LIMIT ? 1 : clamp01(1 - (clipRatio - CLIP_LIMIT) / (1 - CLIP_LIMIT));
    // Noise counts fully past its limit and fades in below it, so a sample with a clean stretch still
    // beats one where the room noise fills every gap.
    const noisePenalty = noiseRatio <= NOISE_RATIO_LIMIT ? 1 : clamp01(1 - (noiseRatio - NOISE_RATIO_LIMIT) / (1 - NOISE_RATIO_LIMIT));
    const gapsy = longSilence || silenceShare > SILENCE_SHARE_LIMIT;
    const silencePenalty = silenceShare <= 0.1 && !longSilence ? 1 : 1 - Math.min(0.6, silenceShare) - (longSilence ? 0.1 : 0);
    const steadyPenalty = loudnessSwing <= STEADY_CV_LIMIT ? 1 : Math.max(0.6, 1 - (loudnessSwing - STEADY_CV_LIMIT) / 2);
    const score = speechSeconds <= 0 ? 0 : clamp01(lengthScore * Math.min(clipPenalty, noisePenalty) * Math.max(0.3, silencePenalty) * steadyPenalty);
    const silent = speechSeconds <= 0 || speechLevel < 1e-4;
    const seconds = Math.round(speechSeconds);
    let reason: string;
    if (silent) reason = "Nothing but silence.";
    else if (speechSeconds < MIN_SPEECH_SECONDS) reason = "Too short: add a few more seconds.";
    else if (clipRatio > CLIP_LIMIT || peak >= 0.99) reason = "Clipped, too loud: record again a little further from the microphone.";
    else if (gapsy) reason = "Has long silences: cut the pauses or pick a stretch without them.";
    else if (noiseRatio > NOISE_RATIO_LIMIT * NOISE_FLOOR_ALLOWANCE) reason = "Background noise is loud.";
    else if (speechSeconds > MAX_SPEECH_SECONDS) reason = `Long: ${seconds} seconds, so a stretch of 6 to 20 seconds will be used.`;
    else if (steadyPenalty < 1) reason = "Volume jumps around.";
    else reason = `Clear and ${seconds} seconds`;
    return { id: entry.id, score, reason, seconds };
  });
  const sorted = ranked.sort((a, b) => b.score - a.score || a.id.localeCompare(b.id));
  const top = sorted[0];
  if (top && top.reason.startsWith("Clear and ")) top.reason = `Best: c${top.reason.slice(1)}`;
  return sorted;
}

// ---- COMP-11: whole files in, ranked list and a default span out; nothing leaves the machine. ----

export type SampleFile = { name: string; bytes: Uint8Array; extension: string };
export type VoiceSpan = { start: number; end: number; seconds: number };
export type SampleReport = { name: string; score: number; reason: string; seconds: number; duration: number };

const BLOCK_SECONDS = 0.1;

/** The best 6 to 20 second stretch of a clip: mostly voiced, no long silences, not clipped. A clip under 6 seconds is taken whole. */
export function bestVoiceSpan(samples: Float32Array, rate: number): VoiceSpan {
  const total = samples.length / rate;
  const whole = { start: 0, end: Math.round(total * 10) / 10, seconds: Math.round(total * 10) / 10 };
  if (total <= MIN_SPEECH_SECONDS) return whole;
  const size = Math.max(1, Math.round(rate * BLOCK_SECONDS));
  const count = Math.floor(samples.length / size);
  const rms = new Float64Array(count), clipped = new Uint8Array(count);
  for (let b = 0; b < count; b++) {
    let sum = 0, hot = 0;
    for (let i = b * size; i < (b + 1) * size; i++) { const v = samples[i]!; sum += v * v; if (Math.abs(v) >= 0.99) hot++; }
    rms[b] = Math.sqrt(sum / size);
    clipped[b] = hot / size > CLIP_LIMIT ? 1 : 0;
  }
  const sortedRms = [...rms].sort((a, b) => a - b);
  const level = meanOf(sortedRms, Math.floor(sortedRms.length * 0.8), sortedRms.length);
  const voicedAt = (b: number) => rms[b]! >= Math.max(0.01, 0.1 * level);
  const maxLen = Math.min(MAX_SPEECH_SECONDS, Math.floor(count * BLOCK_SECONDS));
  const lengths: number[] = [];
  for (let len = MIN_SPEECH_SECONDS; len <= maxLen; len++) lengths.push(len);
  if (maxLen > MIN_SPEECH_SECONDS && lengths[lengths.length - 1] !== maxLen) lengths.push(maxLen);
  let best = { score: -1, start: 0, len: MIN_SPEECH_SECONDS };
  for (const len of lengths) {
    const n = Math.round(len / BLOCK_SECONDS);
    const lastStart = count - n;
    const starts: number[] = [];
    for (let s = 0; s <= lastStart; s += 5) starts.push(s);
    if (starts[starts.length - 1] !== lastStart && lastStart >= 0) starts.push(lastStart);
    for (const start of starts) {
      let voiced = 0, hot = 0, run = 0, longest = 0;
      for (let b = start; b < start + n; b++) {
        if (voicedAt(b)) { voiced++; run = 0; } else { run++; if (run > longest) longest = run; }
        hot += clipped[b]!;
      }
      const share = voiced / n;
      const edges = voicedAt(start) && voicedAt(start + n - 1) ? 1 : 0.97;
      const score = share * share * (longest * BLOCK_SECONDS >= LONG_SILENCE_SECONDS ? 0.8 : 1) * (1 - Math.min(0.9, (hot / n) * 5)) * edges * (0.7 + 0.3 * Math.min(1, len / 12)) + len * 1e-4;
      if (score > best.score + 1e-9) best = { score, start, len };
    }
  }
  const start = Math.round(best.start * BLOCK_SECONDS * 10) / 10;
  return { start, end: Math.round((start + best.len) * 10) / 10, seconds: best.len };
}

/** Ranks the given recordings (best first) with a reason each. A recording that cannot be read goes last. The default span is for the best one. */
export async function analyseVoiceSamples(files: SampleFile[]): Promise<{ samples: SampleReport[]; best: string | null; span: VoiceSpan | null }> {
  const pcm = await Promise.all(files.map((file) => readClipPcm(file.bytes, file.extension)));
  const readable = files.map((file, index) => ({ file, index, clip: pcm[index] })).filter((row): row is { file: SampleFile; index: number; clip: NonNullable<typeof row.clip> } => row.clip !== null);
  const ranked = rankVoiceSamples(readable.map((row) => ({ id: String(row.index), samples: row.clip.samples, rate: row.clip.sampleRate })));
  const reports: SampleReport[] = ranked.map((row) => {
    const source = readable.find((item) => String(item.index) === row.id)!;
    return { name: source.file.name, score: row.score, reason: row.reason, seconds: row.seconds, duration: Math.round((source.clip.samples.length / source.clip.sampleRate) * 10) / 10 };
  });
  for (const row of files.map((file, index) => ({ file, index })).filter((row) => pcm[row.index] === null)) reports.push({ name: row.file.name, score: 0, reason: "Could not be read. Save it as a WAV, MP3 or FLAC file.", seconds: 0, duration: 0 });
  const top = ranked[0] ? readable.find((item) => String(item.index) === ranked[0]!.id)! : null;
  return { samples: reports, best: top && ranked[0]!.score > 0 ? top.file.name : null, span: top ? bestVoiceSpan(top.clip.samples, top.clip.sampleRate) : null };
}

/** A WAV of just the seconds from `start` to `end` of a recording (the end is held to the clip's length). Null when nothing is left or it cannot be read. */
export async function cutVoiceSpan(bytes: Uint8Array, extension: string, start: number, end: number): Promise<Uint8Array | null> {
  if (!Number.isFinite(start) || !Number.isFinite(end)) return null;
  const clip = await readClipPcm(bytes, extension);
  if (!clip) return null;
  const from = Math.floor(Math.max(0, start) * clip.sampleRate);
  const to = Math.min(clip.samples.length, Math.floor(end * clip.sampleRate));
  if (to - from < clip.sampleRate * 0.5) return null;
  return encodeWavClip({ samples: clip.samples.slice(from, to), sampleRate: clip.sampleRate });
}
