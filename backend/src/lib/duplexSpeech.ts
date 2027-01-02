import type { TranscriptEvent } from "@/lib/duplexSession";
import { SttSession, endpointerNow, type SttSessionConfig } from "@/lib/sttSession";
import type { WaitAdapter } from "@/lib/learnedWait";
import { isStackConfigured } from "@/lib/stackEngine";
import { synthesizeSpeech } from "@/lib/tts";
import { makeLeveler } from "@/lib/voiceLevel";

const TARGET_SAMPLE_RATE = 16000;

/** A person talking to a robot is waiting for it: a finished sentence ends the turn after 0.35 s of silence, not 0.5 (measured 2026-12-20). */
/** A line to a robot is ended after 12 s at the latest. Seen on a robot on 2027-01-02: with a television on, "speech started" came and
 * no end ever did, so a request after the wake word got no answer before the robot closed the session at 23 s. Lines that did end ran
 * 0.6 to 9.5 s. This bounds the wait; it does not separate the person's voice from the television's. */
export const DUPLEX_MAX_LINE_S = 12;
export const DUPLEX_STT_CONFIG = { sampleRate: 16000, silenceTimeoutS: 0.75, partialIntervalS: 0.5, sentenceCommitS: 0.35, edgeSilenceS: 0.1, maxSpeechS: DUPLEX_MAX_LINE_S, foreground: true };

type SttSend = (msg: any) => void;

/** With the end-of-turn model on, a pause is judged by meaning: the same short base and hold the web microphone uses. */
export function duplexSttConfig(): SttSessionConfig {
  const endpointer = isStackConfigured() ? endpointerNow() : null;
  return endpointer ? { ...DUPLEX_STT_CONFIG, silenceTimeoutS: 0.4, endpointing: { endpointer, holdS: 0.8 } } : { ...DUPLEX_STT_CONFIG };
}

/**
 * Builds the transcriber adapter for the duplex session. `create` receives a
 * send callback and returns an object with pushPcm and close. Events emitted
 * between pushes are buffered and returned by the next push call.
 */
export function makeTranscriber(
  create?: (send: SttSend) => { pushPcm(samples: Float32Array): void; end?(): void; wake?(): void; close(): void },
  adapt?: WaitAdapter,
): { push(pcm: Int16Array): TranscriptEvent[]; end(): void; wake(): void; close(): void } {
  let buffer: TranscriptEvent[] = [];
  let wasSpeaking = false;

  const send: SttSend = (msg: any) => {
    if (!msg || typeof msg !== "object") return;
    switch (msg.t) {
      case "vad": {
        if (msg.speaking && !wasSpeaking) {
          wasSpeaking = true;
          buffer.push({ type: "speechStart" });
        } else if (!msg.speaking && wasSpeaking) {
          wasSpeaking = false;
          buffer.push({ type: "speechEnd" });
        }
        return;
      }
      // FEEL-1: sound with no words; a listen over a paused reply carries no heard_sound and says nothing.
      case "no_speech":
        if (msg.heard_sound === true) buffer.push({ type: "unheard" });
        return;
      case "partial":
        buffer.push({ type: "partial", text: String(msg.v ?? ""), ...(msg.edge === true ? { edge: true } : {}) });
        return;
      case "final":
        buffer.push({ type: "final", text: String(msg.v ?? ""), ...(msg.background_only === true ? { backgroundOnly: true } : {}) });
        return;
      case "hold":
        buffer.push({ type: "hold" });
        return;
      default:
        return;
    }
  };

  const session = create ? create(send) : new SttSession({ ...duplexSttConfig(), ...(adapt ? { adapt } : {}) }, send);

  return {
    /** The recording fed so far is over: the line in progress ends now, with no wait for a pause. Its events come with the next push. */
    end(): void { session.end?.(); },
    /** A person just woke the robot: the line that follows ends when their voice stops, with or without a learned background. */
    wake(): void { session.wake?.(); },
    push(pcm: Int16Array): TranscriptEvent[] {
      const samples = new Float32Array(pcm.length);
      for (let i = 0; i < pcm.length; i++) {
        samples[i] = (pcm[i] ?? 0) / 32768;
      }
      session.pushPcm(samples);
      const events = buffer;
      buffer = [];
      return events;
    },
    close() {
      session.close();
    },
  };
}

/** What the RIFF header told us about the audio that follows it. */
type WavInfo = {
  sampleRate: number;
  /** Absolute byte offset where PCM samples begin. */
  dataOffset: number;
};

/** Reads four ASCII bytes at an offset. */
function readTag(bytes: Uint8Array, off: number): string {
  let out = "";
  for (let i = 0; i < 4; i++) out += String.fromCharCode(bytes[off + i] ?? 0);
  return out;
}

/**
 * Walks the RIFF chunks in the bytes we have so far. Returns null while the
 * header is still incomplete, so the caller can wait for more bytes instead of
 * guessing. A streaming WAV often declares a data size it has not written yet
 * (frequently 0xFFFFFFFF), which is treated as "everything that follows".
 */
function parseWavHeader(bytes: Uint8Array): WavInfo | null {
  if (bytes.length < 12) return null;
  if (readTag(bytes, 0) !== "RIFF" || readTag(bytes, 8) !== "WAVE") {
    throw new Error("not a RIFF/WAVE stream");
  }
  let off = 12;
  let sampleRate = 0;
  let channels = 0;
  let bitsPerSample = 0;
  let dataOffset = -1;
  while (off + 8 <= bytes.length) {
    const id = readTag(bytes, off);
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const size = view.getUint32(off + 4, true);
    const body = off + 8;
    if (id === "fmt ") {
      if (body + 16 > bytes.length) return null;
      channels = view.getUint16(body + 2, true);
      sampleRate = view.getUint32(body + 4, true);
      bitsPerSample = view.getUint16(body + 14, true);
    } else if (id === "data") {
      dataOffset = body;
      // 0xFFFFFFFF means the writer did not know the length yet.
      break;
    }
    off = body + size + (size % 2);
  }
  if (dataOffset < 0) return null;
  if (bitsPerSample !== 16 || channels !== 1) {
    throw new Error(`only 16-bit mono WAV is supported (got ${bitsPerSample}-bit, ${channels}ch)`);
  }
  return { sampleRate, dataOffset };
}

/** Converts float samples in [-1, 1] to clamped Int16 PCM. */
function toInt16(samples: Float32Array): Int16Array {
  const out = new Int16Array(samples.length);
  for (let i = 0; i < samples.length; i++) {
    const v = Math.round(Math.max(-1, Math.min(1, samples[i] ?? 0)) * 32767);
    out[i] = v;
  }
  return out;
}

/**
 * Linear resampler that keeps its position across calls, so feeding it chunk
 * after chunk gives exactly the samples one whole buffer would have given.
 */
function createResampler(fromRate: number, toRate: number) {
  const ratio = fromRate === toRate ? 1 : fromRate / toRate;
  let source: Float32Array = new Float32Array(0);
  let emitted = 0;

  return {
    /** Append decoded source samples and return every output they unlock. */
    push(samples: Float32Array): Float32Array {
      if (samples.length === 0) return new Float32Array(0);
      const grown = new Float32Array(source.length + samples.length);
      grown.set(source, 0);
      grown.set(samples, source.length);
      source = grown;
      const out: number[] = [];
      // Keep the last sample back until either the next one arrives or the end flushes.
      while (emitted * ratio + 1 < source.length) {
        const srcPos = emitted * ratio;
        const idx = Math.floor(srcPos);
        const frac = srcPos - idx;
        const a = source[idx] ?? 0;
        const b = source[idx + 1] ?? a;
        out.push(a + (b - a) * frac);
        emitted += 1;
      }
      return Float32Array.from(out);
    },
    /** Emit whatever is left once the stream is over, clamping the last sample. */
    flush(): Float32Array {
      const out: number[] = [];
      while (emitted * ratio < source.length) {
        const srcPos = emitted * ratio;
        const idx = Math.floor(srcPos);
        const frac = srcPos - idx;
        const a = source[idx] ?? 0;
        const b = (idx + 1 < source.length ? source[idx + 1] : a) ?? 0;
        out.push(a + (b - a) * frac);
        emitted += 1;
      }
      return Float32Array.from(out);
    },
  };
}

/** Decodes little endian PCM16 bytes into normalized floats, keeping a stray odd byte behind. */
function decodePcm(bytes: Uint8Array): { samples: Float32Array; rest: Uint8Array } {
  const pairs = Math.floor(bytes.length / 2);
  const samples = new Float32Array(pairs);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  for (let i = 0; i < pairs; i++) {
    const s = view.getInt16(i * 2, true);
    samples[i] = s < 0 ? s / 0x8000 : s / 0x7fff;
  }
  return { samples, rest: bytes.subarray(pairs * 2) };
}

/** A sentence of audio: frames as they arrive, plus a way to tear the stream down early. */
export type SpeechFrames = AsyncIterable<Int16Array> & { cancel(): Promise<void> };

/**
 * Builds the synthesizer adapter. Each sentence yields Int16 frames at 16 kHz
 * as soon as they arrive, so playback can start before the engine is done.
 * Throws when the speech engine fails.
 */
export function makeSynthesizer(
  synth: typeof synthesizeSpeech = synthesizeSpeech,
  voice?: () => string | undefined,
): (sentence: string) => SpeechFrames {
  return (sentence: string): SpeechFrames => {
    const request = synth(sentence, voice?.());
    let reader: { cancel(): Promise<void>; releaseLock(): void } | null = null;
    let stopped = false;

    async function* run(): AsyncGenerator<Int16Array, void, undefined> {
      const result = await request;
      if (!result.ok) {
        throw new Error("Speech output is unavailable. Check the speech engine and try again.");
      }
      const active = result.value.stream.getReader();
      reader = active;
      if (stopped) {
        await active.cancel().catch(() => undefined);
        return;
      }
      let pending: Uint8Array = new Uint8Array(0);
      let resampler: ReturnType<typeof createResampler> | null = null;
      const leveler = makeLeveler(voice?.() ?? "default");
      try {
        for (;;) {
          const { done, value } = await active.read();
          if (done) break;
          if (!value || value.length === 0) continue;
          pending =
            pending.length === 0
              ? value
              : (() => {
                  const merged = new Uint8Array(pending.length + value.length);
                  merged.set(pending, 0);
                  merged.set(value, pending.length);
                  return merged;
                })();
          if (resampler === null) {
            const parsed = parseWavHeader(pending);
            if (parsed === null) continue;
            resampler = createResampler(parsed.sampleRate, TARGET_SAMPLE_RATE);
            pending = pending.subarray(parsed.dataOffset);
          }
          const decoded = decodePcm(pending);
          pending = decoded.rest;
          const decoder = resampler;
          const out = leveler(decoder.push(decoded.samples));
          if (out.length > 0) yield toInt16(out);
        }
        const tailSource = resampler;
        if (tailSource !== null) {
          const tail = leveler(tailSource.flush());
          if (tail.length > 0) yield toInt16(tail);
        }
      } finally {
        // Handing the stream back early must tear the engine connection down too.
        await active.cancel().catch(() => undefined);
        active.releaseLock();
      }
    }

    const iterator = run();
    return {
      [Symbol.asyncIterator]() {
        return iterator;
      },
      async cancel() {
        stopped = true;
        const active = reader;
        reader = null;
        if (active) await active.cancel().catch(() => undefined);
      },
    };
  };
}

/** COMPANION-PROMPT-01: finished audio for the fixed holding lines ("Hm, hang on."), kept in memory per voice, so a holding line costs no synthesis when it is spoken.
 * Keyed by voice and text, so a changed voice never plays an old voice's audio; a restarted speech engine only empties nothing here, the next warm refills what is missing. */
const holdingAudioStore = new Map<string, Int16Array[]>();
export const holdingAudio = {
  get: (key: string): Int16Array[] | undefined => holdingAudioStore.get(key),
  set: (key: string, frames: Int16Array[]): void => { holdingAudioStore.set(key, frames); },
  has: (key: string): boolean => holdingAudioStore.has(key),
  clear: (): void => holdingAudioStore.clear(),
  size: (): number => holdingAudioStore.size,
};

/** Drops the quiet lead-in of a clip (the engine starts about 0.4 s late), keeping a short run-up so the first sound is not clipped. */
export function trimLeadingSilence(chunks: readonly Int16Array[], sampleRate = TARGET_SAMPLE_RATE, keepMs = 30, quiet = 0.02 * 32768): Int16Array[] {
  const all = new Int16Array(chunks.reduce((n, c) => n + c.length, 0));
  let at = 0;
  for (const c of chunks) { all.set(c, at); at += c.length; }
  let first = 0;
  while (first < all.length && Math.abs(all[first]!) < quiet) first++;
  const start = Math.max(0, first - Math.round((keepMs / 1000) * sampleRate));
  return all.length === 0 ? [] : [all.subarray(start)];
}

/** Plays stored frames as a sentence of speech. */
export function framesOf(chunks: readonly Int16Array[]): SpeechFrames {
  let stopped = false;
  async function* run(): AsyncGenerator<Int16Array, void, undefined> { for (const c of chunks) { if (stopped) return; yield c; } }
  const iterator = run();
  return { [Symbol.asyncIterator]() { return iterator; }, async cancel() { stopped = true; } };
}

/** Reads a sentence of speech to the end. */
export async function collectFrames(frames: SpeechFrames): Promise<Int16Array[]> {
  const out: Int16Array[] = [];
  for await (const chunk of frames) out.push(chunk);
  return out;
}
