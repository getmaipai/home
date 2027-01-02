import { describe, expect, test, beforeEach, afterEach, spyOn } from "bun:test";
import { SttSession, encodeWav, decodeWav, isLikelySpeech, __setSileroLoaderForTests, __resetSileroLoaderForTests, type Endpointer } from "@/lib/sttSession";
import { __resetStackEngineForTests, __setStackClientForTests } from "@/lib/stackEngine";
import { setHouseholdSettingValue } from "@/lib/settings";
import { startStackFixture, type StackFixture } from "./stackFixture";
import type { SttSessionEvent as SttTestEvent } from "@/lib/sttSession";
import type { SileroVadStream } from "@/lib/sileroVad";

const SAMPLE_RATE = 16_000;
const FRAME = 160; // 10ms @ 16kHz, a plausible mic frame size
let fixture: StackFixture | undefined;

function silenceFrame(): Float32Array {
  return new Float32Array(FRAME);
}

function loudFrame(amplitude = 0.5): Float32Array {
  const out = new Float32Array(FRAME);
  for (let i = 0; i < FRAME; i++) out[i] = amplitude * Math.sin(i);
  return out;
}

function quietFrame(): Float32Array {
  // Below VAD_ONSET_RMS (0.02) but above true silence - typing/fan noise.
  const out = new Float32Array(FRAME);
  for (let i = 0; i < FRAME; i++) out[i] = 0.005 * Math.sin(i);
  return out;
}

function config(overrides: Partial<{ silenceTimeoutS: number; partialIntervalS: number }> = {}) {
  return { sampleRate: 16_000, silenceTimeoutS: 0.3, partialIntervalS: 10, ...overrides };
}

function transcriptionCalls(): number {
  return fixture?.calls.filter((call) => call === "POST /v1/audio/transcriptions").length ?? 0;
}

async function flush(): Promise<void> {
  // pushPcm() chains through async work (the RMS fallback path is
  // synchronous per frame, but emitPartial()/finalize() are not) - give
  // the microtask queue a few turns to drain between pushed frames.
  await new Promise((r) => setTimeout(r, 10));
}

async function settleEndpoint(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 280));
  await flush();
}

afterEach(() => {
  fixture?.stop();
  fixture = undefined;
  __resetStackEngineForTests();
  __setStackClientForTests(null);
  __resetSileroLoaderForTests();
});

beforeEach(() => __setSileroLoaderForTests(async () => null));

function scriptTranscript(text: string): void {
  fixture = startStackFixture({ "POST /v1/audio/transcriptions": async () => Response.json({ text }) });
  setHouseholdSettingValue("engines.stack.url", fixture.url);
  __setStackClientForTests(fixture.client);
}

async function pushPause(session: SttSession, pauseMs: number): Promise<void> {
  for (let i = 0; i < pauseMs / 10; i++) session.pushPcm(silenceFrame());
  await flush();
}

async function pushSentence(session: SttSession, pauseMs: number): Promise<void> {
  for (let i = 0; i < 30; i++) session.pushPcm(loudFrame());
  await flush();
  await pushPause(session, pauseMs);
  for (let i = 0; i < 30; i++) session.pushPcm(loudFrame());
  await flush();
  for (let i = 0; i < 40; i++) session.pushPcm(silenceFrame());
  await flush();
  await flush();
}

function finals(events: SttTestEvent[]): SttTestEvent[] {
  return events.filter((event) => event.t === "final");
}

function endpointConfig(endpointer: Endpointer, holdS = 0.8, overrides: Partial<{ silenceTimeoutS: number; partialIntervalS: number }> = {}) {
  return { ...config(overrides), endpointing: { endpointer, holdS } };
}

describe("SttSession reply pause", () => {
  test("first voiced partial arrives at 0.5 seconds, once, and the next early partial follows 0.5 seconds later", async () => {
    scriptTranscript("spoken words");
    const events: SttTestEvent[] = [];
    const session = new SttSession(config({ partialIntervalS: 0.25 }), (event) => events.push(event));
    for (let i = 0; i < 50; i++) { session.pushPcm(loudFrame()); if (i === 48) await flush(); }
    await flush();
    expect(events.filter((event) => event.t === "partial")).toHaveLength(1);
    for (let i = 0; i < 49; i++) session.pushPcm(loudFrame());
    await flush();
    expect(events.filter((event) => event.t === "partial")).toHaveLength(1);
    for (let i = 0; i < 1; i++) { session.pushPcm(loudFrame()); await flush(); }
    await flush();
    expect(events.filter((event) => event.t === "partial")).toHaveLength(2);
    session.close();
  });
  let voice = false;
  async function voicedSession(now: () => number = () => 1000) {
    const events: SttTestEvent[] = [];
    voice = false;
    __setSileroLoaderForTests(async () => ({
      failed: false,
      push: async () => [voice ? 0.9 : 0.1],
      reset: () => {},
    } as unknown as SileroVadStream));
    const session = new SttSession(config({ silenceTimeoutS: 0.8 }), (event) => events.push(event), now);
    await flush();
    return { session, events };
  }
  async function frames(session: SttSession, count: number, voiced: boolean) {
    voice = voiced;
    for (let i = 0; i < count; i++) session.pushPcm(voiced ? loudFrame() : silenceFrame());
    await flush();
  }
  // A partial transcript can land at any moment (it depends on how fast the recognizer answers), so these tests read only the pause events.
  const types = (events: SttTestEvent[]) => events.map((event) => event.t).filter((type) => type !== "partial");

  afterEach(() => __resetSileroLoaderForTests());

  test("without played_ms, a voiced onset only emits vad", async () => {
    const { session, events } = await voicedSession();
    await frames(session, 1, true);
    expect(types(events)).toEqual(["vad"]);
    session.close();
  });

  test("a playing reply is paused right after the vad onset", async () => {
    const { session, events } = await voicedSession();
    session.notePlayback("reply", 0, 1000);
    await frames(session, 1, true);
    expect(types(events)).toEqual(["vad", "reply_pause"]);
    session.close();
  });

  test("voice that continues past 0.4 s confirms the speech and sends no resume", async () => {
    const { session, events } = await voicedSession();
    session.notePlayback("reply", 0, 1000);
    await frames(session, 60, true);
    expect(types(events)).toEqual(["vad", "reply_pause"]);
    session.close();
  });

  test("silence after a short burst resumes the reply once, after 0.4 s", async () => {
    const { session, events } = await voicedSession();
    session.notePlayback("reply", 0, 1000);
    await frames(session, 1, true);
    await frames(session, 30, false);
    expect(types(events)).toEqual(["vad", "reply_pause"]);
    await frames(session, 20, false);
    expect(types(events).filter((type) => type === "reply_resume")).toHaveLength(1);
    session.close();
  });

  test("a third unconfirmed burst within 10 s is not paused", async () => {
    const { session, events } = await voicedSession();
    session.notePlayback("reply", 0, 1000);
    for (let burst = 0; burst < 3; burst++) {
      await frames(session, 1, true);
      await frames(session, 120, false); // resumes at 0.4 s, then the utterance ends and the state resets
    }
    expect(types(events).filter((type) => type === "reply_pause")).toHaveLength(2);
    expect(types(events).filter((type) => type === "reply_resume")).toHaveLength(2);
    session.close();
  });

  test("a pause still open at 1.5 s counts as confirmed and never resumes", async () => {
    const { session, events } = await voicedSession();
    session.notePlayback("reply", 0, 1000);
    await frames(session, 1, true);
    await frames(session, 12, true);
    await frames(session, 3, false);
    await frames(session, 140, true);
    expect(types(events).filter((type) => type === "reply_resume")).toHaveLength(0);
    session.close();
  });

  test("a short sound that ends the utterance while paused resumes the reply with no speech found", async () => {
    const { session, events } = await voicedSession();
    session.notePlayback("reply", 0, 1000);
    session.close();
    const second = await voicedSession();
    second.session.notePlayback("reply", 0, 1000);
    await frames(second.session, 1, true);
    await frames(second.session, 100, false);
    expect(types(second.events).filter((type) => type === "reply_resume")).toHaveLength(1);
    void events;
    second.session.close();
  });

  test("a pause the server stopped managing (voice confirmed) still resumes the reply when the transcript holds no speech", async () => {
    scriptTranscript("");
    const { session, events } = await voicedSession();
    session.notePlayback("reply", 0, 1000);
    await frames(session, 60, true);
    expect(types(events)).toEqual(["vad", "reply_pause"]);
    await frames(session, 120, false);
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(types(events).filter((type) => type === "reply_resume")).toHaveLength(1);
    expect(types(events)).toContain("no_speech");
    session.close();
  });

  test("a confirmed pause whose transcript is real speech sends no resume", async () => {
    scriptTranscript("did he really win four");
    const { session, events } = await voicedSession();
    session.notePlayback("reply", 0, 1000);
    await frames(session, 60, true);
    await frames(session, 120, false);
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(types(events).filter((type) => type === "reply_resume")).toHaveLength(0);
    expect(events.some((event) => event.t === "final")).toBe(true);
    session.close();
  });

  test("a playback report older than 700 ms does not count as playing", async () => {
    const { session, events } = await voicedSession(() => 2000);
    session.notePlayback("reply", 0, 1000);
    await frames(session, 1, true);
    expect(types(events)).toEqual(["vad"]);
    session.close();
  });
});

describe("SttSession speech clip callback", () => {
  test("calls once at finalize with a copied clip capped at ten seconds", async () => {
    scriptTranscript("hello there");
    const clips: Array<{ clip: Float32Array; rate: number }> = [];
    const session = new SttSession({ ...config(), onSpeechClip: (clip, rate) => clips.push({ clip, rate }) }, () => {});
    for (let i = 0; i < 11 * 100; i++) session.pushPcm(loudFrame());
    await flush();
    for (let i = 0; i < 80; i++) session.pushPcm(silenceFrame());
    await flush(); await flush();
    expect(clips).toHaveLength(1);
    expect(clips[0]!.rate).toBe(SAMPLE_RATE);
    expect(clips[0]!.clip.length).toBeLessThanOrEqual(10 * SAMPLE_RATE);
    expect(clips[0]!.clip.length).toBeGreaterThanOrEqual(SAMPLE_RATE);
  });

  test("setting off skips eligibility and makes no capture copy", async () => {
    scriptTranscript("hello there");
    let predicateCalls = 0, callbackCalls = 0;
    const flattenSpy = spyOn(SttSession.prototype as any, "flatten");
    const session = new SttSession({ ...config(), onSpeechClip: () => { callbackCalls++; }, shouldCaptureClip: () => { predicateCalls++; return false; } }, () => {});
    for (let i = 0; i < 110; i++) session.pushPcm(loudFrame());
    await flush();
    for (let i = 0; i < 80; i++) session.pushPcm(silenceFrame());
    await flush(); await flush();
    expect(predicateCalls).toBe(1);
    expect(callbackCalls).toBe(0);
    // Early cadence partials (0.5 s and 1.0 s; with real sockets the second can be skipped while the first is still in flight) and the final
    // transcription; capture adds no flatten.
    expect(flattenSpy.mock.calls.length).toBeGreaterThanOrEqual(2);
    expect(flattenSpy.mock.calls.length).toBeLessThanOrEqual(3);
    flattenSpy.mockRestore();
    session.close();
  });

  test("does not call when unset or when voiced speech is shorter than one second", async () => {
    scriptTranscript("hello there");
    let calls = 0;
    const session = new SttSession({ ...config(), onSpeechClip: () => { calls++; } }, () => {});
    for (let i = 0; i < 50; i++) session.pushPcm(loudFrame());
    await flush();
    for (let i = 0; i < 80; i++) session.pushPcm(silenceFrame());
    await flush(); await flush();
    expect(calls).toBe(0);
  });
});

describe("SttSession - RMS fallback VAD (no Silero model installed in tests)", () => {
  test("a held mid-sentence pause that resumes produces one final carrying the whole utterance and nothing else", async () => {
    const receivedSamples: number[] = [];
    fixture = startStackFixture({
      "POST /v1/audio/transcriptions": async (req) => {
        const form = await req.formData();
        const file = form.get("file") as unknown as File;
        receivedSamples.push((file.size - 44) / 2);
        return Response.json({ text: "the whole resumed utterance" });
      },
    });
    setHouseholdSettingValue("engines.stack.url", fixture.url);
    __setStackClientForTests(fixture.client);
    const events: SttTestEvent[] = [];
    let endpointCalls = 0;
    const session = new SttSession(endpointConfig({ isComplete: async () => endpointCalls++ > 0 }), (e) => events.push(e));

    for (let i = 0; i < 30; i++) session.pushPcm(loudFrame());
    await flush();
    await pushPause(session, 600);
    expect(finals(events)).toHaveLength(0);
    for (let i = 0; i < 30; i++) session.pushPcm(loudFrame());
    await flush();
    for (let i = 0; i < 30; i++) session.pushPcm(silenceFrame());
    await flush();
    await flush();

    expect(finals(events)).toEqual([{ t: "final", v: "the whole resumed utterance" }]);
    expect(events.filter((event) => event.t === "no_speech" || event.t === "error")).toHaveLength(0);
    expect(receivedSamples).toHaveLength(3); // early cadence partial, edge partial, then the whole utterance (DUPLEX-EDGE)
    expect(receivedSamples[1]).toBeGreaterThan(30 * FRAME * 2); // the final decode carries the whole utterance
    session.close();
  });

  test("a held pause that never resumes ends at the hold limit with one final and no second event", async () => {
    scriptTranscript("held utterance");
    const events: SttTestEvent[] = [];
    let endpointCalls = 0;
    const session = new SttSession(endpointConfig({ isComplete: async () => { endpointCalls++; return false; } }, 0.2), (e) => events.push(e));

    for (let i = 0; i < 30; i++) session.pushPcm(loudFrame());
    await flush();
    await pushPause(session, 600);
    // The final waits on a transcription request, which can outlast one flush under load (issue 279).
    for (let i = 0; i < 100 && finals(events).length === 0; i++) await flush();
    const afterHold = [...events];
    await new Promise((resolve) => setTimeout(resolve, 100));

    expect(finals(events)).toHaveLength(1);
    expect(events).toEqual(afterHold);
    expect(endpointCalls).toBe(1);
    expect(transcriptionCalls()).toBe(1);
    session.close();
  });

  test("the first fragment of a held utterance is never sent as its own final", async () => {
    scriptTranscript("whole utterance, not the fragment");
    const events: SttTestEvent[] = [];
    let endpointCalls = 0;
    const session = new SttSession(endpointConfig({ isComplete: async () => endpointCalls++ > 0 }), (e) => events.push(e));

    for (let i = 0; i < 30; i++) session.pushPcm(loudFrame());
    await flush();
    await pushPause(session, 600);
    expect(finals(events)).toHaveLength(0);
    for (let i = 0; i < 30; i++) session.pushPcm(loudFrame());
    await flush();
    for (let i = 0; i < 30; i++) session.pushPcm(silenceFrame());
    await flush();
    await flush();

    expect(finals(events)).toEqual([{ t: "final", v: "whole utterance, not the fragment" }]);
    expect(transcriptionCalls()).toBe(3); // early cadence partial, edge partial, then the whole utterance (DUPLEX-EDGE)
    session.close();
  });

  test("with no endpointer, a 600 ms pause ends the utterance as before", async () => {
    scriptTranscript("one utterance");
    const events: SttTestEvent[] = [];
    const session = new SttSession(config(), (e) => events.push(e));

    for (let i = 0; i < 30; i++) session.pushPcm(loudFrame());
    await flush();
    await pushPause(session, 600);
    for (let i = 0; i < 30; i++) session.pushPcm(loudFrame());
    await flush();
    for (let i = 0; i < 30; i++) session.pushPcm(silenceFrame());
    await new Promise((resolve) => setTimeout(resolve, 100));

    expect(finals(events)).toHaveLength(2);
    expect(transcriptionCalls()).toBe(2);
    session.close();
  });

  test("with the endpointer on and answering not finished, a 600 ms mid-sentence pause does not end the utterance", async () => {
    scriptTranscript("whole sentence");
    const events: SttTestEvent[] = [];
    let endpointCalls = 0;
    const endpointer = { isComplete: async () => endpointCalls++ === 0 ? false : true };
    const session = new SttSession(endpointConfig(endpointer), (e) => events.push(e));

    for (let i = 0; i < 30; i++) session.pushPcm(loudFrame());
    await flush();
    await pushPause(session, 600);
    for (let i = 0; i < 30; i++) session.pushPcm(loudFrame());
    await flush();
    for (let i = 0; i < 30; i++) session.pushPcm(silenceFrame());
    await flush();
    await flush();

    expect(endpointCalls).toBe(2);
    expect(finals(events)).toHaveLength(1);
    expect(transcriptionCalls()).toBe(3); // early cadence partial, edge partial, then the whole utterance (DUPLEX-EDGE)
    session.close();
  });

  test("a finished partial commits after 500 ms while the endpointer remains unsure", async () => {
    scriptTranscript("Why do cats purr?");
    const events: SttTestEvent[] = [];
    const session = new SttSession(endpointConfig({ isComplete: async () => false }, 0.8, { silenceTimeoutS: 0.8 }), (e) => events.push(e));
    for (let i = 0; i < 30; i++) session.pushPcm(loudFrame());
    await flush();
    await pushPause(session, 500);
    // Real audio keeps arriving, so the rule is re-judged on every frame once the partial's text is back; with real sockets that text can
    // land after the test's last frame, so keep feeding silence (up to about 3 s) until the turn commits.
    for (let i = 0; i < 300 && finals(events).length === 0; i++) { session.pushPcm(silenceFrame()); await flush(); }
    expect(finals(events)).toEqual([{ t: "final", v: "Why do cats purr?" }]);
    session.close();
  });

  test("a session with its own sentence commit time ends a finished sentence that early (duplex, 2026-12-20)", async () => {
    scriptTranscript("Why do cats purr?");
    const events: SttTestEvent[] = [];
    const session = new SttSession({ ...config({ silenceTimeoutS: 0.75 }), sentenceCommitS: 0.3 }, (e) => events.push(e));
    for (let i = 0; i < 30; i++) session.pushPcm(loudFrame());
    await flush();
    await pushPause(session, 320);
    // Silence keeps arriving until the partial's text is back; the turn must still commit well before 500 ms of it.
    let silentMs = 320;
    for (let i = 0; i < 12 && finals(events).length === 0; i++) { session.pushPcm(silenceFrame()); silentMs += 10; await flush(); }
    expect(finals(events)).toEqual([{ t: "final", v: "Why do cats purr?" }]);
    expect(silentMs).toBeLessThan(450);
    session.close();
  });

  test("without its own sentence commit time a finished sentence still waits 500 ms", async () => {
    scriptTranscript("Why do cats purr?");
    const events: SttTestEvent[] = [];
    const session = new SttSession(config({ silenceTimeoutS: 0.75 }), (e) => events.push(e));
    for (let i = 0; i < 30; i++) session.pushPcm(loudFrame());
    await flush();
    await pushPause(session, 340);
    await flush();
    expect(finals(events)).toHaveLength(0);
    session.close();
  });

  test("unfinished partial keeps the configured endpointer hold", async () => {
    scriptTranscript("so I was thinking, and");
    const events: SttTestEvent[] = [];
    const session = new SttSession(endpointConfig({ isComplete: async () => false }, 0.4, { silenceTimeoutS: 0.3 }), (e) => events.push(e));
    for (let i = 0; i < 30; i++) session.pushPcm(loudFrame());
    await flush();
    await pushPause(session, 500);
    expect(finals(events)).toHaveLength(0);
    await pushPause(session, 200);
    // Real audio keeps arriving, so the rule is re-judged on every frame once the partial's text is back; with real sockets that text can
    // land after the test's last frame, so keep feeding silence (up to about 3 s) until the turn commits.
    for (let i = 0; i < 300 && finals(events).length === 0; i++) { session.pushPcm(silenceFrame()); await flush(); }
    expect(finals(events)).toHaveLength(1);
    session.close();
  });

  test("a finished partial that resumes before 500 ms stays in the same utterance", async () => {
    scriptTranscript("The whole sentence continues.");
    const events: SttTestEvent[] = [];
    const session = new SttSession(endpointConfig({ isComplete: async () => false }, 0.8, { silenceTimeoutS: 0.8 }), (e) => events.push(e));
    for (let i = 0; i < 30; i++) session.pushPcm(loudFrame());
    await flush();
    await pushPause(session, 300);
    expect(finals(events)).toHaveLength(0);
    for (let i = 0; i < 30; i++) session.pushPcm(loudFrame());
    await flush();
    expect(finals(events)).toHaveLength(0);
    await pushPause(session, 500);
    for (let i = 0; i < 300 && finals(events).length === 0; i++) { session.pushPcm(silenceFrame()); await flush(); } // real sockets: the text can land after the last frame
    expect(finals(events)).toHaveLength(1);
    session.close();
  });

  test("with the endpointer on and answering finished, the utterance ends at the base silence", async () => {
    scriptTranscript("finished");
    const events: SttTestEvent[] = [];
    const session = new SttSession(endpointConfig({ isComplete: async () => true }), (e) => events.push(e));

    for (let i = 0; i < 30; i++) session.pushPcm(loudFrame());
    await flush();
    await pushPause(session, 300);
    await flush();

    expect(finals(events)).toHaveLength(1);
    expect(transcriptionCalls()).toBe(1);
    session.close();
  });

  test("an end-of-turn judge that never says finished is overruled at 1.2 s of silence", async () => {
    scriptTranscript("I want to");
    const events: SttTestEvent[] = [];
    let calls = 0;
    const session = new SttSession(endpointConfig({ isComplete: async () => { calls++; return false; } }, 0.8, { silenceTimeoutS: 0.4 }), (e) => events.push(e));
    for (let i = 0; i < 30; i++) session.pushPcm(loudFrame());
    await flush();
    await pushPause(session, 400);
    await settleEndpoint();
    expect(calls).toBe(1); // the quick candidate: asked as soon as the pause reaches 0.4 s
    await pushPause(session, 700);
    expect(finals(events)).toHaveLength(0);
    await pushPause(session, 120);
    await flush();
    expect(finals(events)).toHaveLength(1);
    session.close();
  });

  test("a pause longer than the hold still ends the utterance", async () => {
    scriptTranscript("held sentence");
    const events: SttTestEvent[] = [];
    let calls = 0;
    const session = new SttSession(endpointConfig({ isComplete: async () => { calls++; return false; } }, 0.2), (e) => events.push(e));

    for (let i = 0; i < 30; i++) session.pushPcm(loudFrame());
    await flush();
    await pushPause(session, 500);

    expect(finals(events)).toHaveLength(1);
    expect(calls).toBe(1);
    session.close();
  });

  test("an endpointer that throws or hangs fails open to the normal end", async () => {
    for (const endpointer of [
      { isComplete: async () => { throw new Error("private transcript must not appear"); } },
      { isComplete: () => new Promise<boolean>(() => {}) },
    ]) {
      scriptTranscript("fail open");
      const events: SttTestEvent[] = [];
      const session = new SttSession(endpointConfig(endpointer), (e) => events.push(e));
      for (let i = 0; i < 30; i++) session.pushPcm(loudFrame());
      await flush();
      await pushPause(session, 300);
      await settleEndpoint();
      await flush();
      expect(finals(events)).toHaveLength(1);
      session.close();
      fixture?.stop();
      fixture = undefined;
      __resetStackEngineForTests();
      __setStackClientForTests(null);
    }
  });

  test("the endpointer is asked once per silence run, not once per frame", async () => {
    scriptTranscript("one silence");
    const events: SttTestEvent[] = [];
    let calls = 0;
    const session = new SttSession(endpointConfig({ isComplete: async () => { calls++; return false; } }, 1), (e) => events.push(e));
    for (let i = 0; i < 30; i++) session.pushPcm(loudFrame());
    await flush();
    await pushPause(session, 300);
    await settleEndpoint();
    expect(calls).toBe(1);
    session.close();
  });

  test("vad speaking false is sent when the utterance ends, not at the first silent frame, in hold mode", async () => {
    scriptTranscript("held");
    const events: SttTestEvent[] = [];
    const session = new SttSession(endpointConfig({ isComplete: async () => false }, 0.2), (e) => events.push(e));
    for (let i = 0; i < 30; i++) session.pushPcm(loudFrame());
    await flush();
    await pushPause(session, 350);
    expect(events.some((e) => e.t === "vad" && e.speaking === false)).toBe(false);
    await pushPause(session, 200);
    expect(events.some((e) => e.t === "vad" && e.speaking === false)).toBe(true);
    session.close();
  });

  test("DUPLEX-EDGE: with the end-of-turn check on, the first silent frame already transcribes, and the final reuses that text", async () => {
    scriptTranscript("edge words");
    const events: SttTestEvent[] = [];
    const session = new SttSession(endpointConfig({ isComplete: async () => true }, 0.2), (e) => events.push(e));
    for (let i = 0; i < 30; i++) session.pushPcm(loudFrame());
    await flush();
    session.pushPcm(silenceFrame());
    await flush();
    expect(transcriptionCalls()).toBe(1);
    await pushPause(session, 800);
    await flush();
    expect(finals(events)).toEqual([{ t: "final", v: "edge words" }]);
    expect(transcriptionCalls()).toBe(1);
    session.close();
  });

  test("barge-in: the first four partials of an utterance come every 0.5 s of speech, then the configured 1.5 s cadence", async () => {
    scriptTranscript("talking over her");
    const events: SttTestEvent[] = [];
    const session = new SttSession(config({ partialIntervalS: 1.5 }), (e) => events.push(e));
    for (let i = 0; i < 260; i++) { session.pushPcm(loudFrame()); if (i % 25 === 24) await flush(); }
    await flush();
    expect(events.filter((e) => e.t === "partial")).toHaveLength(4); // 0.5, 1.0, 1.5 and 2.0 s; the next is due at 3.5 s
    session.close();
  });

  test("STT-SMARTTURN-01: the partial transcribed at the first silent frame carries edge: true once the silence has lasted 0.2 s; a cadence partial does not", async () => {
    scriptTranscript("edge words");
    const events: SttTestEvent[] = [];
    // Early first partial, then the 0.1 s configured cadence while voice continues.
    const session = new SttSession(endpointConfig({ isComplete: async () => true }, 0.2, { partialIntervalS: 0.1 }), (e) => events.push(e));
    for (let i = 0; i < 50; i++) { session.pushPcm(loudFrame()); if (i === 48) await flush(); }
    await flush();
    const cadence = events.filter((e) => e.t === "partial");
    expect(cadence.length).toBeGreaterThan(0);
    expect(cadence.every((e) => !("edge" in e))).toBe(true);
    session.pushPcm(silenceFrame());
    await flush();
    expect(transcriptionCalls()).toBe(cadence.length + 1); // decoded at the first silent frame, so the words are ready early
    expect(events.filter((e) => e.t === "partial" && "edge" in e)).toEqual([]); // but not marked edge until the gap is a real pause
    await pushPause(session, 200);
    const edge = events.filter((e) => e.t === "partial" && "edge" in e);
    expect(edge).toEqual([{ t: "partial", v: "edge words", edge: true }]);
    await pushPause(session, 600);
    await flush();
    expect(finals(events)).toEqual([{ t: "final", v: "edge words" }]);
    session.close();
  });

  test("STT-SMARTTURN-01: a gap shorter than 0.2 s between words sends its transcript as a plain partial, never as an edge (ten edge partials in one question, dev hub 2026-11-12)", async () => {
    scriptTranscript("what is");
    const events: SttTestEvent[] = [];
    const session = new SttSession(config({ silenceTimeoutS: 0.5 }), (e) => events.push(e));
    for (let i = 0; i < 30; i++) session.pushPcm(loudFrame());
    await flush();
    await pushPause(session, 100); // an inter-word gap
    for (let i = 0; i < 30; i++) session.pushPcm(loudFrame()); // the voice comes back
    await flush();
    expect(events.filter((e) => e.t === "partial").every((event) => event.t === "partial" && event.v === "what is")).toBe(true);
    expect(events.some((e) => e.t === "partial" && "edge" in e)).toBe(false);
    // The real pause: frames arrive in real time there, so the decode lands before the silence timer; here the pause is pushed in two parts.
    await pushPause(session, 250);
    await flush();
    expect(events.filter((e) => e.t === "partial" && "edge" in e)).toHaveLength(1);
    await pushPause(session, 450);
    await flush();
    expect(finals(events)).toHaveLength(1);
    session.close();
  });

  test("edge partial carries the unfinished marker", async () => {
    scriptTranscript("what is a good name for a small grey cat?");
    const events: SttTestEvent[] = [];
    const session = new SttSession({ ...config({ silenceTimeoutS: 0.6 }), turnEnd: (text) => ({ unfinished: !text.endsWith("?") }) }, (e) => events.push(e));
    for (let i = 0; i < 30; i++) session.pushPcm(loudFrame());
    await flush();
    await pushPause(session, 250);
    const edge = events.filter((e) => e.t === "partial" && "edge" in e);
    expect(edge).toEqual([{ t: "partial", v: "what is a good name for a small grey cat?", edge: true, end: { unfinished: false } }]);
    session.close();
  });

  test("a session with its own edge silence marks the edge partial that early, and the default still waits 0.2 s", async () => {
    for (const [edgeSilenceS, pauseMs, expected] of [[0.1, 140, 1], [undefined, 140, 0], [undefined, 250, 1]] as const) {
      scriptTranscript("what is a good name for a small grey cat?");
      const events: SttTestEvent[] = [];
      const session = new SttSession({ ...config({ silenceTimeoutS: 0.9 }), ...(edgeSilenceS === undefined ? {} : { edgeSilenceS }) }, (e) => events.push(e));
      for (let i = 0; i < 30; i++) session.pushPcm(loudFrame());
      await flush();
      await pushPause(session, pauseMs);
      await flush();
      expect(events.filter((e) => e.t === "partial" && "edge" in e)).toHaveLength(expected);
      session.close();
      fixture?.stop();
    }
  });

  test("silence alone never opens an utterance or calls transcribe", async () => {
    const events: SttTestEvent[] = [];
    const session = new SttSession(config(), (e) => events.push(e));

    for (let i = 0; i < 20; i++) session.pushPcm(silenceFrame());
    await flush();

    expect(events.some((e) => e.t === "vad" && e.speaking)).toBe(false);
    expect(transcriptionCalls()).toBe(0);
    session.close();
  });

  test("typing/fan-level noise (above true silence, below VAD_ONSET_RMS) never opens an utterance", async () => {
    scriptTranscript("should never fire");
    const events: SttTestEvent[] = [];
    const session = new SttSession(config(), (e) => events.push(e));

    for (let i = 0; i < 40; i++) session.pushPcm(quietFrame());
    await flush();

    expect(events.some((e) => e.t === "vad" && e.speaking)).toBe(false);
    expect(transcriptionCalls()).toBe(0);
    session.close();
  });

  test("a loud tone opens an utterance, and silence past the timeout finalizes it with the scripted transcript", async () => {
    scriptTranscript("hello there");
    const events: SttTestEvent[] = [];
    const session = new SttSession(config({ silenceTimeoutS: 0.05 }), (e) => events.push(e));

    for (let i = 0; i < 20; i++) session.pushPcm(loudFrame());
    await flush();
    expect(events.some((e) => e.t === "vad" && e.speaking === true)).toBe(true);

    // Enough silence frames to clear the timeout (160 samples/frame @ 16kHz = 10ms/frame).
    for (let i = 0; i < 10; i++) session.pushPcm(silenceFrame());
    await flush();
    await flush();

    expect(transcriptionCalls()).toBeGreaterThan(0);
    const final = events.find((e) => e.t === "final");
    expect(final).toEqual({ t: "final", v: "hello there" });
    const timing = events.find((e) => e.t === "timing");
    expect(timing).toEqual({ t: "timing", speech_end_to_final_ms: expect.any(Number), silence_wait_ms: expect.any(Number) });
    // a real duration, never an epoch time (the stamps were once read after reset() and came out as Date.now())
    expect((timing as { speech_end_to_final_ms: number }).speech_end_to_final_ms).toBeLessThan(60_000);
    expect((timing as { silence_wait_ms: number }).silence_wait_ms).toBeLessThan(60_000);
    expect(events.findIndex((e) => e.t === "timing")).toBeLessThan(events.findIndex((e) => e.t === "final"));
    session.close();
  });

  test("the speech socket never sends a raw engine message to the browser", async () => {
    const sentinel = "unique-engine-sentinel";
    fixture = startStackFixture({ "POST /v1/audio/transcriptions": async () => Response.json({ error: sentinel }, { status: 503 }) });
    setHouseholdSettingValue("engines.stack.url", fixture.url);
    __setStackClientForTests(fixture.client);
    const errorLog = spyOn(console, "error").mockImplementation(() => {});
    const events: SttTestEvent[] = [];
    const session = new SttSession(config({ silenceTimeoutS: 0.05 }), (event) => events.push(event));
    for (let i = 0; i < 20; i++) session.pushPcm(loudFrame());
    await flush();
    for (let i = 0; i < 10; i++) session.pushPcm(silenceFrame());
    await flush();
    await flush();
    const error = events.find((event) => event.t === "error");
    expect(error?.t === "error" && error.v.includes(sentinel)).toBe(false);
    expect(JSON.stringify(errorLog.mock.calls).includes(sentinel)).toBe(true);
    session.close();
    errorLog.mockRestore();
  });

  test("an empty buffer shorter than the minimum speech fraction reports no_speech, not final", async () => {
    scriptTranscript("should not be reached");
    const events: SttTestEvent[] = [];
    const session = new SttSession(config({ silenceTimeoutS: 0.01 }), (e) => events.push(e));

    // One loud frame (10ms) is well under MIN_SPEECH_SAMPLES_FRAC (0.2s).
    session.pushPcm(loudFrame());
    await flush();
    session.pushPcm(silenceFrame());
    await flush();
    await flush();

    expect(events.some((e) => e.t === "no_speech")).toBe(true);
    expect(events.some((e) => e.t === "final")).toBe(false);
    session.close();
  });

  test("a transcript that's only a bracketed annotation is treated as no_speech, not a real turn", async () => {
    scriptTranscript("(keyboard clicking)");
    const events: SttTestEvent[] = [];
    const session = new SttSession(config({ silenceTimeoutS: 0.05 }), (e) => events.push(e));

    for (let i = 0; i < 30; i++) session.pushPcm(loudFrame());
    await flush();
    for (let i = 0; i < 10; i++) session.pushPcm(silenceFrame());
    await flush();
    await flush();

    expect(events.some((e) => e.t === "no_speech")).toBe(true);
    expect(events.some((e) => e.t === "final")).toBe(false);
    session.close();
  });

  test("end() flushes an in-progress utterance without waiting for the silence timeout", async () => {
    scriptTranscript("flushed early");
    const events: SttTestEvent[] = [];
    // A long timeout that would never fire on its own within this test.
    const session = new SttSession(config({ silenceTimeoutS: 10 }), (e) => events.push(e));

    for (let i = 0; i < 20; i++) session.pushPcm(loudFrame());
    await flush();
    session.end();
    await flush();
    await flush();

    expect(events.some((e) => e.t === "final" && e.v === "flushed early")).toBe(true);
    session.close();
  });

  test("end() on a listen where nobody spoke answers no_speech at once", async () => {
    const events: SttTestEvent[] = [];
    const session = new SttSession(config({ silenceTimeoutS: 10 }), (e) => events.push(e));

    for (let i = 0; i < 5; i++) session.pushPcm(silenceFrame());
    await flush();
    session.end();
    await flush();
    await flush();

    expect(events.filter((e) => e.t === "no_speech")).toHaveLength(1);
    expect(events.some((e) => e.t === "final")).toBe(false);
    session.close();
  });

  test("a shorter line limit ends an unbroken sound at that limit, and without it the line runs on", async () => {
    for (const limit of [12, undefined]) {
      scriptTranscript("ended at the limit");
      const events: SttTestEvent[] = [];
      const session = new SttSession(config({ silenceTimeoutS: 60, ...(limit ? { maxSpeechS: limit } : {}) }), (e) => events.push(e));
      const frames = (13 * SAMPLE_RATE) / FRAME;
      for (let i = 0; i < frames; i++) { session.pushPcm(loudFrame()); if (i % 100 === 99) await flush(); }
      await flush();
      await flush();
      expect(events.some((e) => e.t === "final" && e.v === "ended at the limit")).toBe(limit !== undefined);
      session.close();
    }
  });
  // A kept clip is a finished recording followed at once by live room sound. With the end-of-turn model saying "not finished", a line needs
  // 1.2 s of quiet to end, the clip's pad is 0.8 s, and a television gives no quiet after it: the line ran to the limit and a sleeping
  // robot gave up first (a robot, 2027-01-02). end() closes the line where the recording ends.
  test("end() closes a line inside the hold, where the pause alone would not before more sound arrives", async () => {
    for (const ended of [true, false]) {
      scriptTranscript("the clip's words");
      const events: SttTestEvent[] = [];
      const session = new SttSession({ ...config({ silenceTimeoutS: 0.4 }), endpointing: { endpointer: { isComplete: async () => false }, holdS: 0.8 } }, (e) => events.push(e));
      for (let i = 0; i < (2 * SAMPLE_RATE) / FRAME; i++) session.pushPcm(loudFrame());
      for (let i = 0; i < (0.8 * SAMPLE_RATE) / FRAME; i++) session.pushPcm(new Float32Array(FRAME));
      if (ended) session.end();
      await flush();
      for (let i = 0; i < (2 * SAMPLE_RATE) / FRAME; i++) { session.pushPcm(loudFrame()); if (i % 100 === 99) await flush(); }
      await flush();
      await flush();
      expect(events.some((e) => e.t === "final" && e.v === "the clip's words")).toBe(ended);
      session.close();
    }
  });
  test("the robot call asks for a 12 second line limit, with or without the end-of-turn model", async () => {
    const { DUPLEX_STT_CONFIG, duplexSttConfig } = await import("@/lib/duplexSpeech");
    expect(DUPLEX_STT_CONFIG.maxSpeechS).toBe(12);
    expect(duplexSttConfig().maxSpeechS).toBe(12);
  });

  test("the 30s force-flush fires on an unbroken loud tone that never dips into silence", async () => {
    scriptTranscript("force flushed");
    const events: SttTestEvent[] = [];
    const session = new SttSession(config({ silenceTimeoutS: 60 }), (e) => events.push(e));

    // 30s @ 16kHz / 160-sample frames = 3000 frames to cross MAX_SPEECH_SECONDS.
    const framesFor30s = (30 * SAMPLE_RATE) / FRAME;
    for (let i = 0; i < framesFor30s + 5; i++) {
      session.pushPcm(loudFrame());
      if (i % 100 === 99) await flush();
    }
    await flush();
    await flush();

    expect(events.some((e) => e.t === "final" && e.v === "force flushed")).toBe(true);
    session.close();
  });
});

describe("SttSession hold event (HUM-31)", () => {
  test("a not-complete answer after 2 s of speech sends one hold", async () => {
    scriptTranscript("still thinking about it");
    const events: SttTestEvent[] = [];
    const session = new SttSession(endpointConfig({ isComplete: async () => false }, 0.8), (e) => events.push(e));
    for (let i = 0; i < 200; i++) { session.pushPcm(loudFrame()); if (i % 50 === 49) await flush(); }
    await flush();
    await pushPause(session, 500);
    expect(events.filter((event) => event.t === "hold")).toHaveLength(1);
    session.close();
  });

  test("after 1 s of speech a not-complete answer sends no hold", async () => {
    scriptTranscript("short burst");
    const events: SttTestEvent[] = [];
    const session = new SttSession(endpointConfig({ isComplete: async () => false }, 0.8), (e) => events.push(e));
    for (let i = 0; i < 100; i++) { session.pushPcm(loudFrame()); if (i % 50 === 49) await flush(); }
    await flush();
    await pushPause(session, 500);
    expect(events.filter((event) => event.t === "hold")).toHaveLength(0);
    session.close();
  });

  test("a complete answer sends no hold", async () => {
    scriptTranscript("finished thought");
    const events: SttTestEvent[] = [];
    const session = new SttSession(endpointConfig({ isComplete: async () => true }, 0.8), (e) => events.push(e));
    for (let i = 0; i < 200; i++) { session.pushPcm(loudFrame()); if (i % 50 === 49) await flush(); }
    await flush();
    await pushPause(session, 500);
    await flush();
    expect(finals(events)).toHaveLength(1);
    expect(events.filter((event) => event.t === "hold")).toHaveLength(0);
    session.close();
  });

  test("two pauses in one utterance send one hold", async () => {
    scriptTranscript("pausing twice");
    const events: SttTestEvent[] = [];
    let calls = 0;
    // Not complete on the first silence run only: the second pause ends the utterance.
    const session = new SttSession(endpointConfig({ isComplete: async () => ++calls > 1 }, 0.8), (e) => events.push(e));
    for (let i = 0; i < 200; i++) { session.pushPcm(loudFrame()); if (i % 50 === 49) await flush(); }
    await flush();
    await pushPause(session, 500);
    for (let i = 0; i < 100; i++) { session.pushPcm(loudFrame()); if (i % 50 === 49) await flush(); }
    await flush();
    await pushPause(session, 500);
    for (let i = 0; i < 30 && finals(events).length === 0; i++) await flush();
    expect(events.filter((event) => event.t === "hold")).toHaveLength(1);
    session.close();
  });
});

describe("isLikelySpeech()", () => {
  test("real words are speech", () => {
    expect(isLikelySpeech("hello there")).toBe(true);
  });
  test("a bracketed annotation alone is not speech", () => {
    expect(isLikelySpeech("[BLANK_AUDIO]")).toBe(false);
  });
  test("a parenthetical alone is not speech", () => {
    expect(isLikelySpeech("(keyboard clicking)")).toBe(false);
  });
  test("music notes alone are not speech", () => {
    expect(isLikelySpeech("♪♪♪")).toBe(false);
  });
  test("an empty string is not speech", () => {
    expect(isLikelySpeech("")).toBe(false);
  });
});

describe("encodeWav()/decodeWav()", () => {
  test("round-trips a synthetic waveform through 16-bit mono PCM", () => {
    const original = new Float32Array(1000);
    for (let i = 0; i < original.length; i++) original[i] = Math.sin(i / 10) * 0.5;

    const wav = encodeWav(original, SAMPLE_RATE);
    const { samples, sampleRate } = decodeWav(wav);

    expect(sampleRate).toBe(SAMPLE_RATE);
    expect(samples.length).toBe(original.length);
    // 16-bit quantization is lossy - close, not exact.
    for (let i = 0; i < original.length; i++) {
      expect(Math.abs(samples[i]! - original[i]!)).toBeLessThan(0.001);
    }
  });

  test("rejects a non-WAV byte blob", () => {
    expect(() => decodeWav(new Uint8Array([1, 2, 3, 4]))).toThrow();
  });
});
