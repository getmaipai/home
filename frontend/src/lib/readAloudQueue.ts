export interface SentencePlayback {
  done: Promise<void>;
  pause(): void;
  resume(): void;
  /** 0 to 1 through this sentence's audio; undefined until its length is known. */
  progress?(): number | undefined;
}

export interface SentencePlayer {
  /** Fetch a sentence's audio ahead of time; the queue hands the result to play(). */
  load?(sentence: string, signal: AbortSignal, voice?: string): Promise<Blob>;
  play(sentence: string, signal: AbortSignal, voice?: string, clip?: Promise<Blob>): SentencePlayback;
}

/** How many sentences past the current one are fetched early. */
const LOOKAHEAD = 2;

export type ReadAloudSnapshot = {
  sentences: string[];
  index: number;
  phase: "loading" | "playing" | "paused";
} | null;

export type ReadAloudEnd = "finished" | "cancelled" | "error";

/** Strip markdown marks from one line: links, emphasis, code ticks, headings, quotes. */
function stripMarkdownMarks(line: string): string {
  let out = line;
  out = out.replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1");
  out = out.replace(/\[([^\]]*)\]\([^)]*\)/g, "$1");
  out = out.replace(/[*_`#>]/g, "");
  return out.replace(/\s+/g, " ").trim();
}

/** Split markdown into spoken sentences. Fenced blocks and command lines never reach speech. */
export function splitSentences(markdown: string): string[] {
  const kept: string[] = [];
  let inFence = false;
  for (const raw of markdown.split("\n")) {
    const line = raw.trim();
    if (line.startsWith("```")) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;
    if (line.length === 0) {
      kept.push("");
      continue;
    }
    if (line.startsWith("$ ")) continue;
    if (/^`[^`]+`$/.test(line)) continue;
    kept.push(stripMarkdownMarks(line));
  }
  const text = kept.join("\n").replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n");
  const result: string[] = [];
  let current = "";
  const flush = () => {
    const trimmed = current.trim();
    if (trimmed.length > 0) result.push(trimmed);
    current = "";
  };
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (ch === "\n") {
      if (text[i + 1] === "\n") {
        flush();
        i += 1;
        continue;
      }
      current += " ";
      continue;
    }
    current += ch;
    if (ch === "." || ch === "!" || ch === "?") {
      const next = text[i + 1];
      if (next === undefined || /\s/.test(next)) flush();
    }
  }
  flush();
  return result;
}

/** Create a sequential read-aloud queue driven by any SentencePlayer. */
export function createReadAloudQueue(player: SentencePlayer): {
  start(text: string, onEnd?: (reason: ReadAloudEnd) => void, voice?: string): void;
  pause(): void;
  resume(): void;
  next(): void;
  previous(): void;
  stop(): void;
  subscribe(listener: () => void): () => void;
  getSnapshot(): ReadAloudSnapshot;
  /** How far through the current sentence's audio, 0 to 1. It changes all the time, so it is read, not published. */
  progress(): number | undefined;
  /** How the last reading ended; null while one runs or before any. */
  lastEnd(): ReadAloudEnd | null;
} {
  const listeners = new Set<() => void>();
  let sentences: string[] = [];
  let index = 0;
  let phase: "loading" | "playing" | "paused" = "playing";
  let running = false;
  let generation = 0;
  let active: { controller: AbortController; playback: SentencePlayback; gen: number } | null = null;
  let currentOnEnd: ((reason: ReadAloudEnd) => void) | null = null;
  let currentVoice: string | undefined;
  let snapshotCache: ReadAloudSnapshot = null;

  const notify = () => {
    for (const listener of listeners) listener();
  };

  const refreshSnapshot = () => {
    if (!running) {
      snapshotCache = null;
      return;
    }
    snapshotCache = { sentences, index, phase };
  };

  const clips = new Map<number, { controller: AbortController; clip: Promise<Blob> }>();
  let playedAny = false;
  let ended: ReadAloudEnd | null = null;

  const dropClip = (i: number) => {
    clips.get(i)?.controller.abort();
    clips.delete(i);
  };

  /** Keep the current sentence and the next two fetched; let everything else go. */
  const fetchAround = (i: number) => {
    if (!player.load) return;
    for (const key of [...clips.keys()]) if (key < i || key > i + LOOKAHEAD) dropClip(key);
    for (let j = i; j <= Math.min(i + LOOKAHEAD, sentences.length - 1); j += 1) {
      if (clips.has(j)) continue;
      const controller = new AbortController();
      const clip = player.load(sentences[j] ?? "", controller.signal, currentVoice);
      // A failed early fetch is reported when that sentence plays.
      clip.catch(() => {});
      clips.set(j, { controller, clip });
    }
  };

  const dropClips = () => {
    for (const key of [...clips.keys()]) dropClip(key);
  };

  const abortActive = () => {
    if (active) {
      active.controller.abort();
      active = null;
    }
  };

  const finish = (reason: ReadAloudEnd) => {
    running = false;
    ended = reason;
    dropClips();
    refreshSnapshot();
    const onEnd = currentOnEnd;
    currentOnEnd = null;
    notify();
    if (onEnd) onEnd(reason);
  };

  const playIndex = (i: number, retried = false, keepPaused = false) => {
    abortActive();
    generation += 1;
    const gen = generation;
    index = i;
    phase = keepPaused ? "paused" : "playing";
    refreshSnapshot();
    notify();
    fetchAround(i);
    const controller = new AbortController();
    const sentence = sentences[i] ?? "";
    const playback = player.play(sentence, controller.signal, currentVoice, clips.get(i)?.clip);
    active = { controller, playback, gen };
    if (keepPaused) playback.pause();
    const advance = () => {
      if (index >= sentences.length - 1) finish(playedAny ? "finished" : "error");
      else playIndex(index + 1, false, phase === "paused");
    };
    playback.done.then(
      () => {
        if (!active || active.gen !== gen) return;
        active = null;
        playedAny = true;
        advance();
      },
      () => {
        if (!active || active.gen !== gen) return;
        active = null;
        if (controller.signal.aborted) return;
        // One retry with a fresh fetch, then skip: one bad sentence never stops the read.
        dropClip(i);
        if (retried) advance();
        else playIndex(i, true, phase === "paused");
      },
    );
  };

  return {
    start(text: string, onEnd?: (reason: ReadAloudEnd) => void, voice?: string) {
      if (running && currentOnEnd) currentOnEnd("cancelled");
      abortActive();
      dropClips();
      playedAny = false;
      currentVoice = voice;
      sentences = splitSentences(text);
      currentOnEnd = onEnd ?? null;
      running = true;
      ended = null;
      if (sentences.length === 0) {
        finish("finished");
        return;
      }
      playIndex(0);
    },
    pause() {
      if (!running || !active) return;
      phase = "paused";
      refreshSnapshot();
      notify();
      active.playback.pause();
    },
    resume() {
      if (!running || !active || phase !== "paused") return;
      phase = "playing";
      refreshSnapshot();
      notify();
      active.playback.resume();
    },
    next() {
      if (!running) return;
      if (index >= sentences.length - 1) {
        finish("finished");
        return;
      }
      playIndex(index + 1);
    },
    previous() {
      if (!running) return;
      playIndex(Math.max(0, index - 1));
    },
    stop() {
      if (!running) return;
      abortActive();
      finish("cancelled");
    },
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    getSnapshot() {
      return snapshotCache;
    },
    progress() {
      return active?.playback.progress?.();
    },
    lastEnd() {
      return ended;
    },
  };
}