// VOICE-WARM: priming the chat model while the person is still speaking.
// The warm primes the prompt cache only; no reply may start before the final transcript.
import { afterEach, describe, expect, mock, test } from "bun:test";

const realPrewarm = await import("@/lib/prefixPrewarm");

type PrewarmCall = { actorId: string; surfaceClass: string };
const prewarmCalls: PrewarmCall[] = [];
let prewarmImpl: (...args: unknown[]) => Promise<boolean> = async () => true;

mock.module("@/lib/prefixPrewarm", () => ({
  ...realPrewarm,
  prewarmPrefix: (actorId: string, surfaceClass: string, ...rest: unknown[]) => {
    prewarmCalls.push({ actorId, surfaceClass });
    return prewarmImpl(...rest);
  },
}));

const { makeDuplexDeps } = await import("@/lib/duplexDeps");
const { createDuplexSession } = await import("@/lib/duplexSession");

const actor = { id: "person-nova" } as never;

afterEach(() => {
  prewarmCalls.length = 0;
  prewarmImpl = async () => true;
});

/** Let pending promises and microtasks run before asserting. */
async function settle(): Promise<void> {
  await new Promise<void>((resolve) => setTimeout(resolve, 0));
}

describe("makeDuplexDeps warm()", () => {
  test("primes the spoken prefix for this person without awaiting", () => {
    const deps = makeDuplexDeps(actor, (() => Promise.resolve({ ok: false })) as never);
    expect(typeof deps.warm).toBe("function");
    // Fire and forget: returns undefined synchronously.
    expect(deps.warm!()).toBeUndefined();
    expect(prewarmCalls).toEqual([{ actorId: "person-nova", surfaceClass: "spoken" }]);
  });

  test("warms at most once per 20 seconds", () => {
    const realNow = Date.now;
    let fixed = 1_000_000;
    Date.now = () => fixed;
    try {
      const deps = makeDuplexDeps(actor, (() => Promise.resolve({ ok: false })) as never);
      deps.warm!();
      deps.warm!();
      expect(prewarmCalls).toHaveLength(1);
      // Just under the gap: still throttled.
      fixed += 19_999;
      deps.warm!();
      expect(prewarmCalls).toHaveLength(1);
      // Past the gap: warms again.
      fixed += 1;
      deps.warm!();
      expect(prewarmCalls).toHaveLength(2);
    } finally {
      Date.now = realNow;
    }
  });

  test("swallows a rejected prewarm", async () => {
    prewarmImpl = () => Promise.reject(new Error("engine dropped the socket"));
    const deps = makeDuplexDeps(actor, (() => Promise.resolve({ ok: false })) as never);
    expect(() => deps.warm!()).not.toThrow();
    await settle();
    expect(prewarmCalls).toHaveLength(1);
  });
});

describe("duplex session warm on speechStart", () => {
  const SAMPLE_RATE = 16000;
  const FRAME_SAMPLES = (SAMPLE_RATE * 20) / 1000; // one 20 ms mic frame

  function micFrame(amplitude = 4000): Int16Array {
    const frame = new Int16Array(FRAME_SAMPLES);
    for (let i = 0; i < frame.length; i += 1) frame[i] = amplitude;
    return frame;
  }

  type TranscriptEvent =
    | { type: "speechStart" }
    | { type: "speechEnd" }
    | { type: "partial"; text: string }
    | { type: "final"; text: string };

  function makeFakes(transcriptScript: TranscriptEvent[][], sentences: string[] = ["Hello there."]) {
    let clock = 0;
    const sent: unknown[] = [];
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
    function synthesize(sentence: string): AsyncIterable<Int16Array> {
      void sentence;
      const samples = new Int16Array(Math.round((300 / 1000) * SAMPLE_RATE));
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

  test("calls warm() when speech starts and does not start a reply before the final transcript", async () => {
    const fakes = makeFakes([
      [{ type: "speechStart" }],
      [{ type: "final", text: "tell me about the kitchen" }],
    ]);
    let warmCount = 0;
    const deps = { ...fakes.deps, warm: () => { warmCount += 1; } };
    const session = createDuplexSession(deps, (msg) => fakes.sent.push(msg));

    session.audio(micFrame());
    expect(warmCount).toBe(1);
    // Still mid-speech: no reply generation has been announced yet.
    expect(fakes.sent.filter((msg) => (msg as { type?: string })?.type === "audio")).toHaveLength(0);

    session.audio(micFrame());
    await settle();
    const audioMsgs = fakes.sent.filter((msg) => (msg as { type?: string })?.type === "audio");
    expect(audioMsgs).toHaveLength(1);
    session.close();
  });

  test("warms again on each new speech start within the same session", () => {
    const fakes = makeFakes([[{ type: "speechStart" }], [{ type: "speechStart" }]]);
    let warmCount = 0;
    const deps = { ...fakes.deps, warm: () => { warmCount += 1; } };
    const session = createDuplexSession(deps, (msg) => fakes.sent.push(msg));

    session.audio(micFrame());
    session.audio(micFrame());
    expect(warmCount).toBe(2);
    session.close();
  });

  test("works when deps carry no warm at all", () => {
    const fakes = makeFakes([[{ type: "speechStart" }]]);
    const session = createDuplexSession(fakes.deps, (msg) => fakes.sent.push(msg));
    expect(() => session.audio(micFrame())).not.toThrow();
    session.close();
  });
});