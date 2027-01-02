import { describe, expect, test } from "bun:test";

import { createDuplexSession, type DuplexDeps } from "@/lib/duplexSession";
import { decodeWav } from "@/lib/sttSession";

const SAMPLE_RATE = 16000;
const FRAME_MS = 20;
const FRAME_SAMPLES = (SAMPLE_RATE * FRAME_MS) / 1000; // 320 samples per mic frame

/** Build a 16-bit mono WAV with a chosen "data" chunk size field. */
function buildWav(samples: number[], dataSizeField: number, trailingByte?: number): Uint8Array {
  const pcmBytes = samples.length * 2;
  const extra = trailingByte === undefined ? 0 : 1;
  const buf = new ArrayBuffer(44 + pcmBytes + extra);
  const view = new DataView(buf);
  const bytes = new Uint8Array(buf);
  const writeStr = (off: number, s: string) => {
    for (let i = 0; i < s.length; i += 1) view.setUint8(off + i, s.charCodeAt(i));
  };
  writeStr(0, "RIFF");
  view.setUint32(4, 36 + pcmBytes + extra, true);
  writeStr(8, "WAVE");
  writeStr(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, 1, true); // mono
  view.setUint32(24, SAMPLE_RATE, true);
  view.setUint32(28, SAMPLE_RATE * 2, true); // byte rate
  view.setUint16(32, 2, true); // block align
  view.setUint16(34, 16, true); // bits per sample
  writeStr(36, "data");
  view.setUint32(40, dataSizeField, true);
  let off = 44;
  for (const s of samples) {
    view.setInt16(off, s, true);
    off += 2;
  }
  if (trailingByte !== undefined) view.setUint8(off, trailingByte);
  return bytes;
}

describe("decodeWav streaming WAV crash fixes", () => {
  test("data chunk size 0xFFFFFFFF decodes the samples actually present", () => {
    const samples = [1000, -1000, 32767, -32768];
    const wav = buildWav(samples, 0xffffffff);
    const decoded = decodeWav(wav);
    expect(decoded.sampleRate).toBe(SAMPLE_RATE);
    expect(decoded.samples.length).toBe(4);
    for (let i = 0; i < samples.length; i += 1) {
      const s = samples[i]!;
      const expected = s < 0 ? s / 0x8000 : s / 0x7fff;
      expect(decoded.samples[i]).toBeCloseTo(expected, 5);
    }
  });

  test("data chunk size larger than the file by a few bytes still decodes", () => {
    const samples = [512, -512, 1024];
    const wav = buildWav(samples, samples.length * 2 + 6);
    const decoded = decodeWav(wav);
    expect(decoded.samples.length).toBe(3);
    expect(decoded.samples[0]).toBeCloseTo(512 / 0x7fff, 5);
  });

  test("an odd trailing byte is ignored instead of crashing", () => {
    const samples = [2048, -2048, 4096, -4096];
    // Declared data size covers all four samples plus one stray byte.
    const wav = buildWav(samples, samples.length * 2 + 1, 0x5a);
    const decoded = decodeWav(wav);
    expect(decoded.samples.length).toBe(4);
    expect(decoded.samples[3]).toBeCloseTo(-4096 / 0x8000, 5);
  });
});

type TranscriptEvent =
  | { type: "speechStart" }
  | { type: "speechEnd" }
  | { type: "partial"; text: string }
  | { type: "final"; text: string };

type SentMsg =
  | { type: "listen"; reason: "reply_expected"; seconds: number }
  | { type: "trace"; on: boolean; id?: string }
  | { type: "hearing_help"; on: boolean; reason: string }
  | Uint8Array
  | { type: "audio"; generation: number }
  | { type: "flush"; generation: number; fade_ms: number }
  | { type: "transcript"; role: "user" | "assistant"; text: string; final: boolean }
  | { type: "state"; value: "listening" | "thinking" | "speaking" }
  | { type: "look" }
  | { type: "command"; name: string }
  | { type: "cue"; cue: "notice" | "offer" | "relax"; bearing_rad?: number }
  | { type: "cue"; cue: "mood"; mood: string }
  | { type: "cue"; cue: "go_on" };

function micFrame(amplitude = 4000): Int16Array {
  const frame = new Int16Array(FRAME_SAMPLES);
  for (let i = 0; i < frame.length; i += 1) frame[i] = amplitude;
  return frame;
}

async function settle(): Promise<void> {
  await new Promise<void>((resolve) => setTimeout(resolve, 0));
}

describe("duplex session reply failure recovery", () => {
  test("a throwing synthesize does not reject, flushes, returns to listening, and the next turn works", async () => {
    let clock = 0;
    const sent: SentMsg[] = [];
    const transcriptScript: TranscriptEvent[][] = [
      [{ type: "final", text: "first question" }],
      [],
      [],
      [],
      [],
      [{ type: "final", text: "second question" }],
      [],
      [],
      [],
      [],
    ];
    let pushCount = 0;
    const transcribe = {
      push(_pcm: Int16Array): TranscriptEvent[] {
        const batch = transcriptScript[pushCount];
        pushCount += 1;
        return batch ? [...batch] : [];
      },
    };

    async function* reply(text: string, _history: { role: "user" | "assistant"; text: string }[]) {
      void text;
      yield "First answer sentence.";
      yield "Second answer sentence.";
    }

    // Synthesize throws on the very first call, then works normally.
    let synthCalls = 0;
    function synthesize(sentence: string): AsyncIterable<Int16Array> {
      void sentence;
      synthCalls += 1;
      const attempt = synthCalls;
      return {
        async *[Symbol.asyncIterator]() {
          if (attempt === 1) throw new Error("synth engine exploded");
          yield new Int16Array(300 * (SAMPLE_RATE / 1000));
        },
      };
    }

    const deps: DuplexDeps = {
      transcribe,
      reply,
      synthesize,
      now: () => clock,
    };
    const session = createDuplexSession(deps, (msg) => sent.push(msg));

    // Turn one: reply starts, synthesize throws immediately.
    for (let i = 0; i < 5; i += 1) {
      clock += FRAME_MS / 1000;
      session.audio(micFrame());
      session.tick();
      await settle();
    }

    // No unhandled rejection happened (the run would have failed otherwise).
    const flushes = sent.filter(
      (msg): msg is { type: "flush"; generation: number; fade_ms: number } =>
        !(msg instanceof Uint8Array) && msg.type === "flush",
    );
    expect(flushes.length).toBeGreaterThan(0);

    const states = sent.filter(
      (msg): msg is { type: "state"; value: "listening" | "thinking" | "speaking" } =>
        !(msg instanceof Uint8Array) && msg.type === "state",
    );
    // After the failure the session must be back in listening.
    expect(states[states.length - 1]?.value).toBe("listening");

    // Turn two: a fresh final transcript drives a fully working reply.
    for (let i = 0; i < 5; i += 1) {
      clock += FRAME_MS / 1000;
      session.audio(micFrame());
      session.tick();
      await settle();
    }

    const audioChunks = sent.filter((msg): msg is Uint8Array => msg instanceof Uint8Array);
    expect(audioChunks.length).toBeGreaterThan(0);
    expect(synthCalls).toBeGreaterThan(1);
    session.close();
  });
});
