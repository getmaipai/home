/** Duplex voice session: mic frames in, paced assistant audio out, graded talk-over policy applied. */

import { initialState, step } from "@/lib/duplexPolicy";
import type { Action, Evidence, State } from "@/lib/duplexPolicy";

const SAMPLE_RATE = 16000;
const BYTES_PER_SAMPLE = 2;
const BYTES_PER_MS = (SAMPLE_RATE / 1000) * BYTES_PER_SAMPLE; // 32 bytes per ms
const SLICE_MS = 20;
const AHEAD_MS = 200;
const TRACE_EPSILON = 0.001;
const STOP_WORDS = new Set(["stop", "quiet", "enough"]);

export type TranscriptEvent =
  | { type: "speechStart" }
  | { type: "speechEnd" }
  | { type: "partial"; text: string }
  | { type: "final"; text: string };

export type DuplexMessage =
  | Uint8Array
  | { type: "audio"; generation: number }
  | { type: "flush"; generation: number; fade_ms: number }
  | { type: "transcript"; role: "user" | "assistant"; text: string; final: boolean }
  | { type: "state"; value: "listening" | "thinking" | "speaking" };

export type DuplexDeps = {
  transcribe: {
    push(pcm: Int16Array): TranscriptEvent[];
  };
  reply(text: string, history: { role: "user" | "assistant"; text: string }[]): AsyncIterable<string>;
  synthesize(sentence: string): Promise<Int16Array>;
  now(): number;
};

export type DuplexSession = {
  /** One 20 ms mic frame. */
  audio(pcm: Int16Array): void;
  /** Client reports how many milliseconds of the given generation were played. */
  played(generation: number, ms: number): void;
  /** Send paced audio, at most 200 ms ahead of real time. */
  tick(): void;
  close(): void;
};

type SentenceSpan = { text: string; startMs: number; endMs: number };

/** Root mean square of a 16 bit frame converted to decibels relative to full scale. */
function frameLevelDb(pcm: Int16Array): number {
  if (pcm.length === 0) return -60;
  let sumSquares = 0;
  for (let i = 0; i < pcm.length; i += 1) {
    sumSquares += pcm[i]! * pcm[i]!;
  }
  const rms = Math.sqrt(sumSquares / pcm.length);
  const normalized = rms / 32768;
  if (normalized <= 0) return -96;
  return 20 * Math.log10(normalized);
}

function toBytes(pcm: Int16Array): Uint8Array {
  return new Uint8Array(pcm.buffer, pcm.byteOffset, pcm.byteLength);
}

function sentMsOf(bytes: number): number {
  return bytes / BYTES_PER_MS;
}

export function createDuplexSession(deps: DuplexDeps, send: (msg: DuplexMessage) => void): DuplexSession {
  let closed = false;
  let traceT = deps.now();
  let policy: State = { ...initialState(), t: traceT };
  let history: { role: "user" | "assistant"; text: string }[] = [];
  let generation = 0;
  let voiced = false;
  let lastWords: string[] | undefined;

  // Output stream for the current generation.
  let stream = new Uint8Array(0);
  let streamMs = 0;
  let sentBytes = 0;
  let anchor: number | null = null; // wall clock second when sentBytes was zero
  let spans: SentenceSpan[] = [];
  let playedMs = 0;
  let paused = false;
  let streamingDone = false;
  let replyTask: Promise<void> | null = null;
  let currentState: "listening" | "thinking" | "speaking" = "listening";

  function setState(value: "listening" | "thinking" | "speaking") {
    if (currentState === value) return;
    currentState = value;
    send({ type: "state", value });
  }

  function appendSentence(text: string, pcm: Int16Array) {
    const bytes = toBytes(pcm);
    const next = new Uint8Array(stream.length + bytes.length);
    next.set(stream, 0);
    next.set(bytes, stream.length);
    stream = next;
    const startMs = streamMs;
    streamMs = stream.length / BYTES_PER_MS;
    spans.push({ text, startMs, endMs: streamMs });
    setState("speaking");
  }

  function startReply(text: string) {
    generation += 1;
    stream = new Uint8Array(0);
    streamMs = 0;
    sentBytes = 0;
    anchor = null;
    spans = [];
    playedMs = 0;
    paused = false;
    streamingDone = false;
    // Back the clock up by one epsilon so this same frame can still step the
    // fresh policy without a zero-length tick.
    policy = { ...initialState(), t: traceT - TRACE_EPSILON };
    send({ type: "audio", generation });
    setState("thinking");
    const gen = generation;
    replyTask = (async () => {
      try {
        for await (const sentence of deps.reply(text, history)) {
          const pcm = await deps.synthesize(sentence);
          if (closed || generation !== gen) return;
          appendSentence(sentence, pcm);
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        console.warn("[duplex] reply failed:", message);
        if (!closed && generation === gen) {
          send({ type: "flush", generation: gen, fade_ms: 120 });
          setState("listening");
        }
      } finally {
        if (!closed && generation === gen) streamingDone = true;
      }
    })();
  }

  /** Commit the cut reply: only sentences whose audio was fully reported played. */
  function commitCut() {
    for (const span of spans) {
      if (span.endMs <= playedMs + 0.001) {
        history.push({ role: "assistant", text: span.text });
      }
    }
    spans = [];
  }

  function applyAction(action: Action) {
    switch (action.event) {
      case "play":
        break;
      case "trail":
        paused = true;
        send({ type: "flush", generation, fade_ms: 200 });
        break;
      case "hold":
        // Stay in whatever playback state we already have.
        break;
      case "resume":
        paused = false;
        anchor = deps.now() - sentMsOf(sentBytes) / 1000;
        break;
      case "drop":
      case "stop":
        paused = false;
        send({ type: "flush", generation, fade_ms: 120 });
        commitCut();
        stream = new Uint8Array(0);
        streamMs = 0;
        sentBytes = 0;
        anchor = null;
        break;
    }
  }

  function stepPolicy(evidence: Evidence) {
    const [next, action] = step(policy, evidence);
    policy = next;
    applyAction(action);
  }

  function audio(pcm: Int16Array) {
    if (closed) return;
    traceT = Math.max(deps.now(), traceT + TRACE_EPSILON);
    const events = deps.transcribe.push(pcm);
    const levelDb = frameLevelDb(pcm);
    let boundary = false;
    let stop = false;
    for (const event of events) {
      switch (event.type) {
        case "speechStart":
          voiced = true;
          boundary = true;
          break;
        case "speechEnd":
          voiced = false;
          boundary = true;
          break;
        case "partial": {
          lastWords = event.text.split(/\s+/u).filter((word) => word.length > 0);
          boundary = true;
          const bare = event.text.trim().toLowerCase();
          if (STOP_WORDS.has(bare)) stop = true;
          break;
        }
        case "final": {
          history.push({ role: "user", text: event.text });
          send({ type: "transcript", role: "user", text: event.text, final: true });
          startReply(event.text);
          break;
        }
      }
    }
    const evidence: Evidence = {
      t: traceT,
      voiced,
      levelDb,
      boundary,
      stop,
    };
    if (lastWords) evidence.words = lastWords;
    stepPolicy(evidence);
    if (!policy.terminal && !paused && streamMs > 0) setState("speaking");
    else if (!policy.terminal && !paused) setState("listening");
  }

  function played(gen: number, ms: number) {
    if (closed || gen !== generation) return;
    playedMs += ms;
  }

  function tick() {
    if (closed || paused) return;
    const now = deps.now();
    if (anchor === null) {
      if (streamMs <= 0) return;
      anchor = now;
    }
    const allowedMs = (now - anchor) * 1000 + AHEAD_MS;
    while (sentBytes < stream.length) {
      const slice = Math.min(SLICE_MS * BYTES_PER_MS, stream.length - sentBytes);
      const sliceMs = slice / BYTES_PER_MS;
      if (sentMsOf(sentBytes) + sliceMs > allowedMs + 1e-9) break;
      send(stream.subarray(sentBytes, sentBytes + slice));
      sentBytes += slice;
    }
    if (streamingDone && sentBytes >= stream.length && stream.length > 0) {
      // Everything synthesized has been handed to the client.
      setState("listening");
    }
  }

  function close() {
    if (closed) return;
    closed = true;
    if (replyTask) void replyTask.catch(() => undefined);
  }

  return { audio, played, tick, close };
}