import { describe, expect, test } from "bun:test";

import { splitSentences } from "@/lib/duplexDeps";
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

function micFrame(amplitude = 4000): Int16Array {
  const frame = new Int16Array(FRAME_SAMPLES);
  for (let i = 0; i < frame.length; i += 1) frame[i] = amplitude;
  return frame;
}

async function collect(iterable: AsyncIterable<string>): Promise<string[]> {
  const out: string[] = [];
  for await (const chunk of iterable) out.push(chunk);
  return out;
}

/** Let pending promises and async generator steps run before asserting. */
async function settle(): Promise<void> {
  await new Promise<void>((resolve) => setTimeout(resolve, 0));
}

describe("splitSentences first-piece clause splitting", () => {
  test("splits the first piece at commas once it is long enough", async () => {
    async function* chunks() {
      yield "Sure thing, here is a short answer.";
    }
    expect(await collect(splitSentences(chunks()))).toEqual(["Sure thing, ", "here is a short answer."]);
  });

  test("splits the first piece at a dash, so a long first sentence does not wait to be spoken whole", async () => {
    async function* chunks() {
      yield "How about some chili with cornbread — hearty and perfect for a cold evening like this one!";
    }
    expect(await collect(splitSentences(chunks()))).toEqual([
      "How about some chili with cornbread — ",
      "hearty and perfect for a cold evening like this one!",
    ]);
  });

  test("a hyphenated word is not a dash", async () => {
    async function* chunks() {
      yield "That is a well-known fact about octopuses and their arms.";
    }
    expect(await collect(splitSentences(chunks()))).toEqual(["That is a well-known fact about octopuses and their arms."]);
  });

  test("splits the first piece at semicolons and colons", async () => {
    async function* chunks() {
      yield "The plan is simple; we pack up early: bring warm clothes and water.";
    }
    expect(await collect(splitSentences(chunks()))).toEqual([
      "The plan is simple; ",
      "we pack up early: ",
      "bring warm clothes and water.",
    ]);
  });

  test("leaves a short first piece alone until a full stop", async () => {
    async function* chunks() {
      yield "Hi, there! Bye.";
    }
    expect(await collect(splitSentences(chunks()))).toEqual(["Hi, there! ", "Bye."]);
  });

  test("later pieces do not split at clauses", async () => {
    async function* chunks() {
      yield "One. Two, three, four. Five.";
    }
    expect(await collect(splitSentences(chunks()))).toEqual(["One. ", "Two, three, four. ", "Five."]);
  });

  test("joined pieces equal the original text", async () => {
    const source = "Sure thing, alpha beta gamma; delta epsilon: zeta eta. One two. Three!";
    async function* chunks() {
      yield source;
    }
    const pieces = await collect(splitSentences(chunks()));
    expect(pieces.join("")).toBe(source);
  });

  test("clause marks inside decimals and abbreviations are handled sanely", async () => {
    async function* chunks() {
      yield "It costs 3,50 dollars total.";
    }
    const pieces = await collect(splitSentences(chunks()));
    expect(pieces.join("")).toBe("It costs 3,50 dollars total.");
  });
});

describe("duplex latency logging", () => {
  test("logs one timing line per reply when its first binary frame is sent", async () => {
    let clock = 1000;
    const transcriptScript: TranscriptEvent[][] = [
      [{ type: "speechStart" }],
      [],
      [{ type: "speechEnd" }],
      [{ type: "final", text: "tell me about the kitchen" }],
    ];
    let pushCount = 0;
    const transcribe = {
      push(_pcm: Int16Array): TranscriptEvent[] {
        const batch = transcriptScript[pushCount];
        pushCount += 1;
        return batch ? [...batch] : [];
      },
    };

    const sentences = ["First sentence here.", "Second sentence here."];
    async function* reply(text: string, _history: { role: "user" | "assistant"; text: string }[]) {
      void text;
      for (const sentence of sentences) yield sentence;
    }

    let synthCalls = 0;
    function synthesize(sentence: string): AsyncIterable<Int16Array> {
      void sentence;
      // The first sentence yields two frames of audio; later ones yield one.
      const samples = new Int16Array(synthCalls === 0 ? 640 : 320);
      synthCalls += 1;
      return {
        async *[Symbol.asyncIterator]() {
          yield samples;
        },
      };
    }

    const deps = { transcribe, reply, synthesize, now: () => clock };
    const sent: SentMsg[] = [];
    const session = createDuplexSession(deps, (msg) => sent.push(msg));

    const lines: string[] = [];
    const realInfo = console.info;
    console.info = (...args: unknown[]) => {
      lines.push(args.map(String).join(" "));
    };
    try {
      for (let i = 0; i < 20; i += 1) {
        clock += FRAME_MS / 1000;
        session.audio(micFrame());
        session.tick();
        await settle();
      }
    } finally {
      console.info = realInfo;
    }
    session.close();

    const timingLines = lines.filter((line) => line.includes("[duplex] timing"));
    expect(timingLines.length).toBe(1);
    const match = /\[duplex\] timing transcript_to_text=(\d+)ms text_to_audio=(\d+)ms/.exec(
      timingLines[0]!,
    );
    expect(match).not.toBeNull();
    const transcriptToText = Number(match![1]);
    const textToAudio = Number(match![2]);
    // The reply generator yields its first piece immediately after the final
    // transcript lands in the same audio() call.
    expect(transcriptToText).toBe(0);
    // First piece -> first audio frame spans at least one pacing slice.
    expect(textToAudio).toBeGreaterThanOrEqual(20);
    expect(textToAudio).toBeLessThanOrEqual(60);
  });
});