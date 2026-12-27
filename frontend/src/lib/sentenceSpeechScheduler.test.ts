import { describe, expect, test } from "bun:test";
import { SentenceSpeechScheduler } from "@/lib/sentenceSpeechScheduler";
import { ApiError } from "@/lib/api";

class FakeAudioContext {
  started = 0;
  startTimes: number[] = [];
  destination = {} as AudioNode;
  currentTime = 0;
  suspended = 0;
  resumed = 0;
  gainCalls: string[] = [];
  state: AudioContextState = "running";
  async suspend() { this.suspended++; this.state = "suspended"; }
  async resume() { this.resumed++; this.state = "running"; }
  createGain() { return { connect: () => {}, disconnect: () => {}, gain: { value: 1, cancelScheduledValues: () => this.gainCalls.push("cancel"), setValueAtTime: (value: number) => this.gainCalls.push(`set:${value}`), linearRampToValueAtTime: (value: number, at: number) => this.gainCalls.push(`ramp:${value}:${at}`) } } as unknown as GainNode; }
  createAnalyser() { return { fftSize: 0, smoothingTimeConstant: 0, frequencyBinCount: 8, connect: () => {}, disconnect: () => {}, getByteTimeDomainData: (data: Uint8Array) => data.fill(128) } as unknown as AnalyserNode; }
  createBufferSource() { return { buffer: null, connect: () => {}, start: (when?: number) => { this.started++; this.startTimes.push(when ?? this.currentTime); }, onended: null } as unknown as AudioBufferSourceNode; }
  async decodeAudioData() { return { duration: 2 } as AudioBuffer; }
  async close() {}
}

function fakeAudioContext() { return new FakeAudioContext() as unknown as AudioContext; }

async function settle() { await new Promise((resolve) => setTimeout(resolve, 0)); }

class StreamingFakeAudioContext extends FakeAudioContext {
  decoded = 0;
  buffers: number[] = [];
  createBuffer(_channels: number, length: number, sampleRate: number) {
    this.buffers.push(length);
    return { duration: length / sampleRate, getChannelData: () => new Float32Array(length) } as unknown as AudioBuffer;
  }
  async decodeAudioData() { this.decoded++; return { duration: 2 } as AudioBuffer; }
}

function wavHeader(channels = 1, rate = 24_000, bits = 16): Uint8Array {
  const bytes = new Uint8Array(44);
  const view = new DataView(bytes.buffer);
  view.setUint32(0, 0x52494646, false); view.setUint32(4, 0x7fffffff, true); view.setUint32(8, 0x57415645, false);
  view.setUint32(12, 0x666d7420, false); view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, channels, true);
  view.setUint32(24, rate, true); view.setUint32(28, rate * channels * (bits / 8), true); view.setUint16(32, channels * (bits / 8), true); view.setUint16(34, bits, true);
  view.setUint32(36, 0x64617461, false); view.setUint32(40, 0x7fffffff, true);
  return bytes;
}

function controlledStream() {
  let controller!: ReadableStreamDefaultController<Uint8Array>;
  const stream = new ReadableStream<Uint8Array>({ start(c) { controller = c; } });
  return { response: new Response(stream), push: (bytes: Uint8Array) => controller.enqueue(bytes), end: () => controller.close() };
}

describe("sentence speech scheduler", () => {
  test("replyComplete says whether the whole reply had been handed in, even after a stop", () => {
    const scheduler = new SentenceSpeechScheduler(fakeAudioContext(), async () => new Response(new Uint8Array(44)));
    expect(scheduler.replyComplete()).toBe(false);
    scheduler.finish();
    scheduler.stop();
    expect(scheduler.replyComplete()).toBe(true);
  });
  test("a cut TTS body drops the whole sentence but later sentences still schedule in order", async () => {
    const context = new FakeAudioContext();
    let calls = 0;
    const scheduler = new SentenceSpeechScheduler(context as unknown as AudioContext, async () => {
      calls++;
      if (calls === 1) {
        const response = new Response(new Uint8Array([1, 2, 3]));
        Object.defineProperty(response, "arrayBuffer", { value: async () => { throw new Error("Stack dropped mid-synthesis"); } });
        return response;
      }
      return new Response(new Uint8Array(44));
    });
    let errors = 0;
    scheduler.onError = () => { errors++; };
    scheduler.enqueueSentence("first");
    scheduler.enqueueSentence("second");
    scheduler.enqueueSentence("third");
    scheduler.finish();
    for (let i = 0; i < 8; i++) await settle();
    expect(errors).toBe(1);
    expect(context.started).toBe(2);
  });

  test("a cancelled turn does not report a speech failure", async () => {
    const scheduler = new SentenceSpeechScheduler(fakeAudioContext(), async () => { throw new ApiError("cancelled", 409, "turn_cancelled"); });
    let errors = 0;
    scheduler.onError = () => { errors++; };
    scheduler.enqueueSentence("stopped reply");
    scheduler.finish();
    for (let i = 0; i < 4; i++) await settle();
    expect(errors).toBe(0);
  });

  test("stop aborts sentence fetches still in flight and reports no error", async () => {
    const context = fakeAudioContext();
    let signal: AbortSignal | undefined;
    const speechStream = (_text: string, received?: AbortSignal): Promise<Response> => {
      signal = received;
      return new Promise<Response>((_resolve, reject) => received?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")), { once: true }));
    };
    const scheduler = new SentenceSpeechScheduler(context, speechStream);
    let errors = 0;
    scheduler.onError = () => { errors++; };
    scheduler.enqueueSentence("still fetching", { turnId: "t1", generation: 3 });
    await settle();
    scheduler.stop();
    await settle();
    expect(signal?.aborted).toBe(true);
    expect(errors).toBe(0);
  });

  test("pause and resume suspend and resume once, and pause after stop is safe", async () => {
    const context = new FakeAudioContext();
    const scheduler = new SentenceSpeechScheduler(context as unknown as AudioContext, async () => new Response(new Uint8Array(44)));
    scheduler.pause(); scheduler.pause(); await new Promise((resolve) => setTimeout(resolve, 20)); scheduler.resume(); scheduler.resume(); await settle();
    expect(context.suspended).toBe(1); expect(context.resumed).toBe(1);
    scheduler.stop(); scheduler.pause(); scheduler.resume();
    expect(context.suspended).toBe(1); expect(context.resumed).toBe(1);
  });

  test("pause and resume ramp the playback gain", async () => {
    const context = new FakeAudioContext();
    const scheduler = new SentenceSpeechScheduler(context as unknown as AudioContext, async () => new Response(new Uint8Array(44)));
    scheduler.pause(); scheduler.resume(); await settle();
    expect(context.gainCalls).toContain("ramp:0:0.015");
    expect(context.gainCalls).toContain("ramp:1:0.015");
  });

  test("stop after pause resumes before scheduling its stop ramp", async () => {
    const context = new FakeAudioContext();
    const scheduler = new SentenceSpeechScheduler(context as unknown as AudioContext, async () => new Response(new Uint8Array(44)));
    scheduler.pause(); await new Promise((resolve) => setTimeout(resolve, 20));
    context.state = "suspended";
    scheduler.stop(); await settle(); await settle();
    expect(context.resumed).toBe(1);
    expect(context.gainCalls.lastIndexOf("ramp:0:0.015")).toBeGreaterThanOrEqual(0);
  });

  test("heardVisibleEnd counts only sentences whose audio has started", async () => {
    const context = new FakeAudioContext();
    const scheduler = new SentenceSpeechScheduler(context as unknown as AudioContext, async () => new Response(new Uint8Array(44)));
    scheduler.enqueueSentence("first", { visibleEnd: 5 });
    scheduler.enqueueSentence("second", { visibleEnd: 12 });
    scheduler.enqueueSentence("third", { visibleEnd: 20 });
    await settle(); await settle(); await settle(); await settle();
    context.currentTime = 1;
    expect(scheduler.heardVisibleEnd()).toBe(5);
    context.currentTime = 3;
    expect(scheduler.heardVisibleEnd()).toBe(12);
  });

  test("heardVisibleEndFine counts inside the sentence that is playing and freezes at stop", async () => {
    const context = new FakeAudioContext();
    const scheduler = new SentenceSpeechScheduler(context as unknown as AudioContext, async () => new Response(new Uint8Array(44)));
    scheduler.enqueueSentence("first", { visibleEnd: 10 });
    scheduler.enqueueSentence("second", { visibleEnd: 30 });
    await settle(); await settle(); await settle(); await settle();
    context.currentTime = 1;
    const midFirst = scheduler.heardVisibleEndFine();
    expect(midFirst).toBeGreaterThan(0);
    expect(midFirst).toBeLessThan(10);
    context.currentTime = 3;
    const midSecond = scheduler.heardVisibleEndFine();
    expect(midSecond).toBeGreaterThan(10);
    expect(midSecond).toBeLessThan(30);
    scheduler.stop();
    context.currentTime = 4;
    expect(scheduler.heardVisibleEndFine()).toBe(midSecond);
  });

  test("HOME-12: after a stop, unplayedSentences starts at the sentence that was playing and skips the filler cue", async () => {
    const context = new FakeAudioContext();
    const scheduler = new SentenceSpeechScheduler(context as unknown as AudioContext, async () => new Response(new Uint8Array(44)));
    scheduler.enqueueSentence("Let me think.", { cue: true });
    scheduler.enqueueSentence("First sentence.", { visibleEnd: 10 });
    scheduler.enqueueSentence("Second sentence.", { visibleEnd: 30 });
    scheduler.enqueueSentence("Third sentence.", { visibleEnd: 50 });
    await settle(); await settle(); await settle(); await settle(); await settle();
    expect(scheduler.unplayedSentences()).toEqual([]);
    context.currentTime = 5; // the cue played 0 to 2, the first sentence 2 to 4, the second is playing
    scheduler.stop();
    expect(scheduler.unplayedSentences()).toEqual(["Second sentence.", "Third sentence."]);
  });

  test("a sentence arriving in small buffers counts as heard by its estimated length, not by its first buffer", () => {
    const context = new FakeAudioContext();
    const scheduler = new SentenceSpeechScheduler(context as unknown as AudioContext, async () => new Response(new Uint8Array(44)));
    type Internals = { scheduleBuffer(buffer: AudioBuffer, meta: { visibleEnd?: number } | undefined, track: { entry?: unknown }): void; scheduledSentences: Array<{ complete: boolean }> };
    const inner = scheduler as unknown as Internals;
    const track: { entry?: unknown } = {};
    const buffer = { duration: 0.25 } as AudioBuffer;
    inner.scheduleBuffer(buffer, { visibleEnd: 140 }, track);
    inner.scheduleBuffer(buffer, undefined, track);
    expect(inner.scheduledSentences.length).toBe(1);
    context.currentTime = 0.5;
    // 140 characters at about 14 a second last about 10 s; half a second in is a few words, not the whole sentence.
    expect(scheduler.heardVisibleEndFine()).toBeLessThan(15);
    context.currentTime = 5;
    expect(scheduler.heardVisibleEndFine()).toBeGreaterThan(55);
    expect(scheduler.heardVisibleEndFine()).toBeLessThan(85);
    (track.entry as { complete: boolean }).complete = true;
    context.currentTime = 1;
    // Once the last buffer is in, the real length (0.5 s) replaces the estimate.
    expect(scheduler.heardVisibleEndFine()).toBe(140);
  });

  test("reports first playback once when the first buffer is scheduled", () => {
    const context = new FakeAudioContext();
    const scheduler = new SentenceSpeechScheduler(context as unknown as AudioContext, async () => new Response(new Uint8Array(44)));
    const times: number[] = [];
    scheduler.onFirstPlayback = (at) => times.push(at);
    type Internals = { scheduleBuffer(buffer: AudioBuffer, meta: undefined, track: { entry?: unknown }): void };
    (scheduler as unknown as Internals).scheduleBuffer({ duration: 0.2 } as AudioBuffer, undefined, {});
    (scheduler as unknown as Internals).scheduleBuffer({ duration: 0.2 } as AudioBuffer, undefined, {});
    expect(times).toHaveLength(1);
    expect(Number.isFinite(times[0])).toBe(true);
    scheduler.stop();
  });

  test("first sentence timing orders response head, offered buffer, and scheduled emit with context states", async () => {
    const context = new StreamingFakeAudioContext();
    context.state = "suspended";
    const bytes = new Uint8Array(44 + 6000); bytes.set(wavHeader());
    const scheduler = new SentenceSpeechScheduler(context as unknown as AudioContext, async () => new Response(bytes));
    const updates: Array<{ head_ms?: number; offer_ms?: number; emit_ms?: number; ctx_enqueue: string; ctx_emit?: string }> = [];
    scheduler.onFirstSentenceTiming = (stamp) => updates.push(stamp);
    scheduler.enqueueSentence("first sentence");
    for (let i = 0; i < 8; i++) await settle();
    const final = updates.at(-1)!;
    expect(final.ctx_enqueue).toBe("suspended");
    expect(final.ctx_emit).toBe("suspended");
    expect(final.head_ms).toBeDefined();
    expect(final.offer_ms).toBeDefined();
    expect(final.emit_ms).toBeDefined();
    expect(final.head_ms!).toBeLessThanOrEqual(final.offer_ms!);
    expect(final.offer_ms!).toBeLessThanOrEqual(final.emit_ms!);
    scheduler.stop();
  });

  test("a spoken cue stamps the cue hook and the real answer stamps first playback (filler and answer timed apart)", async () => {
    const context = new StreamingFakeAudioContext();
    const bytes = new Uint8Array(44 + 6000); bytes.set(wavHeader());
    const scheduler = new SentenceSpeechScheduler(context as unknown as AudioContext, async () => new Response(bytes));
    const events: string[] = [];
    scheduler.onCuePlayback = () => events.push("cue");
    scheduler.onFirstPlayback = () => events.push("answer");
    scheduler.enqueueSentence("One sec.", { cue: true });
    for (let i = 0; i < 8; i++) await settle();
    expect(events).toEqual(["cue"]);
    scheduler.enqueueSentence("The real answer.");
    for (let i = 0; i < 8; i++) await settle();
    expect(events).toEqual(["cue", "answer"]);
    scheduler.stop();
  });

  test("a later sentence's speech request waits until the previous sentence's audio head arrived (DUPLEX-TTS-SERIAL-01)", async () => {
    const context = new StreamingFakeAudioContext();
    const bytes = new Uint8Array(44 + 6000); bytes.set(wavHeader());
    const calls: string[] = [];
    const resolvers: Array<(r: Response) => void> = [];
    const scheduler = new SentenceSpeechScheduler(context as unknown as AudioContext, (text: string) => { calls.push(text); return new Promise<Response>((resolve) => resolvers.push(resolve)); });
    scheduler.enqueueSentence("first");
    scheduler.enqueueSentence("second");
    scheduler.enqueueSentence("third");
    for (let i = 0; i < 6; i++) await settle();
    expect(calls).toEqual(["first"]);
    resolvers[0]!(new Response(bytes));
    for (let i = 0; i < 8; i++) await settle();
    expect(calls).toEqual(["first", "second"]);
    resolvers[1]!(new Response(bytes));
    for (let i = 0; i < 8; i++) await settle();
    expect(calls).toEqual(["first", "second", "third"]);
    scheduler.stop();
  });

  test("a failed first speech request still lets the next sentence start", async () => {
    const context = new StreamingFakeAudioContext();
    const bytes = new Uint8Array(44 + 6000); bytes.set(wavHeader());
    const calls: string[] = [];
    const scheduler = new SentenceSpeechScheduler(context as unknown as AudioContext, async (text: string) => { calls.push(text); if (text === "first") throw new Error("down"); return new Response(bytes); });
    scheduler.enqueueSentence("first");
    scheduler.enqueueSentence("second");
    for (let i = 0; i < 10; i++) await settle();
    expect(calls).toEqual(["first", "second"]);
    scheduler.stop();
  });

  test("isPaused follows pause and resume and is false once stopped", () => {
    const scheduler = new SentenceSpeechScheduler(new FakeAudioContext() as unknown as AudioContext, async () => new Response(new Uint8Array(44)));
    expect(scheduler.isPaused()).toBe(false);
    scheduler.pause();
    expect(scheduler.isPaused()).toBe(true);
    scheduler.resume();
    expect(scheduler.isPaused()).toBe(false);
    scheduler.pause();
    scheduler.stop();
    expect(scheduler.isPaused()).toBe(false);
  });

  test("wasCutOff is true only when stop ran before the reply ended on its own", async () => {
    const context = new FakeAudioContext();
    const cut = new SentenceSpeechScheduler(context as unknown as AudioContext, async () => new Response(new Uint8Array(44)));
    cut.enqueueSentence("first", { visibleEnd: 5 });
    await settle(); await settle(); await settle(); await settle();
    expect(cut.wasCutOff()).toBe(false);
    cut.stop();
    expect(cut.wasCutOff()).toBe(true);
    const quiet = new SentenceSpeechScheduler(context as unknown as AudioContext, async () => new Response(new Uint8Array(44)));
    quiet.finish();
    await settle(); await settle();
    quiet.stop();
    expect(quiet.wasCutOff()).toBe(false);
  });

  test("playedMs is 0 before any sentence plays and follows the audio clock after", async () => {
    const context = new FakeAudioContext();
    const scheduler = new SentenceSpeechScheduler(context as unknown as AudioContext, async () => new Response(new Uint8Array(44)));
    expect(scheduler.playedMs()).toBe(0);
    scheduler.enqueueSentence("first", { visibleEnd: 5 });
    await settle(); await settle(); await settle(); await settle();
    context.currentTime = 1.5;
    expect(scheduler.playedMs()).toBeCloseTo(1500, 0);
  });

  test("heardVisibleEnd ignores a cue with no visibleEnd", async () => {
    const context = new FakeAudioContext();
    const scheduler = new SentenceSpeechScheduler(context as unknown as AudioContext, async () => new Response(new Uint8Array(44)));
    scheduler.enqueueSentence("cue");
    scheduler.enqueueSentence("visible", { visibleEnd: 9 });
    await settle(); await settle(); await settle(); await settle();
    expect(context.startTimes).toEqual([0, 2]);
    expect(scheduler.heardVisibleEnd()).toBe(0);
    context.currentTime = 2;
    expect(scheduler.heardVisibleEnd()).toBe(9);
  });

  test("heardVisibleEnd stays readable after stop", async () => {
    const context = new FakeAudioContext();
    const scheduler = new SentenceSpeechScheduler(context as unknown as AudioContext, async () => new Response(new Uint8Array(44)));
    scheduler.enqueueSentence("first", { visibleEnd: 7 });
    await settle(); await settle();
    context.currentTime = 1;
    scheduler.stop();
    expect(scheduler.heardVisibleEnd()).toBe(7);
  });


  test("a sentence starts playing while it is still arriving, not after all of it", async () => {
    const context = new StreamingFakeAudioContext();
    const stream = controlledStream();
    const scheduler = new SentenceSpeechScheduler(context as unknown as AudioContext, async () => stream.response);
    scheduler.enqueueSentence("hello there", { visibleEnd: 11 });
    stream.push(wavHeader());
    stream.push(new Uint8Array(6_000));
    for (let i = 0; i < 6; i++) await settle();
    expect(context.started).toBeGreaterThanOrEqual(1);
    const early = context.started;
    stream.push(new Uint8Array(30_000));
    stream.end();
    scheduler.finish();
    for (let i = 0; i < 6; i++) await settle();
    expect(context.started).toBeGreaterThan(early);
    expect(context.decoded).toBe(0);
  });

  test("a later sentence's audio waits for the earlier sentence to finish arriving, so order is kept", async () => {
    const context = new StreamingFakeAudioContext();
    const first = controlledStream();
    const second = controlledStream();
    const streams = [first, second];
    const scheduler = new SentenceSpeechScheduler(context as unknown as AudioContext, async () => streams.shift()!.response);
    scheduler.enqueueSentence("one", { visibleEnd: 3 });
    scheduler.enqueueSentence("two", { visibleEnd: 6 });
    second.push(wavHeader()); second.push(new Uint8Array(8_000));
    for (let i = 0; i < 6; i++) await settle();
    expect(context.started).toBe(0);
    first.push(wavHeader()); first.push(new Uint8Array(8_000)); first.end();
    for (let i = 0; i < 8; i++) await settle();
    expect(context.started).toBeGreaterThanOrEqual(2);
    second.end();
  });

  test("stereo audio is collected and decoded whole instead of cut", async () => {
    const context = new StreamingFakeAudioContext();
    const stream = controlledStream();
    const scheduler = new SentenceSpeechScheduler(context as unknown as AudioContext, async () => stream.response);
    scheduler.enqueueSentence("hello", { visibleEnd: 5 });
    stream.push(wavHeader(2));
    stream.push(new Uint8Array(4_000));
    stream.end();
    scheduler.finish();
    for (let i = 0; i < 8; i++) await settle();
    expect(context.decoded).toBe(1);
    expect(context.started).toBe(1);
  });

  test("the first sentence's visible end counts when its first buffer starts, later buffers add none", async () => {
    const context = new StreamingFakeAudioContext();
    const stream = controlledStream();
    const scheduler = new SentenceSpeechScheduler(context as unknown as AudioContext, async () => stream.response);
    scheduler.enqueueSentence("hello there", { visibleEnd: 11 });
    stream.push(wavHeader()); stream.push(new Uint8Array(40_000)); stream.end();
    scheduler.finish();
    for (let i = 0; i < 8; i++) await settle();
    context.currentTime = 0.01;
    expect(scheduler.heardVisibleEnd()).toBe(11);
  });
});

describe("BARGE-IN stop", () => {
  test("stop ramps the bus to zero in at most 20 ms and cuts the sources within 250 ms, with no audible fade", async () => {
    const { ANTI_CLICK_RAMP_MS } = await import("@/lib/sentenceSpeechScheduler");
    expect(ANTI_CLICK_RAMP_MS).toBeLessThanOrEqual(20);
    const ramps: Array<{ to: number; at: number }> = [];
    const stops: number[] = [];
    class RampContext extends FakeAudioContext {
      override createGain() { return { connect: () => {}, disconnect: () => {}, gain: { value: 1, setValueAtTime: () => {}, cancelScheduledValues: () => {}, linearRampToValueAtTime: (to: number, at: number) => { ramps.push({ to, at }); } } } as unknown as GainNode; }
      override createBufferSource() { const source = super.createBufferSource(); (source as unknown as { stop: () => void }).stop = () => { stops.push(performance.now()); }; (source as unknown as { disconnect: () => void }).disconnect = () => {}; return source; }
    }
    // The page-wide shared context is the one a live reply plays through (a private context is simply closed on stop).
    const { __resetPlaybackContextForTests } = await import("@/lib/voice/playbackContext");
    const win = globalThis.window as unknown as { AudioContext?: unknown };
    const previous = win.AudioContext;
    win.AudioContext = RampContext;
    __resetPlaybackContextForTests();
    try {
      const scheduler = new SentenceSpeechScheduler(undefined, async () => new Response(new Uint8Array(44)));
      scheduler.enqueueSentence("a long sentence that is cut mid-word");
      for (let i = 0; i < 6; i++) await settle();
      const began = performance.now();
      scheduler.stop();
      expect(ramps).toEqual([{ to: 0, at: ANTI_CLICK_RAMP_MS / 1000 }]);
      await new Promise((resolve) => setTimeout(resolve, ANTI_CLICK_RAMP_MS + 30));
      expect(stops).toHaveLength(1);
      expect(stops[0]! - began).toBeLessThanOrEqual(250);
    } finally { win.AudioContext = previous; __resetPlaybackContextForTests(); }
  });
});
