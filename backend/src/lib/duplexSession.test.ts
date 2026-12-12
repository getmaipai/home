import { describe, expect, test } from "bun:test";

import { createDuplexSession } from "@/lib/duplexSession";

type TranscriptEvent =
  | { type: "speechStart" }
  | { type: "speechEnd" }
  | { type: "partial"; text: string }
  | { type: "final"; text: string };

type SentMsg =
  | Uint8Array
  | { type: "audio"; generation: number }
  | { type: "flush"; generation: number; fade_ms: number }
  | { type: "transcript"; role: "user" | "assistant"; text: string; final: boolean }
  | { type: "state"; value: "listening" | "thinking" | "speaking" };

const SAMPLE_RATE = 16000;
const FRAME_MS = 20;
const FRAME_SAMPLES = (SAMPLE_RATE * FRAME_MS) / 1000; // 320 samples per mic frame

/** Deterministic mic frame at a fixed amplitude so levelDb is predictable. */
function micFrame(amplitude = 4000): Int16Array {
  const frame = new Int16Array(FRAME_SAMPLES);
  for (let i = 0; i < frame.length; i += 1) frame[i] = amplitude;
  return frame;
}

function pcmMs(pcm: Int16Array): number {
  return (pcm.length / SAMPLE_RATE) * 1000;
}

type FakeOptions = {
  /** Events replayed by transcribe.push, one batch per audio() call. */
  transcriptScript?: TranscriptEvent[][];
  /** Sentences yielded by reply(), consumed lazily. */
  sentences?: string[];
  /** Duration of each synthesized sentence in ms, cycled if shorter. */
  sentenceMs?: number[];
};

function makeFakes(options: FakeOptions = {}) {
  const { transcriptScript = [], sentences = [], sentenceMs = [300] } = options;
  let clock = 0;
  const sent: SentMsg[] = [];
  const replyHistory: { role: "user" | "assistant"; text: string }[][] = [];
  let pushCount = 0;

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

  let synthIndex = 0;
  function synthesize(sentence: string): AsyncIterable<Int16Array> {
    void sentence;
    const ms = sentenceMs[synthIndex % sentenceMs.length] ?? 300;
    synthIndex += 1;
    const samples = new Int16Array(Math.round((ms / 1000) * SAMPLE_RATE));
    return {
      async *[Symbol.asyncIterator]() {
        yield samples;
      },
    };
  }

  const deps = {
    transcribe,
    reply,
    synthesize,
    now: () => clock,
  };

  return {
    deps,
    sent,
    replyHistory,
    advance(seconds: number) {
      clock += seconds;
    },
    setClock(seconds: number) {
      clock = seconds;
    },
  };
}

function audioBytes(sent: SentMsg[]): Uint8Array[] {
  return sent.filter((msg): msg is Uint8Array => msg instanceof Uint8Array);
}

function totalAudioMs(chunks: Uint8Array[]): number {
  let bytes = 0;
  for (const chunk of chunks) bytes += chunk.byteLength;
  return (bytes / 2 / SAMPLE_RATE) * 1000;
}

/** Let pending promises and async generator steps run before asserting. */
async function settle(): Promise<void> {
  await new Promise<void>((resolve) => setTimeout(resolve, 0));
}

describe("duplex session", () => {
  test("pacing never sends more than 200 ms ahead of real time", async () => {
    const fakes = makeFakes({
      transcriptScript: [[{ type: "final", text: "tell me about the kitchen" }]],
      sentences: ["First sentence here.", "Second sentence here.", "Third sentence here."],
      sentenceMs: [400, 500, 300],
    });
    const session = createDuplexSession(fakes.deps, (msg) => fakes.sent.push(msg));

    // One second of mic frames at 20 ms spacing, ticking after every frame.
    for (let i = 0; i < 50; i += 1) {
      fakes.advance(FRAME_MS / 1000);
      session.audio(micFrame());
      session.tick();
      await settle();
    }

    const chunks = audioBytes(fakes.sent);
    expect(chunks.length).toBeGreaterThan(0);
    const sentMs = totalAudioMs(chunks);
    // The timeline starts at the first tick that had audio to send; allow the
    // full window plus one frame of slack for slice granularity.
    const elapsedMs = 50 * FRAME_MS;
    expect(sentMs).toBeLessThanOrEqual(elapsedMs + 200 + FRAME_MS);
    // And it must actually have paced out a meaningful amount of audio.
    expect(sentMs).toBeGreaterThan(400);
    session.close();
  });

  test("a stop word flushes and discards the rest", async () => {
    const fakes = makeFakes({
      transcriptScript: [
        [{ type: "final", text: "read the summary" }],
        [],
        [],
        [],
        [{ type: "partial", text: "stop" }],
        [],
        [],
        [],
      ],
      sentences: ["Alpha beta gamma.", "Delta epsilon zeta.", "Eta theta iota."],
      sentenceMs: [500, 500, 500],
    });
    const session = createDuplexSession(fakes.deps, (msg) => fakes.sent.push(msg));

    for (let i = 0; i < 4; i += 1) {
      fakes.advance(FRAME_MS / 1000);
      session.audio(micFrame());
      session.tick();
      await settle();
    }
    const beforeStop = audioBytes(fakes.sent).length;
    expect(beforeStop).toBeGreaterThan(0);

    // The stop word arrives on the fifth frame.
    fakes.advance(FRAME_MS / 1000);
    session.audio(micFrame());
    session.tick();

    const stopFlush = fakes.sent.find(
      (msg) =>
        !(msg instanceof Uint8Array) &&
        (msg as { type?: string }).type === "flush" &&
        (msg as { fade_ms?: number }).fade_ms === 120,
    );
    expect(stopFlush).toBeDefined();

    const chunksAtStop = audioBytes(fakes.sent).length;
    // Keep ticking well past the stop: nothing more should be sent.
    for (let i = 0; i < 20; i += 1) {
      fakes.advance(FRAME_MS / 1000);
      session.audio(micFrame());
      session.tick();
      await settle();
    }
    expect(audioBytes(fakes.sent).length).toBe(chunksAtStop);
    session.close();
  });

  test("a backchannel yeah during speech does not flush", async () => {
    const fakes = makeFakes({
      transcriptScript: [
        [{ type: "final", text: "explain the plan" }],
        [{ type: "speechStart" }, { type: "partial", text: "yeah" }],
        [{ type: "partial", text: "yeah" }],
        [{ type: "partial", text: "yeah" }],
        [{ type: "partial", text: "yeah" }],
        [{ type: "partial", text: "yeah" }],
        [{ type: "partial", text: "yeah" }],
        [{ type: "partial", text: "yeah" }],
        [{ type: "partial", text: "yeah" }],
        [{ type: "partial", text: "yeah" }],
        [{ type: "partial", text: "yeah" }],
        [{ type: "partial", text: "yeah" }],
      ],
      sentences: ["One two three.", "Four five six.", "Seven eight nine.", "Ten eleven twelve."],
      sentenceMs: [300, 300, 300, 300],
    });
    const session = createDuplexSession(fakes.deps, (msg) => fakes.sent.push(msg));

    // Twelve voiced frames plus the initial one: enough time for pressure to
    // build if the words were contentful.
    for (let i = 0; i < 13; i += 1) {
      fakes.advance(FRAME_MS / 1000);
      session.audio(micFrame());
      session.tick();
      await settle();
    }

    const trailFlushes = fakes.sent.filter(
      (msg) =>
        !(msg instanceof Uint8Array) &&
        (msg as { type?: string }).type === "flush" &&
        (msg as { fade_ms?: number }).fade_ms === 200,
    );
    expect(trailFlushes.length).toBe(0);
    // Audio kept flowing throughout.
    expect(totalAudioMs(audioBytes(fakes.sent))).toBeGreaterThan(200);
    session.close();
  });

  test("a cut reply keeps only played text in history", async () => {
    const fakes = makeFakes({
      transcriptScript: [
        [{ type: "final", text: "first question" }],
        [],
        [],
        [],
        [{ type: "partial", text: "stop" }],
        [],
        [],
        [],
        [],
        [{ type: "final", text: "second question" }],
        [],
        [],
        [],
        [],
        [],
      ],
      sentences: ["Sentence one.", "Sentence two.", "Sentence three."],
      sentenceMs: [200, 200, 200],
    });
    const session = createDuplexSession(fakes.deps, (msg) => fakes.sent.push(msg));

    // Reply one: stream 600 ms of audio, then stop it mid-flight.
    for (let i = 0; i < 4; i += 1) {
      fakes.advance(FRAME_MS / 1000);
      session.audio(micFrame());
      session.tick();
      await settle();
    }
    // Client reports 250 ms played, which covers sentence one fully and
    // sentence two partially.
    session.played(1, 250);

    fakes.advance(FRAME_MS / 1000);
    session.audio(micFrame()); // partial "stop" lands here
    session.tick();

    // Reply two starts from the next final transcript.
    for (let i = 0; i < 6; i += 1) {
      fakes.advance(FRAME_MS / 1000);
      session.audio(micFrame());
      session.tick();
      await settle();
    }

    expect(fakes.replyHistory.length).toBeGreaterThanOrEqual(2);
    const secondCallHistory = fakes.replyHistory[1]!;
    const assistantTexts = secondCallHistory
      .filter((entry) => entry.role === "assistant")
      .map((entry) => entry.text);
    expect(assistantTexts).toEqual(["Sentence one."]);
    const userTexts = secondCallHistory
      .filter((entry) => entry.role === "user")
      .map((entry) => entry.text);
    expect(userTexts).toContain("first question");
    expect(userTexts).toContain("second question");
    session.close();
  });
});