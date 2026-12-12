import type { TranscriptEvent } from "@/lib/duplexSession";
import { SttSession, decodeWav } from "@/lib/sttSession";
import { synthesizeSpeech } from "@/lib/tts";

const TARGET_SAMPLE_RATE = 16000;

type SttSend = (msg: any) => void;

/**
 * Builds the transcriber adapter for the duplex session. `create` receives a
 * send callback and returns an object with pushPcm and close. Events emitted
 * between pushes are buffered and returned by the next push call.
 */
export function makeTranscriber(
  create: (send: SttSend) => { pushPcm(samples: Float32Array): void; close(): void } = (
    send,
  ) =>
    new SttSession(
      { sampleRate: 16000, silenceTimeoutS: 0.75, partialIntervalS: 0.5 },
      send,
    ),
): { push(pcm: Int16Array): TranscriptEvent[]; close(): void } {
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
      case "partial":
        buffer.push({ type: "partial", text: String(msg.v ?? "") });
        return;
      case "final":
        buffer.push({ type: "final", text: String(msg.v ?? "") });
        return;
      default:
        return;
    }
  };

  const session = create(send);

  return {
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

/** Reads the whole stream into a single Uint8Array. */
async function readAll(stream: ReadableStream<Uint8Array>): Promise<Uint8Array> {
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value) {
      chunks.push(value);
      total += value.length;
    }
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.length;
  }
  return out;
}

/** Linear resampling to the target sample rate. */
function resampleLinear(samples: Float32Array, fromRate: number, toRate: number): Float32Array {
  if (fromRate === toRate || samples.length === 0) return samples;
  const ratio = fromRate / toRate;
  const outLength = Math.max(1, Math.floor(samples.length / ratio));
  const out = new Float32Array(outLength);
  for (let i = 0; i < outLength; i++) {
    const srcPos = i * ratio;
    const idx = Math.floor(srcPos);
    const frac = srcPos - idx;
    const a = samples[idx] ?? 0;
    const b = (idx + 1 < samples.length ? samples[idx + 1] : a) ?? 0;
    out[i] = a + (b - a) * frac;
  }
  return out;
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
 * Builds the synthesizer adapter. Returns a function that takes a sentence and
 * resolves to Int16 PCM at 16 kHz. Throws when the speech engine fails.
 */
export function makeSynthesizer(
  synth: typeof synthesizeSpeech = synthesizeSpeech,
): (sentence: string) => Promise<Int16Array> {
  return async (sentence: string): Promise<Int16Array> => {
    const result = await synth(sentence);
    if (!result.ok) {
      throw new Error("Speech output is unavailable. Check the speech engine and try again.");
    }
    const bytes = await readAll(result.value.stream);
    const decoded = decodeWav(bytes);
    const resampled = resampleLinear(decoded.samples, decoded.sampleRate, TARGET_SAMPLE_RATE);
    return toInt16(resampled);
  };
}
