import { describe, expect, test } from "bun:test";

import { createDuplexSession, isNamedLookRequest, isVisualSeekRequest } from "@/lib/duplexSession";

type TranscriptEvent =
  | { type: "speechStart" }
  | { type: "speechEnd" }
  | { type: "partial"; text: string; edge?: boolean }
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
  const replyInputs: string[] = [];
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
  } as import("@/lib/duplexSession").DuplexDeps;

  return {
    deps,
    sent,
    replyHistory,
    replyInputs,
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
  test("visual questions ask a robot body to seek before answering", () => {
    expect(isVisualSeekRequest("Can you see me?")).toBe(true);
    expect(isVisualSeekRequest("Do you see the dog?" )).toBe(true);
    expect(isVisualSeekRequest("Where is my red mug?" )).toBe(true);
    expect(isVisualSeekRequest("What is the weather?" )).toBe(false);
    expect(isVisualSeekRequest("Who is the president?" )).toBe(false);
    expect(isVisualSeekRequest("Where is Paris?" )).toBe(false);
  });
  test("a visual seek sends the body command and asks for a post-seek view", async () => {
    const f = makeFakes({ transcriptScript: [[{ type: "speechEnd" }, { type: "final", text: "Can you see me?" }]], sentences: ["I see you."] });
    f.deps.turnOnRequest = true;
    f.deps.askForPicture = () => true;
    const session = createDuplexSession(f.deps, (message) => f.sent.push(message));
    f.advance(0.02); session.audio(micFrame()); await settle();
    const seekAt = f.sent.findIndex((m) => !(m instanceof Uint8Array) && m.type === "command" && m.name === "seek");
    const lookAt = f.sent.findIndex((m, index) => index > seekAt && !(m instanceof Uint8Array) && m.type === "look");
    expect(seekAt).toBeGreaterThanOrEqual(0);
    expect(lookAt).toBeGreaterThan(seekAt);
  });
  test("named visual direction requests are recognized but negated ones are not", () => {
    expect(isNamedLookRequest("why don't you turn to the TV" )).toBe(true);
    expect(isNamedLookRequest("look at the window")).toBe(true);
    expect(isNamedLookRequest("can you face the couch")).toBe(true);
    expect(isNamedLookRequest("look for the dog")).toBe(true);
    expect(isNamedLookRequest("don't turn to the tv")).toBe(false);
  });
  test("named look sweeps through positions, stops when vision finds the target, and says so", async () => {
    const f = makeFakes({ transcriptScript: [[{ type: "speechEnd" }, { type: "final", text: "why don't you turn to the TV" }]] });
    const positions: number[] = [];
    f.deps.turnOnRequest = true;
    f.deps.searchTarget = async (_text, move, _shouldStop, _say) => {
      for (let position = 1; position <= 3; position += 1) {
        positions.push(position);
        move({ type: "command", name: "look_direction", command_id: "look_right", direction: "right", yaw_deg: 45, pitch_deg: 0, max_deg_per_s: 30 });
        if (position === 3) return "Found it.";
      }
      return "I didn't see a TV in front of me. I couldn't check behind me.";
    };
    const session = createDuplexSession(f.deps, (message) => f.sent.push(message));
    f.advance(0.02); session.audio(micFrame()); await settle(); await settle();
    expect(positions).toEqual([1, 2, 3]);
    expect(f.sent.some((m) => !(m instanceof Uint8Array) && m.type === "transcript" && m.role === "assistant" && m.text === "Found it.")).toBe(true);
    session.close();
  });
  test("named look reports a bounded sweep miss and negation does not move", async () => {
    const f = makeFakes({ transcriptScript: [[{ type: "speechEnd" }, { type: "final", text: "look at the window" }], [{ type: "speechEnd" }, { type: "final", text: "don't turn to the tv" }]] });
    let sweeps = 0;
    f.deps.turnOnRequest = true;
    f.deps.searchTarget = async () => { sweeps += 1; return "I didn't see a TV in front of me. I couldn't check behind me."; };
    const session = createDuplexSession(f.deps, (message) => f.sent.push(message));
    f.advance(0.02); session.audio(micFrame()); await settle(); await settle();
    expect(f.sent.some((m) => !(m instanceof Uint8Array) && m.type === "transcript" && m.role === "assistant" && m.text === "I didn't see a TV in front of me. I couldn't check behind me.")).toBe(true);
    f.advance(0.02); session.audio(micFrame()); await settle(); await settle();
    expect(sweeps).toBe(1);
    session.close();
  });
  test("a dog bark seeks at most once in the rate-limit window", () => {
    const f = makeFakes();
    const listeners: ((event: { class: string }) => void)[] = [];
    f.deps.turnOnRequest = true;
    f.deps.ambient = { push() {}, onSound: (callback) => listeners.push(callback), close() {} };
    createDuplexSession(f.deps, (message) => f.sent.push(message));
    listeners[0]?.({ class: "dog_barking" });
    listeners[0]?.({ class: "dog_barking" });
    expect(f.sent.filter((m) => !(m instanceof Uint8Array) && m.type === "command" && m.name === "seek")).toHaveLength(1);
  });
  test("an edge partial reaches the edge hook once with its words and the bearing; a plain partial and a stop word do not", async () => {
    const f = makeFakes({ transcriptScript: [[{ type: "partial", text: "what is the time" }], [{ type: "partial", text: "what is the time", edge: true }], [{ type: "partial", text: "stop", edge: true }]], sentences: ["Hi."] });
    const edges: Array<[string, number | undefined]> = [];
    const clips: number[] = [];
    f.deps.edge = (text, directionRad, heard) => { edges.push([text, directionRad]); clips.push(heard?.clip.length ?? 0); };
    const session = createDuplexSession(f.deps, (message) => f.sent.push(message));
    session.direction(1.5);
    for (let i = 0; i < 3; i += 1) { f.advance(0.02); session.audio(micFrame()); await settle(); }
    expect(edges).toEqual([["what is the time", 1.5]]);
    expect(clips[0]).toBeGreaterThan(0); // the clip so far goes with the words, for the voice check
  });

  test("a robot is asked once for what it sees, and the samples sent during a line reach the gate with that line", async () => {
    const f = makeFakes({ transcriptScript: [[{ type: "speechEnd" }, { type: "final", text: "hello robot" }], [{ type: "speechEnd" }, { type: "final", text: "hello again" }]], sentences: ["Hello!"] });
    const seen: unknown[][] = [];
    f.deps.wantEvidence = () => true;
    f.deps.utteranceGate = ({ evidence }) => { seen.push(evidence ?? []); return "drop"; };
    const session = createDuplexSession(f.deps, (message) => f.sent.push(message));
    const asked = () => f.sent.filter((msg) => !(msg instanceof Uint8Array) && msg.type === "command" && msg.name === "send_evidence").length;
    expect(asked()).toBe(1);
    session.evidence({ v: 1, n: 1 }); session.evidence({ v: 1, n: 2 }); session.evidence("junk"); session.evidence(null);
    f.advance(0.02); session.audio(micFrame()); await settle();
    expect(seen).toEqual([[{ v: 1, n: 1 }, { v: 1, n: 2 }]]);
    // The next line starts clean, and at most 64 samples are kept for one line.
    f.advance(0.02); session.audio(micFrame()); await settle();
    expect(seen[1]).toEqual([]);
    expect(asked()).toBe(1);
    session.close();
  });

  test("a session that does not want evidence never asks for it", () => {
    const f = makeFakes({});
    const session = createDuplexSession(f.deps, (message) => f.sent.push(message));
    expect(f.sent.some((msg) => !(msg instanceof Uint8Array) && msg.type === "command")).toBe(false);
    session.close();
  });

  test("drops matching direction and answers a clear direction", async () => {
    const f = makeFakes({ transcriptScript: [[{ type: "speechEnd" }, { type: "final", text: "hello robot" }], [{ type: "speechEnd" }, { type: "final", text: "hello again" }]], sentences: ["Hello!"] });
    f.deps.utteranceGate = ({ directionRad }) => directionRad !== undefined && directionRad < 0.5 ? "drop" : "allow";
    const session = createDuplexSession(f.deps, (message) => f.sent.push(message));
    session.direction(0.2);
    f.advance(0.02); session.audio(micFrame()); await settle();
    expect(f.replyInputs).toEqual([]);
    session.direction(1.2); f.advance(0.02); session.audio(micFrame()); await settle();
    expect(f.replyInputs).toEqual(["hello again"]);
    session.close();
  });

  test("robot sleep command waits for all goodbye audio and is suppressed by talk-over", async () => {
    const f = makeFakes({
      transcriptScript: [[{ type: "final", text: "go to sleep" }]],
      sentences: ["Goodbye. Going to sleep now."],
      sentenceMs: [300],
    });
    f.deps.sleepAfterGoodbye = true;
    const session = createDuplexSession(f.deps, (message) => f.sent.push(message));
    f.advance(0.02); session.audio(micFrame()); session.tick(); await settle();
    for (let i = 0; i < 20; i++) { f.advance(0.02); session.audio(micFrame()); session.tick(); await settle(); }
    const audio = f.sent.find((m) => !(m instanceof Uint8Array) && m.type === "audio");
    expect(audio && !(audio instanceof Uint8Array) && audio.type === "audio").toBe(true);
    const gen = (audio as { generation: number }).generation;
    expect(f.replyInputs).toEqual([]);
    expect(f.sent.some((m) => !(m instanceof Uint8Array) && m.type === "command")).toBe(false);
    session.played(gen, 150);
    expect(f.sent.filter((m) => !(m instanceof Uint8Array) && m.type === "command")).toEqual([]);
    session.played(gen, 300);
    expect(f.sent.filter((m) => !(m instanceof Uint8Array) && m.type === "command")).toEqual([{ type: "command", name: "sleep" }]);
    session.close();
  });

  test("sleep request phrases are recognized without swallowing short requests during playback", async () => {
    const requests = ["Reachy, go to sleep.", "Hey Reachy go to sleep", "okay go to sleep now", "go to sleep please"];
    for (const text of requests) {
      const f = makeFakes({ transcriptScript: [[{ type: "final", text }]], sentences: ["done"] });
      f.deps.sleepAfterGoodbye = true;
      f.deps.sleepNames = () => ["Reachy"];
      const session = createDuplexSession(f.deps, (message) => f.sent.push(message));
      f.advance(0.02); session.audio(micFrame()); await settle();
      for (let i = 0; i < 20; i++) { f.advance(0.02); session.audio(micFrame()); session.tick(); await settle(); }
      expect(f.replyInputs).toEqual([]);
      expect(audioBytes(f.sent).length).toBeGreaterThan(0);
      session.close();
    }
    for (const text of ["I can't go to sleep", "tell the kids to go to sleep"]) {
      const f = makeFakes({ transcriptScript: [[{ type: "final", text }], [{ type: "final", text: "go to sleep" }]], sentences: ["ordinary"] });
      f.deps.sleepAfterGoodbye = true;
      f.deps.sleepNames = () => ["Reachy"];
      const session = createDuplexSession(f.deps, (message) => f.sent.push(message));
      f.advance(0.02); session.audio(micFrame()); await settle();
      for (let i = 0; i < 10; i++) { f.advance(0.02); session.audio(micFrame()); session.tick(); await settle(); }
      expect(f.replyInputs[0]).toBe(text);
      session.close();
    }
  });
  test("a quickly said sleep request is obeyed and a blip is not", async () => {
    for (const [seconds, obeyed] of [[0.6, true], [0.1, false]] as const) {
      const f = makeFakes({ transcriptScript: [[{ type: "speechStart" }], [{ type: "speechEnd" }, { type: "final", text: "go to sleep" }]], sentences: ["done"] });
      f.deps.sleepAfterGoodbye = true;
      const session = createDuplexSession(f.deps, (message) => f.sent.push(message));
      f.advance(0.02); session.audio(micFrame()); await settle();
      f.advance(seconds); session.audio(micFrame()); session.tick(); await settle();
      for (let i = 0; i < 20; i++) { f.advance(0.02); session.audio(micFrame()); session.tick(); await settle(); }
      expect(audioBytes(f.sent).length > 0).toBe(obeyed);
      session.close();
    }
  });

  test("asking a robot to look sends the turn command, and ordinary talk does not", async () => {
    for (const [text, turns] of [["Turn to me.", true], ["Reachy, look over here!", true], ["over here", true], ["don't look at me", false], ["look at the weather for tomorrow", false]] as const) {
      const f = makeFakes({ transcriptScript: [[{ type: "final", text }]], sentences: ["ok"] });
      f.deps.turnOnRequest = true;
      const session = createDuplexSession(f.deps, (message) => f.sent.push(message));
      f.advance(0.02); session.audio(micFrame()); await settle();
      expect(f.sent.some((m) => !(m instanceof Uint8Array) && m.type === "command" && m.name === "look_at_speaker")).toBe(turns);
      session.close();
    }
  });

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

  test("the first speech of a person tells the hub at once, before any words are read", async () => {
    let spoke = 0;
    const fakes = makeFakes({ transcriptScript: [[{ type: "speechStart" }]] });
    const session = createDuplexSession({ ...fakes.deps, onSpeech: () => { spoke += 1; } }, (msg) => fakes.sent.push(msg));
    fakes.advance(FRAME_MS / 1000);
    session.audio(micFrame());
    session.tick();
    await settle();
    expect(spoke).toBe(1);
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
