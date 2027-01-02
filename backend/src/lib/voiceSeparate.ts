// Voice separation for a busy room (docs/design/voice-separation-2027-01-01.md): ask the Stack to split one utterance
// into two voices, and use the waker's stream only when the voice match is strong and it holds enough of the clip. The waker
// sample is voice prints held in memory only (wakerSample.ts), never audio. Every threshold is in busyRoomThresholds.ts.
// Nothing here is logged.
import { BUSY_ROOM } from "./busyRoomThresholds";
import { getStackClient } from "./stackEngine";
import { transcribeUtterance } from "./stt";
import { noteSeparationMissing, saysNotInstalled } from "./voiceSeparateInstallAsk";
import { decodeWav, encodeWav } from "./sttSession";
import { makeWakerSample, type WakerSample } from "./wakerSample";

export type SeparateReply = { model_id: string; sample_rate: number; streams: Array<{ audio_base64: string; score: number | null; share: number }>; ms: number };
type SeparateBody = { audio_base64: string; reference_embeddings?: number[][] };
export type SeparateOutcome = { text: string; used: boolean; reason: "strong" | "weak" | "no_sample" | "too_long" | "unavailable" | "not_installed"; secondVoice: boolean | null; ms: number };
export type VoiceSeparatorDeps = {
  separate: (body: SeparateBody) => Promise<SeparateReply | null>;
  transcribe: (samples: Float32Array, sampleRate: number) => Promise<string>;
  now: () => number;
};
export type VoiceSeparator = {
  noteWaker(embedding: number[]): void;
  hasSample(): boolean;
  run(clip: Float32Array, text: string, opts?: { atCap?: boolean }): Promise<SeparateOutcome>;
  forget(): void;
};

const RATE = 16000;
const CALL_TIMEOUT_MS = 4000;
const VOICE_RMS = 0.01;
const VOICE_FRAME_S = 0.02;
const VOICE_MIN_S = 0.5;
const EDGE = 1e-9;

async function askStack(body: SeparateBody): Promise<SeparateReply | null> {
  const call = getStackClient().audioSeparate;
  if (!call) return null;
  try {
    return (await call(body, { timeoutMs: CALL_TIMEOUT_MS })).data ?? null;
  } catch (error) {
    if (saysNotInstalled(error)) noteSeparationMissing();
    throw error;
  }
}

/** Whether a separated stream holds real sound for at least half a second, so an empty stream is not taken for a voice. */
function holdsVoice(wavBase64: string): boolean {
  try {
    const { samples, sampleRate } = decodeWav(new Uint8Array(Buffer.from(wavBase64, "base64")));
    const frame = Math.max(1, Math.round(sampleRate * VOICE_FRAME_S));
    let loud = 0;
    for (let at = 0; at + frame <= samples.length; at += frame) {
      let sum = 0;
      for (let i = at; i < at + frame; i++) sum += samples[i]! * samples[i]!;
      if (Math.sqrt(sum / frame) > VOICE_RMS) loud++;
    }
    return loud * VOICE_FRAME_S >= VOICE_MIN_S;
  } catch { return false; }
}

/** The work's result, or null when it takes longer than `ms`: the line and the ones behind it do not wait on a slow transcriber. */
async function within<T>(work: Promise<T>, ms: number): Promise<T | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([work, new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), ms); })]);
  } finally { clearTimeout(timer); }
}

const encoded = (clip: Float32Array) => Buffer.from(encodeWav(clip, RATE)).toString("base64");

/** Whether a clip is one person talking: the smaller of its two separated streams holds almost none of it. No reply is no. */
export async function isOneVoice(clip: Float32Array, separate: VoiceSeparatorDeps["separate"] = askStack): Promise<boolean> {
  try {
    const shares = (await separate({ audio_base64: encoded(clip) }))?.streams?.map((stream) => stream.share);
    return shares?.length === 2 && shares.every((share) => Number.isFinite(share)) && Math.min(...shares) < BUSY_ROOM.ONE_VOICE_MAX_SHARE - EDGE;
  } catch { return false; }
}

export function makeVoiceSeparator(given: Partial<VoiceSeparatorDeps> & { sample?: () => WakerSample } = {}): VoiceSeparator {
  const deps: VoiceSeparatorDeps = { separate: given.separate ?? askStack, transcribe: given.transcribe ?? transcribeUtterance, now: given.now ?? Date.now };
  const own = makeWakerSample();
  const sample = given.sample ?? (() => own);

  async function separated(clip: Float32Array, text: string, opts?: { atCap?: boolean }): Promise<SeparateOutcome> {
    const keep = (reason: SeparateOutcome["reason"], secondVoice: boolean | null, ms: number): SeparateOutcome => ({ text, used: false, reason, secondVoice, ms });
    const references = sample().vectors();
    if (references.length === 0) return keep("no_sample", null, 0);
    if (opts?.atCap) return keep("too_long", null, 0);
    const started = deps.now();
    let reply: SeparateReply | null = null;
    try {
      reply = await deps.separate({ audio_base64: encoded(clip), reference_embeddings: references });
    } catch (error) {
      if (saysNotInstalled(error)) return keep("not_installed", null, deps.now() - started);
      reply = null;
    }
    const streams = reply?.streams;
    if (!Array.isArray(streams) || streams.length !== 2 || streams.some((s) => typeof s?.audio_base64 !== "string")) return keep("unavailable", null, deps.now() - started);
    const score = (n: number | null | undefined) => (typeof n === "number" && Number.isFinite(n) ? n : null);
    const [a, b] = [score(streams[0]!.score), score(streams[1]!.score)];
    const bestIsFirst = a !== null && (b === null || a >= b);
    const best = bestIsFirst ? a : b;
    const chosen = bestIsFirst || best === null ? streams[0]! : streams[1]!;
    const other = chosen === streams[0] ? streams[1]! : streams[0]!;
    const otherScore = (chosen === streams[0] ? b : a) ?? 0;
    // The Stack levels both streams alike, so sound in a stream says little: its share of the clip says whether it is a voice.
    const secondVoice = holdsVoice(other.audio_base64) && !(other.share < BUSY_ROOM.ONE_VOICE_MAX_SHARE);
    if (best === null || best < BUSY_ROOM.USE_MIN_MATCH - EDGE || best - otherScore < BUSY_ROOM.USE_MIN_GAP - EDGE) return keep("weak", secondVoice, deps.now() - started);
    // A matching voice that is hardly in the clip is someone far behind the others, not the person asking.
    if (!(chosen.share >= BUSY_ROOM.USE_MIN_SHARE - EDGE)) return keep("weak", secondVoice, deps.now() - started);
    try {
      const { samples, sampleRate } = decodeWav(new Uint8Array(Buffer.from(chosen.audio_base64, "base64")));
      const heard = await within(deps.transcribe(samples, sampleRate), BUSY_ROOM.TRANSCRIBE_TIMEOUT_MS);
      if (heard === null) return keep("unavailable", secondVoice, deps.now() - started);
      const words = heard.trim();
      if (!words) return keep("weak", secondVoice, deps.now() - started);
      sample().touch();
      return { text: words, used: true, reason: "strong", secondVoice, ms: deps.now() - started };
    } catch { return keep("weak", secondVoice, deps.now() - started); }
  }

  return {
    noteWaker: (embedding) => sample().add(embedding),
    hasSample: () => sample().vectors().length > 0,
    forget: () => sample().clear(),
    async run(clip, text, opts) {
      const outcome = await separated(clip, text, opts);
      if (outcome.reason === "strong" || outcome.reason === "weak") sample().judged(outcome.reason === "strong");
      return outcome;
    },
  };
}
