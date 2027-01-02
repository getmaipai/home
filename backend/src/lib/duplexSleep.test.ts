import { describe, expect, test } from "bun:test";

import { createDuplexSession, isSleepRequest } from "@/lib/duplexSession";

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
  const replyInputs: string[] = [];
  const synthSentences: string[] = [];
  let pushCount = 0;

  const transcribe = {
    push(_pcm: Int16Array): TranscriptEvent[] {
      const batch = transcriptScript[pushCount];
      pushCount += 1;
      return batch ? [...batch] : [];
    },
  };

  async function* reply(text: string, history: { role: "user" | "assistant"; text: string }[]) {
    replyInputs.push(text);
    replyHistory.push(history.map((entry) => ({ ...entry })));
    void text;
    for (const sentence of sentences) yield sentence;
  }

  let synthIndex = 0;
  function synthesize(sentence: string): AsyncIterable<Int16Array> {
    synthSentences.push(sentence);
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
    sleepNames: () => ["Reachy"], // duplexDeps always says what the robot is called; no name is assumed.
  } as import("@/lib/duplexSession").DuplexDeps;

  return {
    deps,
    sent,
    replyHistory,
    replyInputs,
    synthSentences,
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

function commandsOf(sent: SentMsg[]): { type: "command"; name: string }[] {
  return sent.filter(
    (msg): msg is { type: "command"; name: string } => !(msg instanceof Uint8Array) && msg.type === "command",
  );
}

function firstAudioGeneration(sent: SentMsg[]): number {
  const found = sent.find((msg) => !(msg instanceof Uint8Array) && msg.type === "audio");
  return (found as { generation: number }).generation;
}

/** Let pending promises and async generator steps run before asserting. */
async function settle(): Promise<void> {
  await new Promise<void>((resolve) => setTimeout(resolve, 0));
}

describe("sleep request phrasing", () => {
  test("lead-ins and trailing words are stripped before matching", () => {
    const matches = [
      "Alright, go to sleep.",
      "Hey Reachy, go to sleep",
      "okay good night Reachy",
      "Go to sleep now please.",
      "all right, goodnight",
      "um uh so well hey reachy go back to sleep then for me",
      "you can go to sleep",
      "thank you go to sleep",
      "OK go to sleep",
      "Uh, good night.",
      "GOOD NIGHT",
      "go to sleep?",
    ];
    for (const text of matches) expect(isSleepRequest(text, ["Reachy"])).toBe(true);
  });

  test("the robot's name as the transcriber spells it still opens or closes a sleep request", () => {
    // Heard on the robot 2026-12-15: "Richie, go to sleep." got a chat reply because only "reachy" was peeled.
    const matches = ["Richie, go to sleep.", "Reechy go to sleep", "hey ritchie, good night", "go to sleep, Richie", "okay Reachie go back to sleep now"];
    for (const text of matches) expect(isSleepRequest(text, ["Reachy"])).toBe(true);
    expect(isSleepRequest("Nova, go to sleep.", ["Nova"])).toBe(true);
    expect(isSleepRequest("Richie, go to sleep.", ["Nova"])).toBe(false);
    expect(isSleepRequest("Richie can't go to sleep", ["Reachy"])).toBe(false);
  });

  test("ordinary remarks about sleep are left alone", () => {
    const misses = [
      "I can't go to sleep",
      "tell the kids to go to sleep",
      "how do I go to sleep faster",
      "go to bed",
      "sleep",
      "",
      "   ",
      "what time do you go to sleep",
    ];
    for (const text of misses) expect(isSleepRequest(text)).toBe(false);
  });
});

describe("sleep request session flow", () => {
  test("a sleep request speaks only the goodbye and never calls the model", async () => {
    const f = makeFakes({ transcriptScript: [[{ type: "final", text: "Alright, go to sleep." }]], sentences: ["model sentence"] });
    f.deps.sleepAfterGoodbye = true;
    const session = createDuplexSession(f.deps, (message) => f.sent.push(message));
    f.advance(FRAME_MS / 1000);
    session.audio(micFrame());
    await settle();
    session.tick();
    await settle();
    for (let i = 0; i < 20; i += 1) {
      f.advance(FRAME_MS / 1000);
      session.audio(micFrame());
      session.tick();
      await settle();
    }
    // No model turn at all: the goodbye is the only thing synthesized.
    expect(f.replyInputs).toEqual([]);
    expect(f.synthSentences).toEqual(["Goodbye. Going to sleep now."]);
    expect(audioBytes(f.sent).length).toBeGreaterThan(0);
    expect(commandsOf(f.sent)).toEqual([]);
    session.close();
  });

  test("the sleep command waits until the goodbye audio is reported played", async () => {
    const f = makeFakes({ transcriptScript: [[{ type: "final", text: "okay good night Reachy" }]], sentences: [] });
    f.deps.sleepAfterGoodbye = true;
    const session = createDuplexSession(f.deps, (message) => f.sent.push(message));
    f.advance(FRAME_MS / 1000);
    session.audio(micFrame());
    await settle();
    session.tick();
    await settle();
    for (let i = 0; i < 20; i += 1) {
      f.advance(FRAME_MS / 1000);
      session.audio(micFrame());
      session.tick();
      await settle();
    }
    const gen = firstAudioGeneration(f.sent);
    expect(gen).toBe(1);
    session.played(gen, 150);
    expect(commandsOf(f.sent)).toEqual([]);
    session.played(gen, 300);
    expect(commandsOf(f.sent)).toEqual([{ type: "command", name: "sleep" }]);
    session.close();
  });

  test("every accepted phrasing reaches the goodbye path", async () => {
    const requests = [
      "Reachy, go to sleep.",
      "Hey Reachy go to sleep",
      "okay go to sleep now",
      "go to sleep please",
      "Alright, go to sleep.",
      "so goodnight",
    ];
    for (const text of requests) {
      const f = makeFakes({ transcriptScript: [[{ type: "final", text }]], sentences: ["done"] });
      f.deps.sleepAfterGoodbye = true;
      const session = createDuplexSession(f.deps, (message) => f.sent.push(message));
      f.advance(FRAME_MS / 1000);
      session.audio(micFrame());
      await settle();
      for (let i = 0; i < 20; i += 1) {
        f.advance(FRAME_MS / 1000);
        session.audio(micFrame());
        session.tick();
        await settle();
      }
      expect(f.replyInputs).toEqual([]);
      expect(audioBytes(f.sent).length).toBeGreaterThan(0);
      session.close();
    }
  });

  test("a short sleep phrase with nothing playing does not send the sleep command", async () => {
    const f = makeFakes({
      transcriptScript: [[{ type: "speechStart" }], [{ type: "final", text: "Alright, go to sleep." }]],
      sentences: [],
    });
    f.deps.sleepAfterGoodbye = true;
    const session = createDuplexSession(f.deps, (message) => f.sent.push(message));
    f.advance(FRAME_MS / 1000);
    session.audio(micFrame());
    await settle();
    // The utterance is shorter than SHORT_SPEECH_MS, so it lands as a filler.
    f.advance(150 / 1000);
    session.audio(micFrame());
    await settle();
    for (let i = 0; i < 20; i += 1) {
      f.advance(FRAME_MS / 1000);
      session.audio(micFrame());
      session.tick();
      await settle();
    }
    // Swallowed as a filler: no goodbye, so no audio and no sleep command.
    expect(f.replyInputs).toEqual([]);
    expect(audioBytes(f.sent)).toEqual([]);
    expect(commandsOf(f.sent)).toEqual([]);
    session.close();
  });

  test("an ordinary remark keeps its own text and still answers", async () => {
    const f = makeFakes({ transcriptScript: [[{ type: "final", text: "I can't go to sleep" }]], sentences: ["ordinary"] });
    f.deps.sleepAfterGoodbye = true;
    const session = createDuplexSession(f.deps, (message) => f.sent.push(message));
    f.advance(FRAME_MS / 1000);
    session.audio(micFrame());
    await settle();
    for (let i = 0; i < 20; i += 1) {
      f.advance(FRAME_MS / 1000);
      session.audio(micFrame());
      session.tick();
      await settle();
    }
    expect(f.replyInputs).toEqual(["I can't go to sleep"]);
    expect(f.synthSentences).toContain("ordinary");
    session.close();
  });
});