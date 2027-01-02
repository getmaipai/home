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

function flushes(sent: SentMsg[], fadeMs: number): { generation: number }[] {
  return sent.filter(
    (msg): msg is { type: "flush"; generation: number; fade_ms: number } =>
      !(msg instanceof Uint8Array) && msg.type === "flush" && msg.fade_ms === fadeMs,
  );
}

function userFinals(sent: SentMsg[]): string[] {
  return sent
    .filter(
      (msg): msg is { type: "transcript"; role: "user" | "assistant"; text: string; final: boolean } =>
        !(msg instanceof Uint8Array) && msg.type === "transcript" && msg.role === "user" && msg.final,
    )
    .map((msg) => msg.text);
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
  const replyCalls: { text: string; history: { role: "user" | "assistant"; text: string }[] }[] = [];
  let pushCount = 0;

  const transcribe = {
    push(_pcm: Int16Array): TranscriptEvent[] {
      const batch = transcriptScript[pushCount];
      pushCount += 1;
      return batch ? [...batch] : [];
    },
  };

  async function* reply(text: string, history: { role: "user" | "assistant"; text: string }[]) {
    replyCalls.push({ text, history: history.map((entry) => ({ ...entry })) });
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
    replyCalls,
    advance(seconds: number) {
      clock += seconds;
    },
  };
}

describe("duplex turn merging", () => {
  test("a paused remark folds into one turn while the reply is still starting", async () => {
    const fakes = makeFakes({
      transcriptScript: [
        [{ type: "final", text: "Hang on." }],
        [],
        [{ type: "final", text: "I was thinking about something." }],
        [],
        [{ type: "final", text: "Entirely. Can you tell me about dolphins?" }],
        [],
        [],
        [],
      ],
      sentences: ["Dolphins are clever.", "They click and whistle.", "Pods hunt together."],
      sentenceMs: [1000, 1000, 1000],
    });
    const session = createDuplexSession(fakes.deps, (msg) => fakes.sent.push(msg));

    for (let i = 0; i < 8; i += 1) {
      fakes.advance(FRAME_MS / 1000);
      session.audio(micFrame());
      session.tick();
      await settle();
    }

    // Every piece opened a generation, so each earlier reply was cancelled.
    const generations = fakes.sent
      .filter((msg) => !(msg instanceof Uint8Array) && msg.type === "audio")
      .map((msg) => (msg as { generation: number }).generation);
    expect(generations).toEqual([1, 2, 3]);
    // The two cancelled replies were faded out.
    expect(flushes(fakes.sent, 120).length).toBeGreaterThanOrEqual(2);
    // Each piece is reported to the client on its own.
    expect(userFinals(fakes.sent)).toEqual([
      "Hang on.",
      "I was thinking about something.",
      "Entirely. Can you tell me about dolphins?",
    ]);
    // The last reply sees the whole remark as one turn.
    expect(fakes.replyCalls.length).toBe(3);
    expect(fakes.replyCalls[2]!.text).toBe(
      "Hang on. I was thinking about something. Entirely. Can you tell me about dolphins?",
    );
    expect(audioBytes(fakes.sent).length).toBeGreaterThan(0);
    session.close();
  });

  test("a stop word alone is never merged", async () => {
    const fakes = makeFakes({
      transcriptScript: [
        [{ type: "final", text: "tell me about the kitchen" }],
        [],
        [],
        [],
        [{ type: "final", text: "wait" }],
        [],
        [{ type: "final", text: "now read it aloud" }],
        [],
        [],
      ],
      sentences: ["The kitchen faces east.", "It gets warm at noon.", "The tiles are cool."],
      sentenceMs: [400, 400, 400],
    });
    const session = createDuplexSession(fakes.deps, (msg) => fakes.sent.push(msg));

    for (let i = 0; i < 9; i += 1) {
      fakes.advance(FRAME_MS / 1000);
      session.audio(micFrame());
      session.tick();
      await settle();
    }

    // The stop word cut the running reply and opened no turn of its own.
    expect(flushes(fakes.sent, 120).length).toBeGreaterThanOrEqual(1);
    expect(fakes.replyCalls.length).toBe(2);
    expect(fakes.replyCalls[0]!.text).toBe("tell me about the kitchen");
    expect(fakes.replyCalls[1]!.text).toBe("now read it aloud");
    session.close();
  });

  test("a gap past three seconds starts its own turn", async () => {
    const fakes = makeFakes({
      transcriptScript: [
        [{ type: "final", text: "tell me about the kitchen" }],
        [],
        [],
        [],
        [],
        [],
        [{ type: "final", text: "and what about the garden" }],
        [],
        [],
      ],
      sentences: ["Short one.", "Another short one.", "And a third."],
      sentenceMs: [100, 100, 100],
    });
    const session = createDuplexSession(fakes.deps, (msg) => fakes.sent.push(msg));

    for (let i = 0; i < 5; i += 1) {
      fakes.advance(FRAME_MS / 1000);
      session.audio(micFrame());
      session.tick();
      await settle();
    }
    // Dead air well past the merge window, delivered in one late hop.
    fakes.advance(3.5);
    session.audio(micFrame());
    session.tick();
    await settle();
    for (let i = 0; i < 3; i += 1) {
      fakes.advance(FRAME_MS / 1000);
      session.audio(micFrame());
      session.tick();
      await settle();
    }

    expect(fakes.replyCalls.length).toBe(2);
    expect(fakes.replyCalls[1]!.text).toBe("and what about the garden");
    session.close();
  });

  test("a reply that already spoke past half a second stands alone", async () => {
    const fakes = makeFakes({
      transcriptScript: [
        [{ type: "final", text: "tell me about the kitchen" }],
        ...Array.from({ length: 24 }, (): TranscriptEvent[] => []),
        [{ type: "final", text: "and what about the garden" }],
        [],
        [],
      ],
      sentences: ["The kitchen faces east.", "It gets warm at noon.", "The tiles are cool."],
      sentenceMs: [1000, 1000, 1000],
    });
    const session = createDuplexSession(fakes.deps, (msg) => fakes.sent.push(msg));

    for (let i = 0; i < 27; i += 1) {
      fakes.advance(FRAME_MS / 1000);
      session.audio(micFrame());
      session.tick();
      await settle();
    }

    expect(fakes.replyCalls.length).toBe(2);
    expect(fakes.replyCalls[1]!.text).toBe("and what about the garden");
    expect(audioBytes(fakes.sent).length).toBeGreaterThan(1);
    session.close();
  });
});