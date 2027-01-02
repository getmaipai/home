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

function nonAudio(sent: SentMsg[]) {
  return sent.filter((msg): msg is Exclude<SentMsg, Uint8Array> => !(msg instanceof Uint8Array));
}

function stateValues(sent: SentMsg[]): ("listening" | "thinking" | "speaking")[] {
  return nonAudio(sent)
    .filter((msg): msg is { type: "state"; value: "listening" | "thinking" | "speaking" } => msg.type === "state")
    .map((msg) => msg.value);
}

function flushesWith(sent: SentMsg[], fadeMs: number) {
  return nonAudio(sent).filter(
    (msg): msg is { type: "flush"; generation: number; fade_ms: number } =>
      msg.type === "flush" && msg.fade_ms === fadeMs,
  );
}

function audioGenerations(sent: SentMsg[]): number[] {
  return nonAudio(sent)
    .filter((msg): msg is { type: "audio"; generation: number } => msg.type === "audio")
    .map((msg) => msg.generation);
}

/** Let pending promises and async generator steps run before asserting. */
async function settle(): Promise<void> {
  await new Promise<void>((resolve) => setTimeout(resolve, 0));
}

describe("duplex overlap talk-over fixes", () => {
  test("a stop-word final while a reply is active flushes, ends the reply, and starts no new turn", async () => {
    const phrases = [
      "stop",
      "Okay, stop!",
      "be quiet",
      "Quiet.",
      "shush",
      "hold on",
      "wait",
      "enough",
      "that's enough",
    ];
    for (const phrase of phrases) {
      const fakes = makeFakes({
        transcriptScript: [
          [{ type: "final", text: "read the summary" }],
          [],
          [],
          [{ type: "final", text: phrase }],
          [],
          [],
          [],
          [],
        ],
        sentences: ["Alpha beta gamma.", "Delta epsilon zeta.", "Eta theta iota."],
        sentenceMs: [500, 500, 500],
      });
      const session = createDuplexSession(fakes.deps, (msg) => fakes.sent.push(msg));

      // The first frame starts the reply; two more frames let audio flow.
      for (let i = 0; i < 3; i += 1) {
        fakes.advance(FRAME_MS / 1000);
        session.audio(micFrame());
        session.tick();
        await settle();
      }
      expect(audioBytes(fakes.sent).length).toBeGreaterThan(0);

      // The stop-word final lands on the fourth frame.
      fakes.advance(FRAME_MS / 1000);
      session.audio(micFrame());
      session.tick();
      await settle();

      // The reply was flushed and ended.
      expect(flushesWith(fakes.sent, 120).length).toBeGreaterThan(0);
      // No new turn started: exactly one generation ever announced.
      expect(audioGenerations(fakes.sent)).toEqual([1]);
      const chunksAtStop = audioBytes(fakes.sent).length;
      // Keep ticking well past the stop: nothing more should be sent.
      for (let i = 0; i < 10; i += 1) {
        fakes.advance(FRAME_MS / 1000);
        session.audio(micFrame());
        session.tick();
        await settle();
      }
      expect(audioBytes(fakes.sent).length).toBe(chunksAtStop);
      session.close();
    }
  });

  test("a filler-only final while a reply is active is ignored and the reply continues", async () => {
    const fillers = [
      "mm",
      "mm hm",
      "mhm",
      "uh huh",
      "yeah",
      "yes",
      "okay",
      "ok",
      "right",
      "sure",
      "oh",
      "wow",
      "cool",
      "I see",
    ];
    for (const filler of fillers) {
      const fakes = makeFakes({
        transcriptScript: [
          [{ type: "final", text: "explain the bridge project" }],
          [{ type: "speechStart" }, { type: "partial", text: "the foundations look solid" }],
          [{ type: "partial", text: "the foundations look solid" }],
          [{ type: "partial", text: "the foundations look solid" }],
          [{ type: "partial", text: "the foundations look solid" }],
          [{ type: "partial", text: "the foundations look solid" }],
          [{ type: "partial", text: "the foundations look solid" }],
          [{ type: "partial", text: "the foundations look solid" }],
          [{ type: "partial", text: "the foundations look solid" }],
          [{ type: "partial", text: "the foundations look solid" }],
          [{ type: "partial", text: "the foundations look solid" }],
          [{ type: "partial", text: "the foundations look solid" }],
          [{ type: "partial", text: "the foundations look solid" }],
          [{ type: "partial", text: "the foundations look solid" }],
          [{ type: "partial", text: "the foundations look solid" }],
          [{ type: "partial", text: "the foundations look solid" }],
          [{ type: "partial", text: "the foundations look solid" }],
          [{ type: "partial", text: "the foundations look solid" }],
          [{ type: "partial", text: "the foundations look solid" }],
          [{ type: "partial", text: "the foundations look solid" }],
          [{ type: "partial", text: "the foundations look solid" }],
          [{ type: "partial", text: "the foundations look solid" }],
          [{ type: "partial", text: "the foundations look solid" }],
          [{ type: "partial", text: "the foundations look solid" }],
          [{ type: "partial", text: "the foundations look solid" }],
          [{ type: "partial", text: "the foundations look solid" }],
          [{ type: "partial", text: "the foundations look solid" }],
          [{ type: "partial", text: "the foundations look solid" }],
          [{ type: "partial", text: "the foundations look solid" }],
          [{ type: "partial", text: "the foundations look solid" }],
          [{ type: "partial", text: "the foundations look solid" }],
          [{ type: "partial", text: "the foundations look solid" }],
          [{ type: "partial", text: "the foundations look solid" }],
          [{ type: "speechEnd" }],
          [],
          [{ type: "final", text: filler }],
          [],
          [],
          [],
          [],
        ],
        sentences: Array.from({ length: 10 }, (_, i) => `Sentence number ${i}.`),
        sentenceMs: [400],
      });
      const session = createDuplexSession(fakes.deps, (msg) => fakes.sent.push(msg));

      // Run through the voiced stretch until the reply trails off.
      for (let i = 0; i < 35; i += 1) {
        fakes.advance(FRAME_MS / 1000);
        session.audio(micFrame());
        session.tick();
        await settle();
      }
      // The reply trailed off: a soft flush was sent and playback paused.
      expect(flushesWith(fakes.sent, 200).length).toBeGreaterThan(0);

      const msBeforeFinal = totalAudioMs(audioBytes(fakes.sent));
      // The filler final lands on frame 36 and must be ignored.
      fakes.advance(FRAME_MS / 1000);
      session.audio(micFrame());
      session.tick();
      await settle();
      // The robot threw away what it had not played when it was flushed, so the rest goes out again under a new audio number.
      expect(audioGenerations(fakes.sent)).toEqual([1, 2]);

      // The reply continues: audio flows again after the ignored filler.
      for (let i = 0; i < 10; i += 1) {
        fakes.advance(FRAME_MS / 1000);
        session.audio(micFrame());
        session.tick();
        await settle();
      }
      expect(totalAudioMs(audioBytes(fakes.sent))).toBeGreaterThan(msBeforeFinal);
      session.close();
    }
  });

  test("a short final under 800 ms while a reply is active is ignored unless it is a stop word", async () => {
    // Speech lasted 600 ms: below the 800 ms bar, so a contentful final is ignored.
    const fakes = makeFakes({
      transcriptScript: [
        [{ type: "final", text: "explain the bridge project" }],
        [{ type: "speechStart" }],
        [],
        [],
        [],
        [],
        [],
        [],
        [],
        [],
        [],
        [],
        [],
        [],
        [],
        [],
        [{ type: "speechEnd" }, { type: "final", text: "the load bearing walls" }],
        [],
        [],
        [],
        [],
      ],
      sentences: Array.from({ length: 10 }, (_, i) => `Sentence number ${i}.`),
      sentenceMs: [400],
    });
    const session = createDuplexSession(fakes.deps, (msg) => fakes.sent.push(msg));

    for (let i = 0; i < 16; i += 1) {
      fakes.advance(FRAME_MS / 1000);
      session.audio(micFrame());
      session.tick();
      await settle();
    }
    const msBeforeFinal = totalAudioMs(audioBytes(fakes.sent));
    // Frame 16 carries speechEnd plus the short final; 600 ms of speech.
    fakes.advance(FRAME_MS / 1000);
    session.audio(micFrame());
    session.tick();
    await settle();
    expect(audioGenerations(fakes.sent)).toEqual([1]);
    for (let i = 0; i < 10; i += 1) {
      fakes.advance(FRAME_MS / 1000);
      session.audio(micFrame());
      session.tick();
      await settle();
    }
    expect(totalAudioMs(audioBytes(fakes.sent))).toBeGreaterThan(msBeforeFinal);
    session.close();

    // With no reply active, the same short final starts a normal turn.
    const fresh = makeFakes({
      transcriptScript: [
        [{ type: "speechStart" }],
        [],
        [],
        [],
        [],
        [],
        [],
        [],
        [],
        [],
        [],
        [],
        [],
        [],
        [],
        [],
        [{ type: "speechEnd" }, { type: "final", text: "the load bearing walls" }],
        [],
        [],
        [],
        [],
      ],
      sentences: ["First answer.", "Second answer.", "Third answer."],
      sentenceMs: [300, 300, 300],
    });
    const second = createDuplexSession(fresh.deps, (msg) => fresh.sent.push(msg));
    for (let i = 0; i < 21; i += 1) {
      fresh.advance(FRAME_MS / 1000);
      second.audio(micFrame());
      second.tick();
      await settle();
    }
    expect(audioGenerations(fresh.sent)).toEqual([1]);
    expect(fresh.replyHistory.length).toBeGreaterThanOrEqual(1);
    expect(totalAudioMs(audioBytes(fresh.sent))).toBeGreaterThan(0);
    second.close();
  });

  test("with no reply active every stop word and filler starts a normal turn", async () => {
    const words = [
      "stop",
      "okay stop",
      "be quiet",
      "quiet",
      "shush",
      "hold on",
      "wait",
      "enough",
      "that's enough",
      "mm",
      "mm hm",
      "mhm",
      "uh huh",
      "yeah",
      "yes",
      "okay",
      "ok",
      "right",
      "sure",
      "oh",
      "wow",
      "cool",
      "I see",
    ];
    for (const word of words) {
      const fakes = makeFakes({
        transcriptScript: [[{ type: "final", text: word }], [], [], [], []],
        sentences: ["Answer one.", "Answer two."],
        sentenceMs: [300, 300],
      });
      const session = createDuplexSession(fakes.deps, (msg) => fakes.sent.push(msg));
      for (let i = 0; i < 5; i += 1) {
        fakes.advance(FRAME_MS / 1000);
        session.audio(micFrame());
        session.tick();
        await settle();
      }
      // A normal turn started: one generation announced, audio flowed.
      expect(audioGenerations(fakes.sent)).toEqual([1]);
      expect(totalAudioMs(audioBytes(fakes.sent))).toBeGreaterThan(0);
      session.close();
    }
  });

  test("Okay. then Stop. 800 ms after a policy flush starts no new turn and sends no more audio", async () => {
    const fakes = makeFakes({
      transcriptScript: [
        [{ type: "final", text: "explain the bridge project" }], // frame 1: reply one
        [],
        [],
        [{ type: "speechStart" }], // frame 4: the person talks over the reply
        [{ type: "partial", text: "okay stop" }], // frame 5: policy flushes and we listen
        [{ type: "final", text: "Okay." }], // frame 6: filler final, ignored
        [],
        [],
        [],
        [],
        [],
        [],
        [],
        [],
        [],
        [],
        [],
        [],
        [],
        [],
        [{ type: "final", text: "Stop." }], // frame 47: 800 ms after the filler final
        [],
        [],
        [],
        [],
      ],
      sentences: Array.from({ length: 10 }, (_, i) => `Sentence number ${i}.`),
      sentenceMs: [700],
    });
    const session = createDuplexSession(fakes.deps, (msg) => fakes.sent.push(msg));

    // Frame 1 starts reply one; frames 2 and 3 let audio flow.
    for (let i = 0; i < 3; i += 1) {
      fakes.advance(FRAME_MS / 1000);
      session.audio(micFrame());
      session.tick();
      await settle();
    }
    expect(audioGenerations(fakes.sent)).toEqual([1]);
    expect(totalAudioMs(audioBytes(fakes.sent))).toBeGreaterThan(0);

    // Frames 4 to 6: speechStart, the policy flush, then the filler final.
    for (let i = 0; i < 3; i += 1) {
      fakes.advance(FRAME_MS / 1000);
      session.audio(micFrame());
      session.tick();
      await settle();
    }
    expect(stateValues(fakes.sent)).toContain("listening");
    const chunksAfterFiller = audioBytes(fakes.sent).length;

    // Forty quiet frames pass, so the clock is now 800 ms past the filler final.
    for (let i = 0; i < 40; i += 1) {
      fakes.advance(FRAME_MS / 1000);
      session.audio(micFrame());
      session.tick();
      await settle();
    }
    expect(audioBytes(fakes.sent).length).toBe(chunksAfterFiller);

    // The stop word final lands here, still inside the two second window.
    fakes.advance(FRAME_MS / 1000);
    session.audio(micFrame());
    session.tick();
    await settle();

    // No new generation was announced.
    expect(audioGenerations(fakes.sent)).toEqual([1]);
    expect(fakes.replyHistory.length).toBe(1);
    // Both finals were reported as user transcripts.
    const userFinals = nonAudio(fakes.sent)
      .filter((msg): msg is { type: "transcript"; role: "user" | "assistant"; text: string; final: boolean } => msg.type === "transcript")
      .map((msg) => msg.text);
    expect(userFinals).toContain("Okay.");
    expect(userFinals).toContain("Stop.");

    // Keep ticking well past the stop word: nothing further goes out.
    const chunksAtStop = audioBytes(fakes.sent).length;
    for (let i = 0; i < 40; i += 1) {
      fakes.advance(FRAME_MS / 1000);
      session.audio(micFrame());
      session.tick();
      await settle();
    }
    expect(audioBytes(fakes.sent).length).toBe(chunksAtStop);
    session.close();
  });

  test("the seen sequence: two speechStarts then one whole question on generation zero starts a turn", async () => {
    const fakes = makeFakes({
      transcriptScript: [
        [{ type: "speechStart" }], // frame 1: the mic opens
        [],
        [],
        [],
        [],
        [],
        [],
        [],
        [],
        [],
        [],
        [],
        [],
        [],
        [],
        [],
        [],
        [],
        [],
        [],
        [],
        [],
        [],
        [],
        [],
        [],
        [],
        [],
        [],
        [],
        [],
        [],
        [],
        [],
        [],
        [],
        [],
        [],
        [{ type: "speechStart" }], // frame 40: the policy trails and flushes generation zero
        [],
        [],
        [],
        [{ type: "final", text: "Tell me a short story about a fox and a lantern." }], // frame 44
        [],
        [],
        [],
        [],
        [],
      ],
      sentences: ["Once there was a fox.", "The lantern glowed.", "They walked home."],
      sentenceMs: [400, 400, 400],
    });
    const session = createDuplexSession(fakes.deps, (msg) => fakes.sent.push(msg));

    for (let i = 0; i < 50; i += 1) {
      fakes.advance(FRAME_MS / 1000);
      session.audio(micFrame());
      session.tick();
      await settle();
    }

    // The trailing policy did flush generation zero.
    expect(nonAudio(fakes.sent).some((msg) => msg.type === "flush" && msg.generation === 0)).toBe(true);
    // The whole question opened a turn.
    expect(audioGenerations(fakes.sent)).toEqual([1]);
    expect(fakes.replyHistory.length).toBe(1);
    expect(fakes.replyHistory[0]).toEqual([{ role: "user", text: "Tell me a short story about a fox and a lantern." }]);
    const userFinals = nonAudio(fakes.sent)
      .filter(
        (msg): msg is { type: "transcript"; role: "user" | "assistant"; text: string; final: boolean } =>
          msg.type === "transcript",
      )
      .map((msg) => msg.text);
    expect(userFinals).toContain("Tell me a short story about a fox and a lantern.");
    expect(totalAudioMs(audioBytes(fakes.sent))).toBeGreaterThan(0);
    session.close();
  });

  test("a short non-filler question one second after a stop starts a turn", async () => {
    const fakes = makeFakes({
      transcriptScript: [
        [{ type: "final", text: "read the summary" }], // frame 1: reply one
        [],
        [],
        [{ type: "final", text: "stop" }], // frame 4: cut the running reply
        [],
        [],
        [],
        [],
        [],
        [],
        [],
        [],
        [],
        [],
        [],
        [],
        [],
        [],
        [],
        [],
        [],
        [],
        [],
        [],
        [],
        [],
        [],
        [],
        [],
        [],
        [],
        [],
        [],
        [],
        [],
        [],
        [],
        [],
        [],
        [],
        [],
        [],
        [],
        [],
        [],
        [],
        [{ type: "speechStart" }], // frame 47: one second after the stop
        [],
        [],
        [],
        [{ type: "speechEnd" }, { type: "final", text: "What time is it?" }], // frame 51
        [],
        [],
        [],
        [],
      ],
      sentences: Array.from({ length: 10 }, (_, i) => `Sentence number ${i}.`),
      sentenceMs: [700],
    });
    const session = createDuplexSession(fakes.deps, (msg) => fakes.sent.push(msg));

    for (let i = 0; i < 55; i += 1) {
      fakes.advance(FRAME_MS / 1000);
      session.audio(micFrame());
      session.tick();
      await settle();
    }

    // The stop cut reply one, then the question replaced it with a new turn.
    expect(audioGenerations(fakes.sent)).toEqual([1, 2]);
    expect(fakes.replyHistory.length).toBeGreaterThanOrEqual(2);
    const userFinals = nonAudio(fakes.sent)
      .filter(
        (msg): msg is { type: "transcript"; role: "user" | "assistant"; text: string; final: boolean } =>
          msg.type === "transcript",
      )
      .map((msg) => msg.text);
    expect(userFinals).toContain("What time is it?");
    session.close();
  });

  test("a whole reply yields at most thinking, speaking, listening in order", async () => {
    const fakes = makeFakes({
      transcriptScript: [
        [{ type: "final", text: "tell me about the kitchen" }],
        [],
        [],
        [],
        [],
        [],
        [],
        [],
        [],
        [],
        [],
        [],
        [],
        [],
        [],
        [],
        [],
        [],
        [],
        [],
      ],
      sentences: ["First sentence here.", "Second sentence here.", "Third sentence here."],
      sentenceMs: [400, 500, 300],
    });
    const session = createDuplexSession(fakes.deps, (msg) => fakes.sent.push(msg));

    for (let i = 0; i < 60; i += 1) {
      fakes.advance(FRAME_MS / 1000);
      session.audio(micFrame());
      session.tick();
      await settle();
    }

    const states = stateValues(fakes.sent);
    expect(states.length).toBeGreaterThan(0);
    // Never report listening while the reply is still generating or audio is queued.
    const firstListening = states.indexOf("listening");
    expect(firstListening).toBeGreaterThanOrEqual(0);
    // After listening begins there must be no flip-flopping back.
    expect(states.slice(firstListening)).toEqual(["listening"]);
    // At most one message per distinct value, in order.
    expect(states).toEqual(["thinking", "speaking", "listening"]);
    session.close();
  });
});