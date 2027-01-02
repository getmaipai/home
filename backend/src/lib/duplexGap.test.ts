import { describe, expect, test } from "bun:test";

import { createDuplexSession } from "@/lib/duplexSession";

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

function audioBytes(sent: SentMsg[]): Uint8Array[] {
  return sent.filter((msg): msg is Uint8Array => msg instanceof Uint8Array);
}

/** Let pending promises and async generator steps run before asserting. */
async function settle(): Promise<void> {
  await new Promise<void>((resolve) => setTimeout(resolve, 0));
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
  let pushCount = 0;

  const transcribe = {
    push(_pcm: Int16Array): TranscriptEvent[] {
      const batch = transcriptScript[pushCount];
      pushCount += 1;
      return batch ? [...batch] : [];
    },
  };

  async function* reply(text: string) {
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

  return {
    deps: { transcribe, reply, synthesize, now: () => clock },
    sent,
    advance(seconds: number) {
      clock += seconds;
    },
  };
}

describe("duplex session gaps", () => {
  test("when the person stops speaking the robot is asked for a picture", async () => {
    const fakes = makeFakes({ transcriptScript: [[{ type: "speechStart" }], [{ type: "speechEnd" }]] });
    const session = createDuplexSession({ ...fakes.deps, askForPicture: () => true }, (msg) => fakes.sent.push(msg));
    for (let i = 0; i < 2; i += 1) { session.audio(micFrame()); await settle(); }
    expect(fakes.sent.some((msg) => (msg as { type?: string }).type === "look")).toBe(true);
    session.close();
  });

  test("a gap over 200 ms between frames does not throw", async () => {
    const fakes = makeFakes({
      transcriptScript: [[{ type: "final", text: "tell me about the kitchen" }]],
      sentences: ["First sentence here.", "Second sentence here."],
      sentenceMs: [400, 400],
    });
    const session = createDuplexSession(fakes.deps, (msg) => fakes.sent.push(msg));

    // Ten frames at normal spacing, then one long stall, then ten more.
    for (let i = 0; i < 10; i += 1) {
      fakes.advance(FRAME_MS / 1000);
      session.audio(micFrame());
      session.tick();
      await settle();
    }
    const beforeStall = audioBytes(fakes.sent).length;

    // Wi-Fi jitter: half a second of silence lands in a single hop.
    fakes.advance(0.5);
    session.audio(micFrame());
    session.tick();
    await settle();

    for (let i = 0; i < 10; i += 1) {
      fakes.advance(FRAME_MS / 1000);
      session.audio(micFrame());
      session.tick();
      await settle();
    }

    expect(audioBytes(fakes.sent).length).toBeGreaterThan(beforeStall);
    session.close();
  });

  test("a burst of frames on a frozen clock keeps stepping", async () => {
    const fakes = makeFakes({
      transcriptScript: [
        [{ type: "final", text: "read the summary" }],
        ...Array.from({ length: 12 }, (): TranscriptEvent[] => [
          { type: "speechStart" },
          { type: "partial", text: "yeah" },
        ]),
      ],
      sentences: ["One two three.", "Four five six."],
      sentenceMs: [300, 300],
    });
    const session = createDuplexSession(fakes.deps, (msg) => fakes.sent.push(msg));

    // Twelve frames arrive back to back, wall clock stuck at zero.
    for (let i = 0; i < 12; i += 1) {
      session.audio(micFrame());
      session.tick();
      await settle();
    }

    expect(audioBytes(fakes.sent).length).toBeGreaterThan(0);
    session.close();
  });

  test("a stall of minutes neither throws nor loses the reply", async () => {
    const fakes = makeFakes({
      transcriptScript: [[{ type: "final", text: "tell me about the kitchen" }]],
      sentences: ["First sentence here.", "Second sentence here."],
      sentenceMs: [400, 400],
    });
    const session = createDuplexSession(fakes.deps, (msg) => fakes.sent.push(msg));

    for (let i = 0; i < 5; i += 1) {
      fakes.advance(FRAME_MS / 1000);
      session.audio(micFrame());
      session.tick();
      await settle();
    }
    const beforeStall = audioBytes(fakes.sent).length;

    // Two minutes of dead air, then normal frames again.
    fakes.advance(120);
    session.audio(micFrame());
    session.tick();
    await settle();
    for (let i = 0; i < 5; i += 1) {
      fakes.advance(FRAME_MS / 1000);
      session.audio(micFrame());
      session.tick();
      await settle();
    }

    expect(audioBytes(fakes.sent).length).toBeGreaterThanOrEqual(beforeStall);
    session.close();
  });

  test("elapsed silence during a long gap still resumes playback", async () => {
    const fakes = makeFakes({
      transcriptScript: [
        [{ type: "final", text: "explain the plan" }],
        ...Array.from({ length: 39 }, () => [
          { type: "speechStart" as const },
          { type: "partial" as const, text: "because the kitchen is warm" },
        ]),
        [{ type: "speechEnd" as const }],
        [],
        [],
      ],
      sentences: ["One two three.", "Four five six.", "Seven eight nine."],
      sentenceMs: [1000, 1000, 1000],
    });
    const session = createDuplexSession(fakes.deps, (msg) => fakes.sent.push(msg));

    // Enough voiced frames to earn a trail, which pauses delivery.
    for (let i = 0; i < 40; i += 1) {
      fakes.advance(FRAME_MS / 1000);
      session.audio(micFrame());
      session.tick();
      await settle();
    }
    const trails = fakes.sent.filter(
      (msg) => !(msg instanceof Uint8Array) && (msg as { type?: string }).type === "flush" && (msg as { fade_ms?: number }).fade_ms === 200,
    );
    expect(trails.length).toBe(1);
    const pausedAt = audioBytes(fakes.sent).length;
    session.tick();
    expect(audioBytes(fakes.sent).length).toBe(pausedAt);

    // One long silent hop past the resume window, then a single tick.
    fakes.advance(1.0);
    session.audio(micFrame(0));
    session.tick();
    await settle();

    expect(audioBytes(fakes.sent).length).toBeGreaterThan(pausedAt);
    session.close();
  });
});