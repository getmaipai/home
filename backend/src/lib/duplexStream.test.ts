import { describe, expect, test } from "bun:test";

import { createDuplexSession, type DuplexDeps } from "@/lib/duplexSession";
import { makeSynthesizer } from "@/lib/duplexSpeech";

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

const SAMPLE_RATE = 16000;
const FRAME_MS = 20;
const FRAME_SAMPLES = (SAMPLE_RATE * FRAME_MS) / 1000; // 320 samples per mic frame

/** Deterministic mic frame at a fixed amplitude so levelDb is predictable. */
function micFrame(amplitude = 4000): Int16Array {
  const frame = new Int16Array(FRAME_SAMPLES);
  for (let i = 0; i < frame.length; i += 1) frame[i] = amplitude;
  return frame;
}

/** Let pending promises and async generator steps run before asserting. */
async function settle(): Promise<void> {
  for (let i = 0; i < 4; i += 1) await new Promise<void>((resolve) => setTimeout(resolve, 0));
}

function concat(list: Int16Array[]): Int16Array {
  let total = 0;
  for (const part of list) total += part.length;
  const out = new Int16Array(total);
  let offset = 0;
  for (const part of list) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

function audioBytes(sent: SentMsg[]): Uint8Array[] {
  return sent.filter((msg): msg is Uint8Array => msg instanceof Uint8Array);
}

function totalAudioMs(chunks: Uint8Array[]): number {
  let bytes = 0;
  for (const chunk of chunks) bytes += chunk.byteLength;
  return (bytes / 2 / SAMPLE_RATE) * 1000;
}

/** A hand-driven WAV stream: the test decides when each chunk lands. */
type ManualWav = {
  stream: ReadableStream<Uint8Array>;
  /** Push one raw chunk into the stream. */
  push(chunk: Uint8Array): void;
  /** Close the stream. */
  end(): void;
  closed(): boolean;
  /** How many times the source was cancelled by its consumer. */
  cancels(): number;
};

function manualWav(): ManualWav {
  let controller: ReadableStreamDefaultController<Uint8Array> | null = null;
  let ended = false;
  let cancels = 0;
  const stream = new ReadableStream<Uint8Array>({
    start(c) {
      controller = c;
    },
    cancel() {
      cancels += 1;
    },
  });
  return {
    stream,
    push(chunk) {
      try {
        controller?.enqueue(chunk);
      } catch {
        // The consumer already tore the stream down.
      }
    },
    end() {
      if (ended) return;
      ended = true;
      controller?.close();
    },
    closed() {
      return ended;
    },
    cancels() {
      return cancels;
    },
  };
}

/** The 44 byte RIFF/WAVE header for 16 bit mono audio, with a chosen data size field. */
function wavHeader(dataSizeField: number): Uint8Array {
  const buf = new ArrayBuffer(44);
  const view = new DataView(buf);
  const writeStr = (off: number, s: string) => {
    for (let i = 0; i < s.length; i += 1) view.setUint8(off + i, s.charCodeAt(i));
  };
  writeStr(0, "RIFF");
  view.setUint32(4, 36, true);
  writeStr(8, "WAVE");
  writeStr(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, 1, true); // mono
  view.setUint32(24, SAMPLE_RATE, true);
  view.setUint32(28, SAMPLE_RATE * 2, true);
  view.setUint16(32, 2, true); // block align
  view.setUint16(34, 16, true); // bits per sample
  writeStr(36, "data");
  view.setUint32(40, dataSizeField, true);
  return new Uint8Array(buf);
}

/** Raw little endian PCM16 bytes for the given samples. */
function pcmBytes(samples: Int16Array): Uint8Array {
  const out = new Uint8Array(samples.length * 2);
  const view = new DataView(out.buffer);
  for (let i = 0; i < samples.length; i += 1) view.setInt16(i * 2, samples[i] ?? 0, true);
  return out;
}

/** Split bytes into pieces of the given size, the last piece taking the remainder. */
function sliceBytes(bytes: Uint8Array, size: number): Uint8Array[] {
  const out: Uint8Array[] = [];
  for (let off = 0; off < bytes.length; off += size) out.push(bytes.subarray(off, off + size));
  return out;
}

/** A synthesizer wired to a fake engine result for one stream. */
function synthOver(stream: ReadableStream<Uint8Array>) {
  return makeSynthesizer(
    (async () => ({ ok: true as const, value: { stream, contentType: "audio/wav" } })) as any,
  );
}

/** Ramp samples so interpolation differences show up clearly. */
function ramp(count: number): Int16Array {
  const out = new Int16Array(count);
  for (let i = 0; i < count; i += 1) out[i] = Math.round(Math.sin(i / 7) * 20000);
  return out;
}

type FakeOptions = {
  transcriptScript?: TranscriptEvent[][];
  sentences?: string[];
  /** Builds the async iterable handed back for one sentence. */
  synthesize?: (sentence: string, index: number) => AsyncIterable<Int16Array>;
};

function makeFakes(options: FakeOptions = {}) {
  const { transcriptScript = [], sentences = [] } = options;
  let clock = 0;
  const sent: SentMsg[] = [];
  const replyHistory: { role: "user" | "assistant"; text: string }[][] = [];
  let pushCount = 0;
  let synthIndex = 0;

  const transcribe = {
    push(_pcm: Int16Array): TranscriptEvent[] {
      const batch = transcriptScript[pushCount];
      pushCount += 1;
      return batch ? [...batch] : [];
    },
  };

  async function* reply(text: string, history: { role: "user" | "assistant"; text: string }[]) {
    replyHistory.push(history.map((entry) => ({ ...entry })));
    void text;
    for (const sentence of sentences) yield sentence;
  }

  const defaultSynthesize = (_sentence: string, _index: number): AsyncIterable<Int16Array> => {
    return {
      async *[Symbol.asyncIterator]() {
        yield new Int16Array(300 * (SAMPLE_RATE / 1000));
      },
    };
  };
  const synthesizeFn = options.synthesize ?? defaultSynthesize;

  const deps: DuplexDeps = {
    transcribe,
    reply,
    synthesize(sentence) {
      const index = synthIndex;
      synthIndex += 1;
      return synthesizeFn(sentence, index);
    },
    now: () => clock,
  };

  return {
    deps,
    sent,
    replyHistory,
    synthCalls: () => synthIndex,
    advance(seconds: number) {
      clock += seconds;
    },
  };
}

describe("duplex streaming speech", () => {
  test("robot sleep request sends sleep only after goodbye audio is played", async () => {
    const fakes = makeFakes({ transcriptScript: [[{ type: "final", text: "go to sleep" }]], sentences: ["Goodbye. Going to sleep now."] });
    fakes.deps.sleepAfterGoodbye = true;
    const session = createDuplexSession(fakes.deps, (msg) => fakes.sent.push(msg));
    fakes.advance(FRAME_MS / 1000); session.audio(micFrame()); await settle();
    session.tick(); await settle();
    const audioGeneration = fakes.sent.find((msg) => !(msg instanceof Uint8Array) && msg.type === "audio");
    expect(audioGeneration && !(audioGeneration instanceof Uint8Array) && audioGeneration.type === "audio").toBe(true);
    expect(fakes.sent.some((msg) => !(msg instanceof Uint8Array) && msg.type === "command")).toBe(false);
    for (let i = 0; i < 30; i += 1) { fakes.advance(FRAME_MS / 1000); session.audio(micFrame()); session.tick(); await settle(); }
    expect(fakes.sent.some((msg) => !(msg instanceof Uint8Array) && msg.type === "command")).toBe(false);
    const gen = (audioGeneration as { generation: number }).generation;
    session.played(gen, 300);
    expect(fakes.sent.filter((msg) => !(msg instanceof Uint8Array) && msg.type === "command")).toEqual([{ type: "command", name: "sleep" }]);
    session.close();
  });

  test("the first binary audio goes out before the speech stream ends", async () => {
    const wav = manualWav();
    const fakes = makeFakes({
      transcriptScript: [[{ type: "final", text: "tell me about the kitchen" }]],
      sentences: ["First sentence here.", "Second sentence here."],
      synthesize: () =>
        synthOver(wav.stream)("x"),
    });
    const session = createDuplexSession(fakes.deps, (msg) => fakes.sent.push(msg));

    // Frame one starts the reply.
    fakes.advance(FRAME_MS / 1000);
    session.audio(micFrame());
    session.tick();
    await settle();

    // The header lands first, then a chunk of audio.
    wav.push(wavHeader(0xffffffff));
    wav.push(pcmBytes(ramp(800))); // 50 ms of audio
    await settle();
    fakes.advance(FRAME_MS / 1000);
    session.audio(micFrame());
    session.tick();
    await settle();

    const early = audioBytes(fakes.sent);
    expect(early.length).toBeGreaterThan(0);
    expect(totalAudioMs(early)).toBeLessThanOrEqual(200 + FRAME_MS);
    // The stream is still open: most of the audio has not arrived yet.
    expect(wav.closed()).toBe(false);

    // Finish the stream and let the rest pace out.
    wav.push(pcmBytes(ramp(800)));
    wav.end();
    await settle();
    for (let i = 0; i < 20; i += 1) {
      fakes.advance(FRAME_MS / 1000);
      session.audio(micFrame());
      session.tick();
      await settle();
    }
    expect(totalAudioMs(audioBytes(fakes.sent))).toBeGreaterThan(totalAudioMs(early));
    session.close();
  });

  test("odd sized chunks give the same samples as one buffer", async () => {
    const src = ramp(1001); // odd sample count leaves a stray byte behind
    const whole = concat([src]);
    const bytes = pcmBytes(src);
    const parts = [wavHeader(0xffffffff), ...sliceBytes(bytes, 7)];
    let head = 0;
    for (const part of parts) head += part.length;
    const joined = new Uint8Array(head);
    let cursor = 0;
    for (const part of parts) {
      joined.set(part, cursor);
      cursor += part.length;
    }

    // One delivery: header plus every byte in a single chunk.
    const oneShot = synthOver(new Response(joined).body!);
    const oneFrames: Int16Array[] = [];
    for await (const frame of oneShot("hello")) oneFrames.push(frame);

    // Many deliveries: odd chunk sizes so samples straddle chunk boundaries.
    const drip = new ReadableStream<Uint8Array>({
      start(controller) {
        for (const part of parts) controller.enqueue(part);
        controller.close();
      },
    });
    const dripper = synthOver(drip);
    const dripFrames: Int16Array[] = [];
    for await (const frame of dripper("hello")) dripFrames.push(frame);

    expect(concat(dripFrames)).toEqual(concat(oneFrames));
    expect(concat(oneFrames).length).toBe(whole.length);
    expect(concat(oneFrames)[0]).toBe(whole[0]);
  });

  test("a cut cancels the speech stream", async () => {
    const wavs: ManualWav[] = [];
    const fakes = makeFakes({
      transcriptScript: [
        [{ type: "final", text: "read the summary" }],
        [],
        [],
        [{ type: "partial", text: "stop" }],
        [],
        [],
      ],
      sentences: ["Alpha beta gamma.", "Delta epsilon zeta.", "Eta theta iota."],
      synthesize: (_sentence, index) => {
        const wav = manualWav();
        wavs[index] = wav;
        return synthOver(wav.stream)("x");
      },
    });
    const session = createDuplexSession(fakes.deps, (msg) => fakes.sent.push(msg));

    for (let i = 0; i < 3; i += 1) {
      fakes.advance(FRAME_MS / 1000);
      session.audio(micFrame());
      session.tick();
      await settle();
    }
    // Feed the first sentences so their streams are live when the stop lands.
    for (const wav of wavs) {
      wav.push(wavHeader(0xffffffff));
      wav.push(pcmBytes(ramp(400)));
    }
    await settle();

    // The stop word arrives on the fourth frame and cuts the reply.
    fakes.advance(FRAME_MS / 1000);
    session.audio(micFrame());
    session.tick();
    await settle();

    {
      let c2 = 0;
      const s2 = new ReadableStream<Uint8Array>({
        start(ctrl) {
          ctrl.enqueue(wavHeader(0xffffffff));
          ctrl.enqueue(pcmBytes(ramp(16)));
          ctrl.close();
        },
        cancel() {
          c2 += 1;
        },
      });
      const wrap = {
        async *[Symbol.asyncIterator]() {
          yield* synthOver(s2)("x");
        },
      };
      const iter = wrap[Symbol.asyncIterator]();
      const first = await iter.next();
      expect(first.done).toBe(false);
      expect(first.value?.length).toBeGreaterThan(0);
      await iter.return!(undefined);
      await settle();
      // The generator finished on its own once the stream closed.
      expect(c2).toBe(0);
    }
    expect(wavs.length).toBeGreaterThanOrEqual(1);
    // The cut tore every live speech stream down.
    for (const wav of wavs) {
      expect(wav.cancels()).toBeGreaterThan(0);
    }

    // Keep feeding the cut sentence: no further sentence is ever synthesized.
    for (let i = 0; i < 20; i += 1) {
      fakes.advance(FRAME_MS / 1000);
      session.audio(micFrame());
      session.tick();
      await settle();
      for (const wav of wavs) wav.push(pcmBytes(ramp(400)));
    }
    expect(fakes.synthCalls()).toBe(1);
    session.close();
  });
});

describe("duplex stop word ends the reply", () => {
  test("five slow sentences: stop during the first ends the reply for good", async () => {
    const wavs: ManualWav[] = [];
    const fakes = makeFakes({
      transcriptScript: [
        [{ type: "final", text: "read me the long summary" }],
        [{ type: "partial", text: "stop" }],
        [],
        [],
        [],
        [],
        [],
      ],
      sentences: Array.from({ length: 5 }, (_, i) => `Sentence number ${i}.`),
      synthesize: (_sentence, index) => {
        const wav = manualWav();
        wavs[index] = wav;
        return {
          async *[Symbol.asyncIterator]() {
            yield* synthOver(wav.stream)("x");
          },
        };
      },
    });
    const session = createDuplexSession(fakes.deps, (msg) => fakes.sent.push(msg));

    // Two frames of audio for the first sentence, then the stop word.
    fakes.advance(FRAME_MS / 1000);
    session.audio(micFrame());
    session.tick();
    await settle();
    wavs[0]!.push(wavHeader(0xffffffff));
    wavs[0]!.push(pcmBytes(ramp(1600))); // 100 ms
    await settle();
    // Pace out what has arrived so there is audio in flight when the stop lands.
    session.tick();
    await settle();

    fakes.advance(FRAME_MS / 1000);
    session.audio(micFrame());
    session.tick();
    await settle();

    const flushIndex = fakes.sent.findIndex(
      (msg) => !(msg instanceof Uint8Array) && msg.type === "flush" && msg.fade_ms === 120,
    );
    expect(flushIndex).toBeGreaterThanOrEqual(0);
    const bytesAtFlush = audioBytes(fakes.sent).reduce((sum, chunk) => sum + chunk.byteLength, 0);

    // Run the clock twenty seconds past the stop, feeding each sentence as it is asked for.
    for (let i = 0; i < 100; i += 1) {
      fakes.advance(FRAME_MS / 1000);
      session.audio(micFrame());
      session.tick();
      await settle();
      for (const wav of wavs) {
        if (!wav || wav.closed()) continue;
        wav.push(pcmBytes(ramp(1600)));
      }
    }
    await settle();

    const afterFlush = fakes.sent.slice(flushIndex + 1);
    const trailing = audioBytes(afterFlush);
    const trailingBytes = trailing.reduce((sum, chunk) => sum + chunk.byteLength, 0);
    expect(trailingBytes).toBe(0);
    // Only the first sentence was ever synthesized.
    expect(fakes.synthCalls()).toBe(1);
    // The session is listening again.
    const states = afterFlush.filter(
      (msg): msg is { type: "state"; value: "listening" | "thinking" | "speaking" } =>
        !(msg instanceof Uint8Array) && msg.type === "state",
    );
    expect(states[states.length - 1]?.value).toBe("listening");
    expect(bytesAtFlush).toBeGreaterThan(0);
    session.close();
  });

  test("an Okay. then Stop. pair in two finals ends the reply", async () => {
    const wavs: ManualWav[] = [];
    const fakes = makeFakes({
      transcriptScript: [
        [{ type: "final", text: "explain the bridge project" }],
        [{ type: "speechStart" }],
        [],
        [{ type: "final", text: "Okay." }],
        [{ type: "final", text: "Stop." }],
        [],
        [],
        [],
      ],
      sentences: Array.from({ length: 5 }, (_, i) => `Sentence number ${i}.`),
      synthesize: (_sentence, index) => {
        const wav = manualWav();
        wavs[index] = wav;
        return {
          async *[Symbol.asyncIterator]() {
            yield* synthOver(wav.stream)("x");
          },
        };
      },
    });
    const session = createDuplexSession(fakes.deps, (msg) => fakes.sent.push(msg));

    fakes.advance(FRAME_MS / 1000);
    session.audio(micFrame());
    session.tick();
    await settle();
    wavs[0]!.push(wavHeader(0xffffffff));
    wavs[0]!.push(pcmBytes(ramp(1600)));
    await settle();

    for (let i = 0; i < 4; i += 1) {
      fakes.advance(FRAME_MS / 1000);
      session.audio(micFrame());
      session.tick();
      await settle();
      for (const wav of wavs) {
        if (!wav) continue;
        wav.push(pcmBytes(ramp(1600)));
      }
    }

    const flushIndex = fakes.sent.findIndex(
      (msg) => !(msg instanceof Uint8Array) && msg.type === "flush" && msg.fade_ms === 120,
    );
    expect(flushIndex).toBeGreaterThanOrEqual(0);

    for (let i = 0; i < 60; i += 1) {
      fakes.advance(FRAME_MS / 1000);
      session.audio(micFrame());
      session.tick();
      await settle();
      for (const wav of wavs) {
        if (!wav || wav.closed()) continue;
        wav.push(pcmBytes(ramp(1600)));
      }
    }
    await settle();

    const trailing = audioBytes(fakes.sent.slice(flushIndex + 1));
    expect(trailing.reduce((sum, chunk) => sum + chunk.byteLength, 0)).toBe(0);
    expect(fakes.synthCalls()).toBe(1);
    session.close();
  });

  test("a stop while sentences are already synthesized and queued ends the reply", async () => {
    const fakes = makeFakes({
      transcriptScript: [
        [{ type: "final", text: "read the summary" }],
        [],
        [],
        [{ type: "partial", text: "stop" }],
        [],
        [],
      ],
      sentences: Array.from({ length: 5 }, (_, i) => `Sentence number ${i}.`),
      synthesize: () => ({
        async *[Symbol.asyncIterator]() {
          // Five seconds of audio per sentence, delivered in one go.
          yield new Int16Array(5 * SAMPLE_RATE);
        },
      }),
    });
    const session = createDuplexSession(fakes.deps, (msg) => fakes.sent.push(msg));

    // Let every sentence land in the queue before the stop word.
    for (let i = 0; i < 3; i += 1) {
      fakes.advance(FRAME_MS / 1000);
      session.audio(micFrame());
      session.tick();
      await settle();
    }
    expect(fakes.synthCalls()).toBe(5);

    fakes.advance(FRAME_MS / 1000);
    session.audio(micFrame());
    session.tick();
    await settle();

    const flushIndex = fakes.sent.findIndex(
      (msg) => !(msg instanceof Uint8Array) && msg.type === "flush" && msg.fade_ms === 120,
    );
    expect(flushIndex).toBeGreaterThanOrEqual(0);
    const bytesAtFlush = audioBytes(fakes.sent.slice(0, flushIndex)).reduce(
      (sum, chunk) => sum + chunk.byteLength,
      0,
    );
    expect(bytesAtFlush).toBeGreaterThan(0);

    for (let i = 0; i < 100; i += 1) {
      fakes.advance(FRAME_MS / 1000);
      session.audio(micFrame());
      session.tick();
      await settle();
    }

    const trailing = audioBytes(fakes.sent.slice(flushIndex + 1));
    expect(trailing.reduce((sum, chunk) => sum + chunk.byteLength, 0)).toBe(0);
    session.close();
  });
});
