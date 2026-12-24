import { provisionalCues } from "@/kit/elements/companion-pack/cues";
import { decodeWavClip } from "@/lib/voiceShift";

/**
 * COMP-22 step 5: the mouth shape (A to H) for every moment of a line, from phoneme timings when the voice gave them and otherwise from
 * the sound itself (no model). The phone-to-shape table is the kit's own (`provisionalCues`); nothing here repeats it.
 */
export type Letter = "A" | "B" | "C" | "D" | "E" | "F" | "G" | "H";
export type PhoneTiming = { phone: string; t0: number; t1: number };
export type Viseme = { t: number; letter: Letter };
export type AudioViseme = Viseme & { openness: number };

const PAUSE = new Set(["_", "sil", "sp", "pau", ""]);
const cache = new Map<string, Letter>();
/** One phone through the kit's table: a one-phone word comes back as one cue. */
export function letterForPhone(phone: string): Letter {
  const key = phone.toUpperCase().replace(/[0-2]$/, "");
  if (PAUSE.has(phone.toLowerCase())) return "A";
  let letter = cache.get(key);
  if (!letter) { letter = (provisionalCues("x", () => [key])[0]?.l ?? "B") as Letter; cache.set(key, letter); }
  return letter;
}

/** One shape per phone at its start, and a closed mouth when the last phone ends. */
export function visemesFromTimings(timings: PhoneTiming[]): Viseme[] {
  const sorted = [...timings].sort((a, b) => a.t0 - b.t0);
  const out: Viseme[] = sorted.map((p) => ({ t: p.t0, letter: letterForPhone(p.phone) }));
  const last = sorted[sorted.length - 1];
  if (last && out[out.length - 1]!.letter !== "A") out.push({ t: last.t1, letter: "A" });
  return out;
}

const LEAD_S = 0.03, WINDOW_S = 0.045;

/** In-place radix-2 FFT power spectrum of a real window (zero padded to a power of two). */
function powerSpectrum(seg: Float32Array, size: number): Float64Array {
  const re = new Float64Array(size), im = new Float64Array(size);
  re.set(seg);
  for (let i = 1, j = 0; i < size; i++) {
    let bit = size >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) { [re[i], re[j]] = [re[j]!, re[i]!]; }
  }
  for (let len = 2; len <= size; len <<= 1) {
    const ang = (-2 * Math.PI) / len;
    for (let i = 0; i < size; i += len) for (let k = 0; k < len / 2; k++) {
      const wr = Math.cos(ang * k), wi = Math.sin(ang * k), a = i + k, b = a + len / 2;
      const xr = re[b]! * wr - im[b]! * wi, xi = re[b]! * wi + im[b]! * wr;
      re[b] = re[a]! - xr; im[b] = im[a]! - xi; re[a] = re[a]! + xr; im[a] = im[a]! + xi;
    }
  }
  const out = new Float64Array(size / 2 + 1);
  for (let i = 0; i < out.length; i++) out[i] = re[i]! ** 2 + im[i]! ** 2;
  return out;
}

/** Mouth openness and shape per video frame from the sound: energy, the open-vowel band (500-1100 Hz), the round/closed band (150-450 Hz), the hiss band (above 3.5 kHz). */
export function visemesFromAudio(wav: Uint8Array, opts: { fps: number }): AudioViseme[] {
  const clip = decodeWavClip(wav);
  if (!clip || opts.fps <= 0) return [];
  const { samples: x, sampleRate: sr } = clip;
  const frames = Math.floor((x.length / sr) * opts.fps);
  const hop = sr / opts.fps, win = Math.max(8, Math.round(sr * WINDOW_S));
  let size = 1; while (size < win) size <<= 1;
  const hann = Float32Array.from({ length: win }, (_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (win - 1)));
  const band = (sp: Float64Array, lo: number, hi: number) => {
    let sum = 0;
    for (let i = 0; i < sp.length; i++) { const f = (i * sr) / size; if (f > lo && f < hi) sum += sp[i]!; }
    return sum;
  };
  const raw = new Float64Array(frames), lowShare = new Float64Array(frames), hissShare = new Float64Array(frames);
  const seg = new Float32Array(win);
  for (let i = 0; i < frames; i++) {
    const centre = Math.round(i * hop + hop / 2 + sr * LEAD_S), start = centre - (win >> 1);
    let energy = 0;
    for (let k = 0; k < win; k++) { const v = x[start + k] ?? 0; seg[k] = v * hann[k]!; energy += v * v; }
    const sp = powerSpectrum(seg, size), total = sp.reduce((a, b) => a + b, 0) + 1e-9;
    const f1 = band(sp, 500, 1100) / total, lo = band(sp, 150, 450) / total, hi = band(sp, 3500, Infinity) / total;
    raw[i] = Math.sqrt(energy / win) * (0.55 + 1.2 * f1) * (1 - 0.75 * Math.min(1, hi * 2.5));
    lowShare[i] = Math.min(1, lo * 1.6); hissShare[i] = Math.min(1, hi * 2.5);
  }
  const sorted = [...raw].sort((a, b) => a - b);
  const ref = (sorted[Math.floor(frames * 0.92)] ?? 0) + 1e-6;
  let held = 0;
  const out: AudioViseme[] = [];
  for (let i = 0; i < frames; i++) {
    let open = Math.min(1, raw[i]! / ref);
    open = open < 0.07 ? 0 : open ** 0.7;
    held = open > held ? open : held * 0.45 + open * 0.55;   // fast attack, short release
    if (held < 0.05) held = 0;
    out.push({ t: i / opts.fps, letter: shapeFor(held, lowShare[i]!, hissShare[i]!), openness: held });
  }
  return out;
}

function shapeFor(open: number, low: number, hiss: number): Letter {
  if (open <= 0) return "A";
  if (hiss > 0.5 && open < 0.7) return "B";
  if (low > 0.6 && open < 0.6) return "F";
  if (open < 0.2) return "B";
  if (open > 0.66) return "D";
  return low > 0.35 ? "E" : "C";
}

export type VisemeSource = { source: "timings" | "audio" | "none"; visemes: Viseme[] };
/** Timings when the voice gave any, else the sound itself, else nothing (the caller keeps the idle loop). */
export function visemesFor(input: { timings?: PhoneTiming[]; wav?: Uint8Array; fps: number }): VisemeSource {
  if (input.timings?.length) return { source: "timings", visemes: visemesFromTimings(input.timings) };
  if (input.wav) {
    const visemes = visemesFromAudio(input.wav, { fps: input.fps });
    if (visemes.length) return { source: "audio", visemes };
  }
  return { source: "none", visemes: [] };
}
