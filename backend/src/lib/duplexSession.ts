/** Duplex voice session: mic frames in, paced assistant audio out, graded talk-over policy applied. */

import type { Floor } from "@/lib/robotFloor";
import { listenMessage, replyExpected } from "@/lib/robotReplyExpected";
import { reportTurn, type TurnOutcome, type TurnRecord, type TurnStamps, turnRecord } from "@/lib/duplexTurnLine";
import { initialState, step } from "@/lib/duplexPolicy";
import type { Action, Evidence, State } from "@/lib/duplexPolicy";
import type { SpeechFrames } from "@/lib/duplexSpeech";
import { ROBOT_STAGES } from "@/lib/robotTraceStages";
import type { StageExtra, TraceStage } from "@/lib/robotTurnTrace";
import { SAME_DIRECTION_RAD, nameVariants } from "@/lib/robotAddressed";
import { heardInterruptedReply, noteInterruptedReply } from "@/lib/interruptedReply";
import { ROBOT_GO_ON_CUE, robotCue, robotMoodCue, type RobotCueMessage, type RobotGoOnCueMessage, type RobotMoodCueMessage } from "@/lib/robotAddressedCue";
import type { RobotCommandMessage, RobotCommandOutcome } from "@/lib/robotCommands";
import type { Geometry } from "@/lib/findThing";

const SAMPLE_RATE = 16000;
const BYTES_PER_SAMPLE = 2;
const BYTES_PER_MS = (SAMPLE_RATE / 1000) * BYTES_PER_SAMPLE; // 32 bytes per ms
const SLICE_MS = 20;
const AHEAD_MS = 200;
/** How far ahead a bot that buffers reply audio (`playout_buffer`) is sent, and further while the voice engine runs slow. */
const BUFFERED_AHEAD_MS = 1000;
const BUFFERED_SLOW_AHEAD_MS = 1500;
/** How long past its expected end a buffered reply still counts as playing when the bot's reports stop arriving. */
const PLAYOUT_GRACE_S = 2;
/** A voice engine making audio slower than this many times real time gives each sentence a head start before any of it is sent. */
const SAFE_VOICE_PACE = 1.2;
/** The longest head start, and how long a character of text is expected to take to say. */
const HEAD_START_MAX_MS = 600;
const SPOKEN_MS_PER_CHAR = 65;
/** A pace is only believed over at least this much making time: a kept clip arrives at once and says nothing about the engine. */
const PACE_MIN_WALL_S = 0.05;
const TRACE_EPSILON = 0.001;
/** Longest gap the policy accepts between two observations, in seconds. */
const POLICY_TICK_MAX = 0.2;
/** Slice length used when replaying a stretch, kept clear of the policy limit. */
const POLICY_SLICE_S = POLICY_TICK_MAX - TRACE_EPSILON;
/** Most stretched time replayed in one go when frames arrive late, in seconds. */
const CATCH_UP_MAX_S = 30;
/** Level reported for a stretched slice of silence, in decibels relative to full scale. */
const SILENT_LEVEL_DB = -60;
const CUT_ACTIVE_MS = 2000;
/** A stop word or filler final this soon after a flush never starts a new turn. */
const FLUSH_HOLD_MS = 2000;
const SHORT_SPEECH_MS = 800;
/** A sleep request said in under this is noise the transcriber turned into words. A person says "go to sleep" in about half a second. */
// Compared against seconds from deps.now(), converted to milliseconds where it is used.
const SHORT_SLEEP_MS = 250;
/** Longest gap since the previous final that still lets a paused remark merge forward. */
const MERGE_GAP_MS = 3000;
/** Audio budget a starting reply may have used before a later final stands alone. */
const MERGE_AUDIO_MS = 500;
// DUPLEX-06: a trail only pauses a reply until the heard line is judged. Generation and synthesis run on into the buffer while it waits,
// and the pause itself bounds that buffer: past PAUSE_MAX_S the reply is over.
/** A paused reply lives this long before it closes and its unheard part goes to the next turn. */
const PAUSE_MAX_S = 20;
/** A voice that ended with no final at all gets this long before a paused reply picks itself back up. */
const NO_FINAL_RESUME_S = 3;
/** After a hard cut the model keeps handing text over with no synthesis for this long, so the whole reply stays in memory. */
const DRAIN_MAX_S = 15;
/** The most of that drained text kept for "say that again". */
const DRAIN_MAX_CHARS = 1200;
/** Longest an overlap gate may take before the session decides on its own. */
export const GATE_BUDGET_MS = 400;
/** Longest utterance kept for a gate, in seconds. Older audio drops off the front. */
const CLIP_MAX_S = 10;

/** How many "what I see" samples one line may carry to the gates. */
const EVIDENCE_MAX_SAMPLES = 64;

const UNHEARD_ENGAGED_S = 30;
/** A bark or an alarm also reaches the listener as sound with no words. With ambient listening on, the line waits this long for the
 * sound to be named, and a named sound within SOUND_NEAR_S of it is never answered with "say that again" (gate G02, 2026-12-19). */
const UNHEARD_HOLD_S = 2.5;
const SOUND_NEAR_S = 6;

/** Phrases that cut in the current reply without starting a new turn. */
const STOP_WORDS = new Set([
  "stop",
  "okay stop",
  "be quiet",
  "quiet",
  "shush",
  "hold on",
  "wait",
  "enough",
  "that's enough",
]);

/** Filler acknowledgements that do not earn a new turn while a reply is active. */
const FILLER_WORDS = new Set([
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
  "i see",
]);

/** Lowercase, drop sentence punctuation, and collapse whitespace so phrase matching is forgiving. */
function normalizePhrase(text: string): string {
  return text
    .toLowerCase()
    .replace(/[.,!?]+/gu, " ")
    .replace(/\s+/gu, " ")
    .trim();
}

function isStopWords(text: string): boolean {
  return STOP_WORDS.has(normalizePhrase(text));
}

function isFillerWords(text: string): boolean {
  return FILLER_WORDS.has(normalizePhrase(text));
}

export type TranscriptEvent =
  | { type: "speechStart" }
  | { type: "speechEnd" }
  | { type: "partial"; text: string; /** The first silent stretch of a pause: the words so far are very likely the whole line. */ edge?: boolean }
  | { type: "final"; text: string; /** The line held only speech at the level of a background that never stops (a television): no voice rose above it. */ backgroundOnly?: boolean }
  | { type: "unheard" }
  /** The end-of-turn model heard a pause in the middle of a thought. */
  | { type: "hold" };

export type DuplexReplyOptions = {
  offerId?: string;
  /** FEEL-9: the turn's body cue, sent to the client as it is raised. */
  onCue?(cue: RobotCueMessage): void;
  /** The reply's mood name (commons spec `reply-moods.json`), raised once the turn is known and before its first sentence; the session sends it only to a robot that declared `reply_mood`. */
  onMood?(mood: string): void;
  /** Where the person's voice came from, for a cue that looks toward them. */
  directionRad?: number;
};


export type DuplexMessage =
  | Uint8Array
  /** Whether Home is separating voices for this bot, and why: sent when it changes, for the bot's own page. */
  | { type: "hearing_help"; on: boolean; reason: "talk_share" | "screen" | "two_signs" | "quiet" | "ambient" | "not_robot" }
  | { type: "look" }
  | { type: "audio"; generation: number }
  | { type: "listen"; reason: "reply_expected"; seconds: number }
  | { type: "flush"; generation: number; fade_ms: number }
  | { type: "transcript"; role: "user" | "assistant"; text: string; final: boolean }
  | { type: "state"; value: "listening" | "thinking" | "speaking" }
  | { type: "command"; name: "sleep" | "look_at_speaker" | "send_evidence" }
  /** PERCEPT-60: a sound that is not speech was heard; the robot may glance toward yaw_deg (or its own last direction) and back. */
  | { type: "command"; name: "glance_sound"; kind: string; yaw_deg?: number }
  | { type: "command"; name: "seek"; yaw?: number }
  | RobotCommandMessage
  | RobotCueMessage
  | RobotMoodCueMessage
  | RobotGoOnCueMessage
  /** ROBOT-TRACE-01: sent only while turn tracing is on; `on: false` once after it is switched off. */
  | { type: "trace"; on: boolean; id?: string; words?: boolean };

const SLEEP_GOODBYE = "Goodbye. Going to sleep now.";

/** Asking the robot to face the speaker: a short remark with one of these in it, and no "don't" or "stop". */
const LOOK_REQUEST = /\b(turn (to|toward|towards) (me|us)|turn (around|this way|over here)|look (at (me|us)|over here|here|this way))\b|^(hey |reachy )*over here( reachy)?$/;

/** Direct visual questions that benefit from the body checking another view before the model answers. */
export function isVisualSeekRequest(text: string): boolean {
  const line = text.toLowerCase().replace(/[^\p{L}\p{N}' ]+/gu, " ").replace(/\s+/gu, " ").trim();
  if (/\b(stop|don't|dont|do not|never)\b/u.test(line)) return false;
  if (/\b(turn|look|face)\s+(to|toward|towards|at|for)\s+(the|a|an|my|our)\s+[\p{L}]/u.test(line)) return true;
  const asksToSee = /\b(can you see|do you see|what do you see|what can you see|who is|who do you see|what is|is there|can you find|look for|find|see)\b/u.test(line);
  const asksWhere = /\b(where is|where's)\b/u.test(line);
  if (!asksToSee && !asksWhere) return false;
  // Only turn for something likely to be in this room. Bare geographic and public-figure questions stay ordinary questions.
  return /\b(me|us|myself|ourselves|you|the person|a person|people|someone|anyone|the dog|a dog|dog|the cat|a cat|cat|animal|pet|it|that|this|these|those|the object|an object|the thing|something)\b/u.test(line)
    || /\b(my|our)\s+[\p{L}][\p{L}'-]*\b/u.test(line)
    || /\b(where is|where's)\s+(the|a|an)\s+[\p{L}][\p{L}'-]*\b/u.test(line);
}

export function isNamedLookRequest(text: string): boolean {
  const line = text.toLowerCase().replace(/[^\p{L}\p{N}' ]+/gu, " ").replace(/\s+/gu, " ").trim();
  return !/\b(stop|never)\b/u.test(line) && !/^(?:please )?(?:don't|dont|do not)\b/u.test(line)
    && (/\b(where\s+is|where's)\s+(the|my|our)\s+[\p{L}][\p{L}'-]*/u.test(line)
      || /\b(turn|look)\s+(to|toward|towards|at|for)\s+(the|a|an|my|our)\s+[\p{L}][\p{L}'-]*/u.test(line)
      || /\bface\s+(the|a|an|my|our)\s+[\p{L}][\p{L}'-]*/u.test(line));
}

function addressesRobot(text: string, names: string[] = []): boolean {
  const line = text.toLowerCase().replace(/[^\p{L}\p{N}' ]+/gu, " ").trim();
  return names.some((name) => {
    const called = name.toLowerCase().replace(/[^\p{L}\p{N}' ]+/gu, " ").trim();
    return called !== "" && new RegExp(`^(hey\\s+)?${called.split(/\s+/u).map((part) => part.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&")).join("\\s+")}(?:\\b|\\s)`, "u").test(line);
  });
}

export function isLookRequest(text: string): boolean {
  const words = text.toLowerCase().replace(/[^a-z' ]+/g, " ").split(" ").filter(Boolean);
  const line = words.join(" ");
  return words.length <= 8 && !/\b(don't|dont|do not|stop|never)\b/.test(line) && LOOK_REQUEST.test(line);
}

/** Words that may open a sleep request without changing what it asks for. */
const SLEEP_LEAD_INS = [
  "all right",
  "thank you",
  "you can",
  "alright",
  "okay",
  "please",
  "thanks",
  "well",
  "hey",
  "now",
  "so",
  "um",
  "uh",
  "ok",
];

/** Words that may close a sleep request without changing what it asks for. */
const SLEEP_TAIL_WORDS = ["for me", "now", "please", "then"];

/** The bare requests a sleep request has to reduce to, once lead-ins come off. */
const SLEEP_CORES = new Set(["go to sleep", "go back to sleep", "good night", "goodnight"]);

/** Longest phrase first, so a two word lead-in wins over its own halves. */
const byLength = (phrases: string[]) => [...phrases].sort((a, b) => b.length - a.length);

/** How many words of `phrases` sit at the front of `words`, zero when none do. */
function leadingPhraseLength(words: string[], phrases: string[]): number {
  for (const phrase of phrases) {
    const parts = phrase.split(" ");
    if (parts.length > words.length) continue;
    if (parts.every((part, index) => words[index] === part)) return parts.length;
  }
  return 0;
}

/**
 * True when the remark is exactly one sleep request. Lower cases it, drops
 * punctuation, peels any number of lead-ins and trailing words off both ends,
 * and keeps only the four phrasings the robot acts on. The robot's name comes
 * off either end in every spelling the addressed gate accepts (nameVariants),
 * so "Richie, go to sleep." sleeps the robot the gate already knows it is for.
 */
export function isSleepRequest(text: string, names: string[] = []): boolean {
  const called = nameVariants(names, text);
  const leads = byLength([...SLEEP_LEAD_INS, ...called]);
  // Trailing phrases written backwards, so they can match from the last word in.
  const tails = byLength([...SLEEP_TAIL_WORDS, ...called].map((phrase) => phrase.split(" ").reverse().join(" ")));
  let words = text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]+/gu, " ")
    .split(/\s+/u)
    .filter((word) => word.length > 0);
  // Lead-ins and trailing words stack, so peel until neither end moves.
  for (;;) {
    const head = leadingPhraseLength(words, leads);
    if (head > 0) words = words.slice(head);
    const tail = leadingPhraseLength([...words].reverse(), tails);
    if (tail > 0) words = words.slice(0, words.length - tail);
    if (head === 0 && tail === 0) break;
  }
  return SLEEP_CORES.has(words.join(" "));
}

export type GateResult = "drop" | "allow" | "calibrated" | { action: "drop" | "allow"; text?: string; cues?: RobotCueMessage[]; reason?: string };

/** A bearing in radians (a quarter turn is straight ahead) as a head yaw in degrees, 60 either way at most. */
export function yawFromBearing(rad: number): number {
  let deg = 90 - (rad * 180) / Math.PI;
  while (deg > 180) deg -= 360;
  while (deg <= -180) deg += 360;
  return Math.max(-60, Math.min(60, Math.round(deg * 10) / 10));
}

/** The line so far at the edge of a pause, for checking whose voice it is before the final words come. */
export type EdgeHeard = { clip: Float32Array; evidence: unknown[]; /** Seconds since Home received each evidence sample. */ evidenceAgeS: number[] };

export type DuplexDeps = {
  /** ROBOT-TRACE-01: the turn trace. `begin` returns null while tracing is off. */
  trace?: {
    begin(): string | null;
    note(id: string | null, stage: TraceStage, extra?: StageExtra): void;
    /** Whether this call may keep words (rule 6a: adults only). */
    keepWords?(traceId: string): boolean;
    reply?(id: string, sentence: string): void;
  };
  /** Hears whether a person is in each picture the robot sends. Returns the unsubscribe. */
  onPresence?(listener: (present: boolean) => void): () => void;
  /** True while a reply must be heard out whoever is in view (a crisis in this conversation). */
  keepSaying?(): boolean;
  /** PERCEPT-60: listens to the same frames for sounds that are not speech; each one it reports may make the robot glance toward it. */
  ambient?: { push(pcm: Int16Array): void; onSound(callback: (event: { class: string }) => void): void; close(): void };
  transcribe: {
    push(pcm: Int16Array): TranscriptEvent[];
    /** A finished recording (a kept clip) has been pushed whole: end its line now instead of waiting for a pause in what follows. */
    end?(): void;
    /** A person just woke the robot: the line that follows ends when their voice stops, even with a television talking. */
    wake?(): void;
  };
  reply(text: string, history: { role: "user" | "assistant"; text: string }[], options?: DuplexReplyOptions): AsyncIterable<string>;
  /** The robot says a person just woke it: the first line after that needs no name. */
  woke?(directionRad?: number): void;
  /** Look to wake: the robot saw somebody hold a look at it. Counts as `woke` when the robot's settings allow it. */
  stareWoke?(): void;
  /** The robot's floor (lib/robotFloor.ts): its state now and every change, as the wire message for the robot. */
  robotFloor?: Pick<Floor, "message" | "subscribe" | "answered" | "lineEnded" | "mayExcuse">;
  /** FEEL-1: the line for sound with no words, or null when this listener should hear nothing. */
  unheardLine?(): string | null;
  /** REPLY-EXPECTED-01: the robot reported the reply's audio played to its end. */
  replyPlayed?(): void;
  /** REPLY-EXPECTED-01: the robot said this line by itself (an announce), outside any reply of this session. */
  robotSaid?(text: string): void;
  /** A person started to speak: the hub counts it as family use so development work holds back at once. */
  onSpeech?(): void;
  /** TURN-LINE-01: called with each finished turn's record (the same facts as its log line). For a bench or a test; no words. */
  onTurn?(record: TurnRecord): void;
  /** False when another robot in the home already took this same line. */
  claimLine?(text: string): boolean;
  /** PERCEPT-61: a robot that woke for an offer opens by saying the offer's plain line; the next words the person says answer that offer. */
  openingOffer?(): { offerId: string; line: string } | null;
  /** A plain-text notice Home sent this robot (the notify command): said once at the start, ahead of nothing else. */
  openingNotice?(): { id: string; text: string } | null;
  synthesize(sentence: string): SpeechSource | Promise<SpeechSource>;
  /** The voice engine's last measured pace (audio made per wall time), shared by sessions so a new call knows the engine is slow. */
  speechPace?: { factor: number | null };
  now(): number;
  /** The words so far at the edge of a pause, with the bearing heard so far. Work that only costs time (never a turn, never a stored thing) may start here; the final words decide whether its result is used. */
  edge?(text: string, directionRad?: number, heard?: EdgeHeard): void;
  /** Primes the prompt cache while the person is still speaking. Fire and forget; never starts a reply. */
  warm?(): void;
  /** Fills the kept audio of this companion's holding lines (idle time; errors swallowed). */
  warmHolding?(): Promise<void>;
  /**
   * Grades one overlap while a reply is active: "take" cuts or replaces the
   * reply as usual, "ignore" lets it keep playing and starts no turn. Called
   * only while a reply is active. An error or a wait past GATE_BUDGET_MS both
   * read as "take".
   */
  gate?(input: { clip: Float32Array; text: string; sustainedMs: number }): Promise<"take" | "ignore">;
  /** ONE-WIRE-03: true means take-turns on this socket: while a reply is active the microphone is not listened to, so nothing cuts it or opens a turn. */
  takeTurns?(): boolean;
  /** Robot-only exact command follow-through after its goodbye audio is confirmed played. */
  sleepAfterGoodbye?: boolean;
  /** What the robot is called, for peeling its name off a sleep request. None means no name is peeled. */
  sleepNames?: () => string[];
  /** A robot that obeys spoken commands: the exact command a line is, with the one line to say and what its body gets. Null for every other line. */
  robotCommand?(text: string): RobotCommandOutcome | null;
  /** True while this robot is muted: its sound is dropped before anything reads it. */
  muted?(): boolean;
  /** A robot that can turn: "look over here" sends it the command before the reply starts. */
  turnOnRequest?: boolean;
  /** Safety pass before any direction based suppression. `overheard` is set when the line is a clip the robot kept before it was looked at. */
  /** Everything the deps hold about the speech so far, for tests and diagnostics (never sent anywhere). */
  snapshot?(): unknown;
  utteranceGate?(input: { text: string; directionRad?: number; evidence?: unknown[]; traceId?: string | null; overheard?: OverheardTurn; /** How long ago this line's speech began, in milliseconds (deps.now is seconds). */ saidAgoMs?: number }): GateResult;
  safetyFirstGate?(input: { text: string; clip: Float32Array; directionRad?: number; evidence?: unknown[]; /** Seconds since Home received each evidence sample. */ evidenceAgeS?: number[]; traceId?: string | null; overheard?: OverheardTurn; saidAgoMs?: number; /** Only background-level speech, no voice above it (lib/foregroundVoice.ts). */ backgroundOnly?: boolean; /** Voice separation only: the transcript before separation, when `text` is the waker's stream. */ heardText?: string }): Promise<GateResult>;
  /** Voice separation for a busy room (docs/design/voice-separation-2027-01-01.md): null at once when it is off, so nothing waits; else the words the line's turn should use. */
  separate?(input: { text: string; clip: Float32Array; /** The clip reached its cap, so its start may be missing. */ atCap: boolean; traceId?: string | null; /** Sends the bot what was decided. */ tell?: (message: DuplexMessage) => void; /** This line cannot wait: the ones ahead stop waiting too. */ hurry?: () => void }): Promise<string> | null;
  /** Whether this bot is asked for its room readings (`source_evidence_room`), and where one sample goes. */
  wantsRoom?(): boolean;
  roomReading?(sample: unknown): void;
  /** OVERHEARD-01: whether this robot may start a turn from a clip it kept before a look (switch on, window not passed, a judge to read it). */
  overheard?: { accept(clip: { startedMsAgo: number; endedMsAgo: number }, woke?: "soft_word"): boolean };
  /** True when the hub wants the robot's evidence samples: the session asks for them once, at its start. */
  wantEvidence?(): boolean;
  /** The person stopped speaking: ask for the picture that goes with what they said. True sends the body a "look". */
  askForPicture?(): boolean;
  /** DUPLEX-06: whose turns these are, so a reply cut in on can hand its unheard part to the next turn of the same person. */
  speaker?(): { id: string } | null;
  /** DUPLEX-06: the conversation these turns belong to, so the unheard part of a cut reply waits where the next turn of it looks. */
  conversation?(): { id: string; personId: string } | null;
  /** Bounded visual search hooks. The target stays in the live turn only. */
  setGeometry?(geometry: Geometry): void;
  /** The line asks for a household member this robot may look for by face. */
  isPersonSearch?(text: string): boolean;
  searchTarget?(text: string, move: (message: DuplexMessage) => void, shouldStop: () => boolean, say: (line: string) => void): Promise<string> | null;
};

/** OVERHEARD-01: the first utterance of a turn is a clip the robot kept in memory; whole seconds between its end and the look. */
/** `woke` is set when the robot woke for its name in a sentence (SOFT-WORD-01): a drop then tells it to relax and sleep again. */
export type OverheardTurn = { secondsBeforeLook: number; woke?: "soft_word" };
/** Silence fed after a clip, so the transcriber ends the utterance as it would after a person stopped talking. */
const OVERHEARD_PAD_S = 0.8;

export type DuplexSession = {
  /** The robot declared `reply_mood` in its hello: send it the mood of a reply before the sentence it colors. Off until declared. */
  setReplyMood(on: boolean): void;
  /** The robot declared `go_on_cue` in its hello: send it a silent nod cue at an unfinished pause. Off until declared. */
  setGoOnCue(on: boolean): void;
  /** The robot declared `playout_buffer` in its hello: it holds audio before playing, so send further ahead. Off until declared. */
  setPlayoutBuffer(on: boolean): void;
  /** One 20 ms mic frame. */
  audio(pcm: Int16Array): void;
  /** OVERHEARD-01: the next `(started - ended)` ms of audio frames are a clip kept before the look, not live sound. */
  overheard(clip: { startedMsAgo: number; endedMsAgo: number }, woke?: "soft_word"): void;
  direction(rad: number): void;
  /** ONE-WIRE-04: the robot answered the line it just heard itself (a phrase it handles locally). Home drops its own reply for that line and, given a line, says it. */
  handled(line?: string, retry?: boolean): void;
  /** One "what I see" sample from the robot, carried to the gate with the line being spoken. */
  evidence(sample: unknown): void;
  /** Client reports how many milliseconds of the given generation were played. */
  played(generation: number, ms: number): void;
  /** A stage the robot reports about itself for a trace Home gave it. */
  robotTrace(id: string, stage: string, reason?: string): void;
  /** Send paced audio, at most 200 ms ahead of real time (further for a bot that buffers it). */
  tick(): void;
  close(): void;
  /** What the session holds about the speech so far, for tests and diagnostics (never sent anywhere). */
  snapshot(): { lastWords: string[] | null; hearTrace: string | null; openUtterances: number; clipOpen: boolean };
};

type SentenceSpan = { text: string; startMs: number; endMs: number };

/** Absolute difference between two bearings, the short way round the circle. */
function bearingDelta(a: number, b: number): number {
  return Math.abs(Math.atan2(Math.sin(a - b), Math.cos(a - b)));
}

let pockets = 0;

/** Splits a piece that holds several sentences, so a cut can be placed between them. Nothing is held back for the next piece: that would
 * delay the first word by a whole sentence. */
async function* sentencePieces(source: AsyncIterator<string>): AsyncGenerator<string> {
  for (;;) {
    const step = await nextStep(source);
    if (step.done) break;
    for (const piece of step.value.split(/(?<=[.!?])\s+(?=\S)/u)) yield piece;
  }
}

/** Reads one step from an async iterator so callers can tell done from value. */
async function nextStep<T>(iterator: AsyncIterator<T>): Promise<IteratorResult<T>> {
  return await iterator.next();
}

/** Anything a synthesizer may hand back for one sentence. */
export type SpeechSource = SpeechFrames | AsyncIterable<Int16Array> | Int16Array;

/** Normalizes whatever a synthesizer hands back into an async frame iterator. */
async function toFrameIterator(
  source: SpeechSource | Promise<SpeechSource>,
): Promise<AsyncIterator<Int16Array>> {
  const speech = await source;
  if (typeof (speech as AsyncIterable<Int16Array>)[Symbol.asyncIterator] === "function") {
    return (speech as AsyncIterable<Int16Array>)[Symbol.asyncIterator]();
  }
  const samples = speech as Int16Array;
  return (async function* single() {
    yield samples;
  })();
}

/** Closes an async iterator, ignoring engines that do not implement return(). */
async function closeIterator<T>(iterator: AsyncIterator<T> | null): Promise<void> {
  if (!iterator || typeof iterator.return !== "function") return;
  try {
    await iterator.return(undefined as T | undefined);
  } catch {
    // Nothing to do: the consumer is done with it either way.
  }
}

/** Normalized float samples of one 16 bit mic frame, the shape a voice print wants. */
function toFloatSamples(pcm: Int16Array): Float32Array {
  const samples = new Float32Array(pcm.length);
  for (let i = 0; i < pcm.length; i += 1) samples[i] = (pcm[i] ?? 0) / 32768;
  return samples;
}

/** Runs the gate under a hard budget: an error or a slow answer both mean "take". */
async function runGate(
  gate: NonNullable<DuplexDeps["gate"]>,
  input: { clip: Float32Array; text: string; sustainedMs: number },
): Promise<"take" | "ignore"> {
  try {
    const verdict = await Promise.race([
      Promise.resolve(gate(input)),
      new Promise<"take">((resolve) => setTimeout(() => resolve("take"), GATE_BUDGET_MS)),
    ]);
    return verdict === "ignore" ? "ignore" : "take";
  } catch {
    return "take";
  }
}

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
  /** DUPLEX-06: where the unheard part of a cut reply waits between turns, when the deps do not name a conversation. */
  const unheardPocket = `duplex-pocket-${(pockets += 1)}`;
  let traceT = deps.now();
  /** Audio clock: advances by the length of each mic frame, whatever the wall clock does. */
  let audioT = traceT;
  let policy: State = { ...initialState(), t: traceT };
  let history: { role: "user" | "assistant"; text: string }[] = [];
  let generation = 0;
  /** The number the client knows the audio by: a resumed reply is the same reply under a new one. */
  let wire = 0;
  /** Where in the reply the current wire number starts, in audio milliseconds. */
  let wireBaseMs = 0;
  let voiced = false;
  let lastWords: string[] | undefined;
  /** Mic audio of the current utterance, oldest first, capped at CLIP_MAX_S. */
  let clipChunks: Float32Array[] = [];
  let clipSamples = 0;
  /** True once this utterance outgrew the clip budget and lost its start. */
  let clipTrimmed = false;
  /** Lines waiting behind a separation call, so two quick finals are judged and answered in the order they were said. */
  /** Ends every wait on a separation now under way: each such line goes on with the words as heard. */
  let release: () => void = () => {};
  let released = new Promise<void>((resolve) => { release = resolve; });
  const hurry = (): void => { release(); released = new Promise<void>((resolve) => { release = resolve; }); };
  let finalQueue: Promise<void> | null = null;
  let utteranceDirections: number[] = [];
  let utteranceEvidence: unknown[] = [];
  /** When Home received each evidence sample, on Home's own clock (deps.now), so a recent look is judged here and not by the bot's word. */
  let utteranceEvidenceAt: number[] = [];
  /** OVERHEARD-01: samples still to come that belong to a clip, whether it is taken (fed to the transcriber) or not (swallowed). */
  let clipSkip = 0;
  let clipTaken = false;
  /**
   * The kept clip being taken: one object with its own lifetime (SOFT-WORD-01 review, round 3). Every utterance that begins while the clip's samples (and
   * the silence that ends them) are being fed is the clip's, and so is its final, however late it comes. The finals are held and judged together as one
   * line when the clip's samples are fed and none of its utterances is still open; a clip that never finishes ends at its own timeout. A final that
   * reaches an ended clip is dropped, never treated as a live line.
   */
  type KeptClip = { turn: OverheardTurn; feeding: boolean; open: number; finals: string[]; ended: boolean; expireAt: number; chunks: Float32Array[]; samples: number; directions: number[]; evidence: unknown[]; evidenceAt: number[]; /** The clip's own trace, opened when its words come: it never writes onto a live line's trace. */ trace?: string | null };
  /** When the last clip ended, so a final that no utterance owns right after it is dropped and never taken for a live line. */
  let clipEndedAt = Number.NEGATIVE_INFINITY;
  let clip: KeptClip | null = null;
  /** One entry per utterance that has begun and is not yet resolved (a final or an unheard result), oldest first: the owner is the clip, or null for live speech. */
  const utterances: Array<{ owner: KeptClip | null; at: number; /** Wall clock seconds when this utterance's speech began. */ saidAt: number }> = [];
  const CLIP_WAIT_S = 15;
  /** Stands for a clip that has already ended: a result that lands on it is dropped silently. */
  const DEAD_CLIP: KeptClip = { turn: { secondsBeforeLook: 0 }, feeding: false, open: 0, finals: [], ended: true, expireAt: 0, chunks: [], samples: 0, directions: [], evidence: [], evidenceAt: [] };
  /** Wall clock second of the previous speechEnd, the fallback start of an utterance. */
  let lastSpeechEndAt: number | null = null;

  // Output stream for the current generation.
  let stream = new Uint8Array(0);
  let streamMs = 0;
  let sentBytes = 0;
  /** True for a bot that buffers reply audio; `lastAudioAt` is when audio was last sent to it or it last reported playing more. */
  let playoutBuffer = false;
  let lastAudioAt = 0;
  const pace = deps.speechPace ?? { factor: null };
  const slowVoice = (): boolean => pace.factor !== null && pace.factor < SAFE_VOICE_PACE;
  let anchor: number | null = null; // wall clock second when sentBytes was zero
  let spans: SentenceSpan[] = [];
  let openSpan: SentenceSpan | null = null;
  let playedMs = 0;
  /** REPLY-EXPECTED-01: the last sentence handed to the voice in the running reply, and whether its end was already reported played. */
  let lastSpokenSentence = "";
  let playedOutTold = false;
  let paused = false;
  /** Wall clock second the running reply trailed off at, or null while it plays. */
  let pausedAt: number | null = null;
  /** Where the voice stood when the running reply opened, so a repeat goes back to the mouth it was said for. */
  let replyAudienceRad: number | undefined;
  let streamingDone = false;
  let replyEnded = false;
  let replyIterator: AsyncIterator<string> | null = null;
  let speechIterator: AsyncIterator<Int16Array> | null = null;
  let speechCancel: (() => Promise<void>) | null = null;
  let replyTask: Promise<void> | null = null;
  let currentState: "listening" | "thinking" | "speaking" = "listening";
  let lastCutAt: number | null = null;
  /** Wall clock second of the most recent flush of a reply, by any cause. */
  let lastFlushAt: number | null = null;
  let speechStartedAt: number | null = null;
  let speechEndedAt: number | null = null;
  /** Wall clock second of the final transcript that opened the current reply. */
  let replyFinalAt: number | null = null;
  /** Wall clock second of the most recent final transcript, merged or not. */
  let lastFinalAt: number | null = null;
  /** Text of that most recent final, folded into the next turn while it merges. */
  let lastFinalText: string | null = null;
  /** Wall clock second when the first piece of the current reply arrived. */
  let firstPieceAt: number | null = null;
  /** Wall clock second when the first binary frame of the current reply went out. */
  let firstFrameSentAt: number | null = null;
  let sleepGeneration: number | null = null;

  /**
   * A reply is active while it is being generated, while its audio is still
   * queued to send, or within two seconds after it was cut.
   */
  function replyActive(): boolean {
    if (generation === 0) return false;
    if (!streamingDone) return true;
    if (audioOutstanding()) return true;
    if (lastCutAt !== null && deps.now() - lastCutAt <= CUT_ACTIVE_MS / 1000) return true;
    return false;
  }

  /**
   * Fold a remark that was cut mid-sentence into the turn that follows it.
   * Returns the joined text when the previous final can still be merged away,
   * and cancels the reply it opened so only one turn answers.
   */
  function mergePending(previous: string | null, text: string): string | null {
    if (generation === 0 || previous === null || lastFinalAt === null) return null;
    if (deps.now() - lastFinalAt > MERGE_GAP_MS / 1000) return null;
    // A reply that already spoke is heard; only a barely started one folds away.
    if ((playoutBuffer ? playedMs : sentMsOf(sentBytes)) > MERGE_AUDIO_MS) return null; // sent ahead is not yet heard
    note(replyTrace, "cut", { reason: "merged_with_next" });
    endReply();
    send({ type: "flush", generation: wire, fade_ms: 120 });
    return `${previous} ${text}`;
  }

  /** True when the latest flush happened recently enough to swallow a short final. */
  function flushedRecently(): boolean {
    return lastFlushAt !== null && deps.now() - lastFlushAt <= FLUSH_HOLD_MS / 1000;
  }

  /** Reply audio still to be heard: queued to send or, for a bot that buffers, sent and not yet reported played. */
  function audioOutstanding(): boolean {
    if (sentBytes < stream.length) return true;
    if (!playoutBuffer || streamMs <= 0 || playedMs >= streamMs - 1) return false;
    return deps.now() < lastAudioAt + (streamMs - playedMs) / 1000 + PLAYOUT_GRACE_S;
  }

  /** True while a reply has audio queued to send or sentences still being generated. */
  function replyPlayingOrGenerating(): boolean {
    if (generation === 0) return false;
    if (!streamingDone) return true;
    return audioOutstanding();
  }

  /** Keeps the mic audio of the current utterance inside the clip budget. */
  function rememberClip(pcm: Int16Array) {
    const samples = toFloatSamples(pcm);
    if (samples.length === 0) return;
    if (clip && clip.feeding) { // the clip's own audio, kept apart from whatever live speech follows
      clip.chunks.push(samples);
      clip.samples += samples.length;
      const cap = CLIP_MAX_S * SAMPLE_RATE;
      while (clip.samples > cap && clip.chunks.length > 1) clip.samples -= (clip.chunks.shift() as Float32Array).length;
      return;
    }
    clipChunks.push(samples);
    clipSamples += samples.length;
    const max = CLIP_MAX_S * SAMPLE_RATE;
    while (clipSamples > max && clipChunks.length > 1) {
      clipTrimmed = true;
      clipSamples -= (clipChunks.shift() as Float32Array).length;
    }
  }

  function keptAudio(c: KeptClip): Float32Array {
    const out = new Float32Array(c.samples);
    let at = 0;
    for (const chunk of c.chunks) { out.set(chunk, at); at += chunk.length; }
    return out;
  }

  /** The mic audio gathered so far for this utterance, as one buffer. */
  function clipSoFar(): Float32Array {
    const out = new Float32Array(clipSamples);
    let at = 0;
    for (const chunk of clipChunks) {
      out.set(chunk, at);
      at += chunk.length;
    }
    return out;
  }

  /** How long the current utterance has run, in milliseconds. */
  function sustainedMsOfUtterance(): number {
    const end = speechEndedAt ?? deps.now();
    const start = speechStartedAt ?? lastSpeechEndAt ?? traceT;
    return Math.max(0, Math.round((end - start) * 1000));
  }

  /** True when every supplied word is a filler acknowledgement rather than content. */
  function backchannelOnly(words: string[] | undefined): boolean {
    if (!words || words.length === 0) return false;
    return words.every((word) => FILLER_WORDS.has(normalizePhrase(word)));
  }

  function setState(value: "listening" | "thinking" | "speaking") {
    if (currentState === value) return;
    currentState = value;
    send({ type: "state", value });
  }

  /** Append one synthesized frame as it arrives, keeping the sentence span current. */
  function appendFrame(text: string, pcm: Int16Array) {
    const bytes = toBytes(pcm);
    if (bytes.length === 0) return;
    const next = new Uint8Array(stream.length + bytes.length);
    next.set(stream, 0);
    next.set(bytes, stream.length);
    stream = next;
    if (openSpan === null) openSpan = { text, startMs: streamMs, endMs: streamMs };
    streamMs = stream.length / BYTES_PER_MS;
    openSpan.endMs = streamMs;
    setState("speaking");
  }

  /** Close the span of the sentence whose audio just finished arriving. */
  function finishSentence(text: string) {
    if (openSpan === null) openSpan = { text, startMs: streamMs, endMs: streamMs };
    else openSpan.text = text;
    spans.push(openSpan);
    openSpan = null;
  }

  /**
   * Start one reply generation. With `modelTurn` false no model call happens:
   * the fixed goodbye is synthesized straight away instead.
   */
  // ROBOT-TRACE-01: the utterance being heard and the reply being spoken each keep their own trace id.
  let hearTrace: string | null = null;
  let replyTrace: string | null = null;
  let traceTold = false;
  // TURN-LINE-01: the live utterance being heard, and the reply being made, each with their stage clock. One line is logged when a turn ends.
  let hearStamps: TurnStamps | null = null;
  let replyStamps: TurnStamps | null = null;
  let replyReason = "model";
  /** About how long a spoken character takes, for the guessed end of a fixed line. */
  const FIXED_LINE_MS_PER_CHAR = 70;
  const finishedStamps = new WeakSet<TurnStamps>();
  const finishTurn = (stamps: TurnStamps | null, outcome: TurnOutcome, reason: string): void => {
    if (!stamps || finishedStamps.has(stamps)) return;
    finishedStamps.add(stamps);
    const rec: TurnRecord = turnRecord(stamps, outcome, reason, deps.now());
    reportTurn(rec);
    try { deps.onTurn?.(rec); } catch { /* a counter never affects the call */ }
    // A line that ends with nothing to play gives the floor back now; an answer gives it back when its sound has played (below).
    if (outcome !== "answered") { try { deps.robotFloor?.lineEnded(); } catch { /* the floor never affects the call */ } }
  };
  const note = (id: string | null, stage: TraceStage, extra?: StageExtra): void => {
    if (id) deps.trace?.note(id, stage, extra);
  };
  /** Tells the robot which turn is traced and whether it may keep the words. */
  const tellRobot = (id: string, words = deps.trace?.keepWords?.(id) ?? false): void => send({ type: "trace", on: true, id, words });
  /** The current utterance's trace, starting one when tracing is on. Tells the robot the switch state when it changes. */
  function openTrace(): string | null {
    if (hearTrace) return hearTrace;
    hearTrace = deps.trace?.begin() ?? null;
    if (!hearTrace && traceTold) { traceTold = false; send({ type: "trace", on: false }); }
    if (hearTrace) {
      traceTold = true;
      tellRobot(hearTrace);
      note(hearTrace, "audio_received");
    }
    return hearTrace;
  }

  /** FEEL-1: a mumble is only answered while the call is engaged (just opened, or a reply within this window); background noise in a quiet call is not. */
  let lastEngagedAt = deps.now();
  let lastDirectionRad: number | undefined;
  /** When the held "say that again" was due, and when a non-speech sound was last named. */
  let unheardSince: number | null = null;
  let lastSoundAt: number | null = null;
  let lastSeekAt = Number.NEGATIVE_INFINITY;
  /** The offer the next reply answers: set when the person speaks after the robot said an offer's line. */
  let nextReplyOffer: string | undefined;
  let pendingOffer: string | undefined;
  /** The longest line Home will say for the robot: one sentence-sized confirmation, never a speech. */
  const HANDLED_LINE_MAX = 300;
  function handled(line?: string, retry = false) {
    if (closed) return;
    const again = retry && lastFinalText !== null ? lastFinalText : null;
    if (replyActive()) {
      note(replyTrace, "cut", { reason: "handled_by_robot" });
      sleepGeneration = null;
      lastCutAt = deps.now();
      if (replyPlayingOrGenerating()) lastFlushAt = deps.now();
      send({ type: "flush", generation: wire, fade_ms: 120 });
      commitCut();
      stream = new Uint8Array(0);
      streamMs = 0;
      sentBytes = 0;
      anchor = null;
      paused = false;
      rememberUnheard();
      endReply();
    }
    const say = typeof line === "string" ? line.trim().slice(0, HANDLED_LINE_MAX) : "";
    if (say) startReply("", false, say);
    else if (again) startReply(again, true); // the robot did something that changes the answer (a new picture): answer the same words again
    else setState("listening");
  }
  function sayUnheard() {
    // Inside the floor this is said once, and it never renews the floor (lib/robotFloor.ts).
    if (deps.robotFloor && !deps.robotFloor.mayExcuse()) return;
    const line = deps.unheardLine?.();
    if (line) startReply("", false, line, "unheard_line");
  }
  /** What the model last said aloud, so "I can't hear you" can say it again a step louder. Command lines and fixed lines never replace it. */
  let lastModelSaid = "";
  let targetSearchActive = false;
  let targetSearchStopped = false;
  function startReply(text: string, modelTurn = true, fixedLine = SLEEP_GOODBYE, reason?: string) {
    const sayLog: string[] | null = modelTurn ? [] : null;
    generation += 1;
    wire += 1;
    wireBaseMs = 0;
    // DUPLEX-06: a reply replaced mid flight leaves words the person never heard. They wait for the turn that follows.
    if (generation > 1) rememberUnheard();
    // TURN-LINE-01: a reply that never reached the robot's speaker before this one replaces it is a turn that ended without a voice.
    if (replyStamps && replyStamps.sent === undefined) finishTurn(replyStamps, "dropped-other", "replaced");
    replyStamps = hearStamps ?? { heardAt: deps.now() };
    hearStamps = null;
    replyStamps.gated ??= deps.now();
    replyStamps.replyStart = deps.now();
    replyReason = reason ?? (modelTurn ? "model" : "fixed_line");
    // Every answer renews the floor, fixed lines included (a command confirmation, "sorry", a line the robot handled). This is the guessed end
    // of a fixed line; the real end of playback moves it. A model answer is noted by the gate when its words are known.
    if (!modelTurn && replyReason !== "unheard_line") { try { deps.robotFloor?.answered(Date.now() + fixedLine.length * FIXED_LINE_MS_PER_CHAR); } catch { /* the floor never affects the call */ } }
    const answersPerson = modelTurn;
    const stampsOfReply = replyStamps;
    replyTrace = hearTrace;
    hearTrace = null;
    note(replyTrace, "reply_started");
    if (replyTrace) tellRobot(replyTrace);
    lastEngagedAt = deps.now();
    stream = new Uint8Array(0);
    streamMs = 0;
    sentBytes = 0;
    anchor = null;
    spans = [];
    openSpan = null;
    playedMs = 0;
    lastSpokenSentence = "";
    playedOutTold = false;
    paused = false;
    streamingDone = false;
    replyEnded = false;
    replyIterator = null;
    speechIterator = null;
    speechCancel = null;
    // Back the clock up by one epsilon so this same frame can still step the
    // fresh policy without a zero-length tick.
    policy = { ...initialState(), t: traceT - TRACE_EPSILON };
    replyFinalAt = deps.now();
    replyAudienceRad = lastDirectionRad;
    sleepGeneration = null;
    firstPieceAt = null;
    firstFrameSentAt = null;
    send({ type: "audio", generation: wire });
    setState("thinking");
    const gen = generation;
    replyTask = (async () => {
      /** Synthesize one sentence and append every frame it hands back. */
      async function speak(sentence: string) {
        if (sayLog) { sayLog.push(sentence); lastModelSaid = sayLog.join(" "); }
        if (sentence.trim()) lastSpokenSentence = sentence;
        if (!closed && generation === gen && !replyEnded) send({ type: "transcript", role: "assistant", text: sentence, final: true }); // the robot shows these words and keeps them for "say that again"
        const source = deps.synthesize(sentence);
        const frames = await toFrameIterator(source);
        speechIterator = frames;
        speechCancel =
          typeof (source as { cancel?: unknown }).cancel === "function"
            ? () => (source as { cancel(): Promise<void> }).cancel()
            : null;
        let started = false;
        const beforeMs = streamMs;
        if (replyTrace) deps.trace?.reply?.(replyTrace, sentence);
        const append = (pcm: Int16Array): void => {
          appendFrame(sentence, pcm);
          if (streamMs > beforeMs) { note(replyTrace, "voice_first_audio"); if (stampsOfReply.firstAudio === undefined) stampsOfReply.firstAudio = deps.now(); }
          started = true;
        };
        // A slow engine: keep the first of the sentence back until the rest can be made before it is needed.
        const headStartMs = slowVoice() ? Math.min(HEAD_START_MAX_MS, sentence.length * SPOKEN_MS_PER_CHAR * (1 - pace.factor!)) : 0;
        let held: Int16Array[] = [];
        let heldMs = 0;
        let holding = headStartMs > 0;
        const release = (): void => { holding = false; for (const pcm of held) append(pcm); held = []; };
        let firstFrameAt: number | null = null;
        let madeAfterFirstMs = 0;
        for (;;) {
          const frame = await nextStep(frames);
          if (frame.done) break;
          if (closed || generation !== gen || replyEnded) break;
          if (firstFrameAt === null) firstFrameAt = deps.now();
          else madeAfterFirstMs += (frame.value.length / SAMPLE_RATE) * 1000;
          if (!holding) { append(frame.value); continue; }
          held.push(frame.value);
          heldMs += (frame.value.length / SAMPLE_RATE) * 1000;
          if (heldMs + Math.max(0, streamMs - playedMs) >= headStartMs) release(); // audio still unheard covers part of the head start
        }
        if (!closed && generation === gen && !replyEnded) {
          release();
          const wall = firstFrameAt === null ? 0 : deps.now() - firstFrameAt;
          if (wall >= PACE_MIN_WALL_S) pace.factor = madeAfterFirstMs / 1000 / wall;
        }
        if (streamMs === beforeMs && !closed && generation === gen && !replyEnded) { note(replyTrace, "voice_failed", { reason: "no_audio" }); finishTurn(stampsOfReply, "error", "voice_no_audio"); }
        await closeIterator(frames);
        if (speechIterator === frames) speechIterator = null;
        if (started && !replyEnded) finishSentence(sentence);
      }
      let sorryAfterCleanup = false;
      try {
        if (!modelTurn) {
          if (firstPieceAt === null) firstPieceAt = deps.now();
          await speak(fixedLine);
        } else {
          const offerId = nextReplyOffer;
          nextReplyOffer = undefined;
          const iterator = deps.reply(text, history, {
            ...(offerId ? { offerId } : {}),
            onCue: (cue) => { if (!closed && generation === gen) send(cue); },
            onMood: (mood) => { const cue = replyMoodOn ? robotMoodCue(mood) : null; if (cue && !closed && generation === gen) send(cue); },
            ...(lastDirectionRad === undefined ? {} : { directionRad: lastDirectionRad }),
          })[Symbol.asyncIterator]();
          replyIterator = iterator;
          const spokenPieces = sentencePieces(iterator)[Symbol.asyncIterator]();
          let drained = "";
          let drainingFrom: number | null = null;
          for (;;) {
            const step = await nextStep(spokenPieces);
            if (step.done) break;
            if (firstPieceAt === null) { firstPieceAt = deps.now(); note(replyTrace, "model_first_text"); }
            if (stampsOfReply.firstText === undefined) stampsOfReply.firstText = deps.now();
            if (closed || generation !== gen || replyEnded) {
              // The voice moved on mid reply: the rest of the already gated text is kept in memory only, never synthesized, so the whole
              // reply is there for "say that again" and for the unheard part the next turn reads.
              if (drainingFrom === null) drainingFrom = deps.now();
              drained += step.value;
              if (drained.length >= DRAIN_MAX_CHARS || deps.now() - drainingFrom >= DRAIN_MAX_S) break;
              continue;
            }
            await speak(step.value);
          }
          if (drained.trim() !== "") lastModelSaid = `${lastModelSaid} ${drained}`.trim().slice(0, DRAIN_MAX_CHARS);
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        console.warn("[duplex] reply failed:", message);
        if (generation === gen) { note(replyTrace, "reply_failed"); finishTurn(stampsOfReply, "error", "reply_failed"); }
        if (!closed && generation === gen) {
          if (replyPlayingOrGenerating()) lastFlushAt = deps.now();
          send({ type: "flush", generation: wire, fade_ms: 120 });
          setState("listening");
        }
      } finally {
        if (!closed && generation === gen) {
          streamingDone = true;
          // REPLY-EXPECTED-01: the line ends as a question, so the robot is told to keep listening for the answer. A reply the
          // person cut off asked nothing they heard to the end.
          if (!replyEnded && stampsOfReply.firstAudio !== undefined && replyExpected(lastSpokenSentence)) send(listenMessage());
          // The model finished with nothing to say, or only a tag that left no words: no audio will ever follow.
          const noVoice = !replyEnded && stampsOfReply.firstAudio === undefined;
          if (noVoice) finishTurn(stampsOfReply, "error", stampsOfReply.firstText === undefined ? "empty_reply" : "voice_no_audio");
          // SORRY: a person the robot chose to answer got nothing back. A human who failed to answer says "sorry?", so the robot does, once, and never for a line it set aside.
          if (noVoice && answersPerson) sorryAfterCleanup = true;
          await closeIterator(replyIterator);
          await closeIterator(speechIterator);
          // Read through a widened local: speak() reassigns speechCancel.
          const cancel = speechCancel as (() => Promise<void>) | null;
          if (cancel) await cancel().catch(() => undefined);
          replyIterator = null;
          speechIterator = null;
          speechCancel = null;
          if (sorryAfterCleanup && !closed && generation === gen) {
            let line: string | null | undefined = null;
            try { line = deps.unheardLine?.(); } catch { line = null; }
            if (line) startReply("", false, line, "sorry");
          }
        }
      }
    })();
  }

  /**
   * End the running reply: stop pulling sentences, tear down whatever speech
   * stream is live, and mark the generation finished so nothing else arrives.
   */
  function endReply() {
    if (replyEnded) return;
    replyEnded = true;
    streamingDone = true;
    // DUPLEX-06: a reply carried through to the last sentence clears the unheard part of an earlier one; the moment has moved on.
    const all = openSpan === null ? spans : [...spans, openSpan];
    if (all.length > 0 && all.every((span) => span.endMs <= playedMs + 0.001)) {
      const named = deps.conversation?.() ?? null;
      heardInterruptedReply(named?.id ?? unheardPocket);
    }
    void closeIterator(speechIterator).then(() => undefined);
    speechIterator = null;
    if (speechCancel) void speechCancel().catch(() => undefined);
    speechCancel = null;
    void closeIterator(replyIterator).then(() => undefined);
    replyIterator = null;
  }

  /** Commit the cut reply: only sentences whose audio was fully reported played. */
  function commitCut() {
    const all = openSpan === null ? spans : [...spans, openSpan];
    for (const span of all) {
      if (span.endMs <= playedMs + 0.001) {
        history.push({ role: "assistant", text: span.text });
      }
    }
    spans = [];
    openSpan = null;
  }

  function applyAction(action: Action) {
    switch (action.event) {
      case "play":
        break;
      case "trail":
        sleepGeneration = null;
        paused = true;
        pausedAt = deps.now();
        if (replyPlayingOrGenerating()) note(replyTrace, "cut", { reason: "talked_over" });
        // Only a flush of a live reply opens the two second hold window.
        if (replyPlayingOrGenerating()) lastFlushAt = deps.now();
        send({ type: "flush", generation: wire, fade_ms: 200 });
        break;
      case "hold":
        // Stay in whatever playback state we already have.
        break;
      case "resume":
        resumeReply();
        break;
      case "drop":
        // A judgement landed on the heard line and the answer is to stay put: nothing more is sent until something resumes the reply.
        sleepGeneration = null;
        if (!paused) {
          send({ type: "flush", generation: wire, fade_ms: 200 });
          paused = true;
          pausedAt = deps.now();
        }
        break;
      case "stop":
        sleepGeneration = null;
        paused = false;
        if (replyPlayingOrGenerating()) { lastFlushAt = deps.now(); note(replyTrace, "cut", { reason: "stopped" }); }
        send({ type: "flush", generation: wire, fade_ms: 120 });
        commitCut();
        stream = new Uint8Array(0);
        streamMs = 0;
        sentBytes = 0;
        anchor = null;
        endReply();
        break;
    }
  }

  /** Hands the unheard part of a reply that ended early to the next turn of the same person, as memory only. */
  function rememberUnheard(): void {
    const all = openSpan === null ? spans : [...spans, openSpan];
    if (all.length === 0) return;
    const kept = all.map((span) => span.text.trim()).filter((text) => text !== "");
    if (kept.length === 0) return;
    const heard = all.filter((span) => span.endMs <= playedMs + 0.001).map((span) => span.text.trim()).filter((text) => text !== "").join(" ");
    const named = deps.conversation?.() ?? null;
    noteInterruptedReply(named?.id ?? unheardPocket, named?.personId ?? deps.speaker?.()?.id ?? "household", kept.join(" "), heard);
  }

  /** Re-open a reply that trailed off. The client threw away what it had not played, so the audio is sent again from the start of the
   * sentence that was cut, under a new wire number. Generation and synthesis never stopped. */
  function resumeReply() {
    if (!paused) return;
    paused = false;
    pausedAt = null;
    const all = openSpan === null ? spans : [...spans, openSpan];
    const next = all.find((span) => span.endMs > playedMs + 0.001);
    const fromMs = next ? next.startMs : streamMs;
    if (streamMs > 0) {
      wire += 1;
      wireBaseMs = fromMs;
      playedMs = fromMs;
      sentBytes = Math.min(stream.length, Math.round((fromMs * BYTES_PER_MS) / 2) * 2);
      send({ type: "audio", generation: wire });
      setState(sentBytes < stream.length || !streamingDone ? "speaking" : "listening");
    }
    anchor = deps.now() - sentMsOf(sentBytes) / 1000;
  }

  function stepPolicy(evidence: Evidence) {
    // Frames can land late (network jitter) or in a burst, so the stretch since
    // the last observation is not reliably one frame. Replay that stretch in
    // slices no longer than one tick, reading it as silence, then land on the
    // real observation. Elapsed silence still counts toward the timers.
    // A frame that lands long after the previous one leaves a stretch too big to
    // walk tick by tick, so the oldest part is dropped and only the recent part
    // is replayed. Ticks that never advance are backed up by one epsilon.
    if (evidence.t - policy.t <= 0) policy = { ...policy, t: evidence.t - TRACE_EPSILON };
    const from = Math.max(policy.t, evidence.t - CATCH_UP_MAX_S);
    if (from > policy.t) policy = { ...policy, t: from };
    const span = Math.max(evidence.t - from, TRACE_EPSILON);
    const slices = Math.max(1, Math.ceil(span / POLICY_SLICE_S));
    const sliceS = span / slices;
    for (let i = 1; i < slices; i += 1) {
      const [gapState, gapAction] = step(policy, {
        t: from + sliceS * i,
        voiced: false,
        levelDb: SILENT_LEVEL_DB,
        boundary: false,
        stop: false,
      });
      policy = gapState;
      applyAction(gapAction);
    }
    // The last slice lands on the observation itself, so its tick is never zero.
    const [next, action] = step(policy, evidence);
    policy = next;
    applyAction(action);
  }

  /** Sends the gate's body cues and says whether the line is dropped and which text is answered. */
  function applyGate(result: GateResult | undefined, text: string): { drop: boolean; text: string; cued?: boolean; reason?: string } {
    if (result === undefined || result === "allow") return { drop: false, text };
    if (result === "drop" || result === "calibrated") return { drop: true, text };
    for (const cue of result.cues ?? []) send(cue);
    return { drop: result.action === "drop", text: result.text ?? text, cued: (result.cues?.length ?? 0) > 0, ...(result.reason ? { reason: result.reason } : {}) };
  }

  /**
   * Apply one final transcript. `ignored` carries what the partner gate said
   * when a reply was already active: the remark is reported and nothing else
   * changes, so the reply keeps playing and no turn starts.
   */
  async function handleFinal(text: string, ignored: boolean, gated = false, overheard: OverheardTurn | null = null, kept: KeptClip | null = null, saidAt: number | null = null, spoke: { start: number | null; end: number | null } | null = null, backgroundOnly = false) {
    if (targetSearchActive && /^(?:stop|don't|dont|do not|never)\b/u.test(text.toLowerCase().trim())) {
      targetSearchStopped = true;
      send({ type: "command", name: "hold_still", command_id: "hold_still", seconds: 120 });
      targetSearchActive = false;
      startReply(lastFinalText ?? text, false, "Okay, stopping.");
      return;
    }
    // A kept clip brings its own direction, evidence and audio, and leaves the live utterance's untouched.
    const direction = medianDirection(kept ? kept.directions : utteranceDirections);
    if (direction !== undefined && !kept && !gated) lastDirectionRad = direction;
    const evidence = kept ? kept.evidence : utteranceEvidence;
    const evidenceAgeS = (kept ? kept.evidenceAt : utteranceEvidenceAt).map((at) => deps.now() - at);
    // Only the first pass clears these: by a gate's answer they may already hold the next utterance's.
    if (!kept && !gated) { utteranceDirections = []; utteranceEvidence = []; utteranceEvidenceAt = []; }
    // A kept clip has a trace of its own: whatever happens to it is noted there, never on the line the person is saying now.
    if (kept && kept.trace === undefined) kept.trace = deps.trace?.begin() ?? null;
    if (kept && gated && kept.trace) hearTrace = kept.trace; // answered: from here it is the live turn
    if (!gated) note(kept ? kept.trace ?? null : openTrace(), "transcribed", { count: text.length });
    const heardTrace = kept ? kept.trace ?? null : hearTrace;
    const live = !kept && !overheard;
    // deps.now() is wall clock seconds; the gate wants milliseconds.
    const saidAgoMs = live && saidAt !== null ? Math.max(0, Math.round((deps.now() - saidAt) * 1000)) : undefined;
    const input = { text, clip: kept ? keptAudio(kept) : clipSoFar(), evidence, evidenceAgeS, traceId: heardTrace, ...(overheard ? { overheard } : {}), ...(direction === undefined ? {} : { directionRad: direction }), ...(saidAgoMs === undefined ? {} : { saidAgoMs }), ...(backgroundOnly && live ? { backgroundOnly: true } : {}) };
    const stamps = live ? hearStamps : null;
    if (stamps && !gated) stamps.final = deps.now();
    const dropped = (reason: string, gateReason?: string): void => {
      note(heardTrace, "dropped", { reason });
      if (hearTrace === heardTrace) hearTrace = null;
      if (live) {
        if (stamps) stamps.gated ??= deps.now();
        finishTurn(stamps, reason === "gate" ? "dropped-not-addressed" : reason === "partner_gate" ? "dropped-other" : "dropped-other", gateReason ?? reason);
        if (hearStamps === stamps) hearStamps = null;
      }
    };
    if (live && !gated && text.trim() === "") { dropped("empty"); return; }
    if (!gated && deps.safetyFirstGate) {
      const gate = deps.safetyFirstGate;
      // A kept clip is never separated. A separation that is on starts now; the line itself waits its turn below.
      const waitEnds = released;
      const separating = live ? deps.separate?.({ text, clip: input.clip, atCap: clipTrimmed || clipSamples >= CLIP_MAX_S * SAMPLE_RATE, traceId: heardTrace, tell: send, hurry }) ?? null : null;
      // How long a line that waits was spoken, read now: by the time it is answered the next utterance may have reset these.
      let waited: typeof spoke = null;
      const judge = (chosen: string): Promise<void> => gate(separating ? { ...input, text: chosen, heardText: text } : input).then((result) => {
        if (closed || targetSearchStopped) return;
        const applied = applyGate(result, chosen);
        if (heardTrace) tellRobot(heardTrace, overheard && applied.drop ? false : undefined); // a dropped clip never asks the robot to keep its words
        if (applied.drop) {
          dropped("gate", applied.reason);
          if (overheard?.woke && !applied.cued) send(robotCue("relax"));
          if (!overheard) send({ type: "transcript", role: "user", text: chosen, final: true }); // a dropped clip leaves nothing on the robot's screen
          if (!overheard) { lastFinalAt = null; lastFinalText = null; resumeReply(); if (!replyActive()) setState("listening"); } // a dropped clip leaves the live line's state alone
        } else { if (stamps) stamps.gated = deps.now(); handleFinal(applied.text, ignored, true, overheard, kept, saidAt, waited); }
      }).catch(() => {
        if (closed) return;
        if (heardTrace) tellRobot(heardTrace, false);
        // A kept clip fails closed: a gate that throws never lets it be answered or stored. A live line is answered as before.
        if (overheard) { dropped("gate"); if (overheard.woke) send(robotCue("relax")); return; }
        handleFinal(text, ignored, true, overheard, null, saidAt, waited);
      });
      if (!separating && !finalQueue) { void judge(text); return; }
      waited = { start: speechStartedAt, end: speechEndedAt ?? deps.now() };
      const queued: Promise<void> = (finalQueue ?? Promise.resolve()).then(async () => {
        const chosen = separating ? await Promise.race([separating, waitEnds.then(() => text)]).catch(() => text) : text;
        if (!closed) await judge(chosen);
      }).catch(() => undefined).finally(() => { if (finalQueue === queued) finalQueue = null; });
      finalQueue = queued;
      return;
    }
    const gateResult = !gated ? deps.utteranceGate?.({ text, evidence, traceId: heardTrace, ...(overheard ? { overheard } : {}), ...(direction === undefined ? {} : { directionRad: direction }), ...(saidAgoMs === undefined ? {} : { saidAgoMs }) }) : undefined;
    const applied = applyGate(gateResult, text);
    if (applied.drop) {
      dropped("gate", applied.reason);
      if (overheard?.woke && !applied.cued) send(robotCue("relax"));
      if (!overheard) send({ type: "transcript", role: "user", text, final: true });
      if (!overheard) {
        lastFinalAt = null;
        lastFinalText = null;
        resumeReply();
        if (!replyActive()) setState("listening");
      }
      return;
    }
    if (applied.text !== text) {
      handleFinal(applied.text, ignored, true, overheard, kept, saidAt);
      return;
    }
    const active = replyActive();
    const stopOnly = isStopWords(text);
    if (ignored) {
      dropped("partner_gate");
      sleepGeneration = null;
      send({ type: "transcript", role: "user", text, final: true });
      if (paused) {
        resumeReply();
      }
      return;
    }
    if (active && stopOnly) {
      dropped("stop_word");
      note(replyTrace, "cut", { reason: "stop_word" });
      sleepGeneration = null;
      // Cut the running reply, end it, and do not start a new turn.
      history.push({ role: "user", text });
      send({ type: "transcript", role: "user", text, final: true });
      lastCutAt = deps.now();
      if (replyPlayingOrGenerating()) lastFlushAt = deps.now();
      send({ type: "flush", generation: wire, fade_ms: 120 });
      commitCut();
      stream = new Uint8Array(0);
      streamMs = 0;
      sentBytes = 0;
      anchor = null;
      paused = false;
      rememberUnheard();
      endReply();
      // The stop word itself never joins a later turn.
      lastFinalAt = deps.now();
      lastFinalText = null;
      return;
    }
    const speechEndMs = spoke?.end ?? speechEndedAt ?? deps.now();
    const startedAt = spoke ? spoke.start : speechStartedAt;
    const speechMs = startedAt === null ? Number.POSITIVE_INFINITY : speechEndMs - startedAt;
    const words = text.split(/\s+/u).filter((word) => word.length > 0);
    const fillerOnly = isFillerWords(text) || backchannelOnly(words);
    // Four or more words of real content always open or replace a turn.
    const longContent = words.length >= 4 && !stopOnly && !fillerOnly;
    // Right after a flush the session is listening for one more remark:
    // stop words and fillers land there instead of opening a new turn.
    // Inside that window only stop words and fillers are swallowed. While
    // a reply is really playing or generating, brief speech is dropped too.
    const inWindow = flushedRecently();
    // Inside the window a four word or longer question always wins, so the
    // short speech bar never stands in its way.
    const sleepRequest = deps.sleepAfterGoodbye === true && isSleepRequest(text, deps.sleepNames?.());
    const swallow = inWindow
      ? !longContent && (stopOnly || fillerOnly)
      : (sleepRequest && speechMs * 1000 < SHORT_SLEEP_MS) ||
        (active && !sleepRequest && (stopOnly || fillerOnly || speechMs < SHORT_SPEECH_MS));
    if (swallow) {
      dropped(fillerOnly ? "filler" : stopOnly ? "stop_word" : "short_speech");
      // Why a heard line got no turn, in fixed tokens (no words): which part of "a reply is in progress" held, and how long the line was.
      console.info(`[duplex-swallow] reason=${fillerOnly ? "filler" : stopOnly ? "stop_word" : "short_speech"} window=${inWindow} generating=${generation !== 0 && !streamingDone} outstanding=${generation !== 0 && audioOutstanding()} cut_ago_s=${lastCutAt === null ? "none" : (deps.now() - lastCutAt).toFixed(1)} speech_s=${Number.isFinite(speechMs) ? speechMs.toFixed(2) : "unknown"} words=${words.length}`);
      // Ignore the filler: no new turn, and pick the reply back up if it trailed off.
      send({ type: "transcript", role: "user", text, final: true });
      if (paused) {
        resumeReply();
      }
      return;
    }
    // Another robot in the house already took these words: this one says and does nothing.
    if (deps.claimLine?.(text) === false) {
      dropped("partner_gate", "other_robot");
      send({ type: "transcript", role: "user", text, final: true });
      if (paused) resumeReply();
      else if (!replyActive()) setState("listening");
      return;
    }
    history.push({ role: "user", text });
    send({ type: "transcript", role: "user", text, final: true });
    const merged = mergePending(lastFinalText, text);
    lastFinalAt = deps.now();
    lastFinalText = merged ?? text;
    // A spoken command ("lower your volume", "look left"): the body gets the move, the robot says one short line, no model turn.
    let spoken: RobotCommandOutcome | null = null;
    try {
      spoken = sleepRequest ? null : (deps.robotCommand?.(text) ?? null);
    } catch {
      spoken = null;
    }
    if (spoken) {
      for (const message of spoken.messages) send(message);
      // "I can't hear you": the volume went up a step, so say the last thing again at the new level.
      if (spoken.repeatLast && lastModelSaid !== "") {
        // A repeat goes back to the mouth it was said for. A voice from another place in the room gets a fresh turn instead, so an adult's
        // reply is never replayed to a child standing elsewhere.
        const sameMouth = lastDirectionRad === undefined || replyAudienceRad === undefined || bearingDelta(lastDirectionRad, replyAudienceRad) <= SAME_DIRECTION_RAD;
        startReply(lastFinalText, !sameMouth, lastModelSaid);
      } else startReply(lastFinalText, false, spoken.say);
      return;
    }
    if (deps.turnOnRequest === true && isLookRequest(text)) send({ type: "command", name: "look_at_speaker" });
    const targetSearch = deps.turnOnRequest === true && (isNamedLookRequest(text) || deps.isPersonSearch?.(text) === true);
    if (targetSearch && deps.searchTarget) {
      targetSearchStopped = false;
      let search: Promise<string> | null = null;
      try { search = deps.searchTarget(text, send, () => targetSearchStopped || closed, (line) => { if (!closed && !targetSearchStopped) startReply(lastFinalText ?? "", false, line); }); }
      catch { search = null; }
      if (search) {
        lastSeekAt = deps.now();
        targetSearchActive = true;
        void (async () => {
          let line = "";
          try { line = await search!; } catch { line = "My camera isn't giving me a picture."; }
          if (closed) return;
          targetSearchActive = false;
          if (targetSearchStopped) return;
          if (line) startReply(lastFinalText ?? "", false, line);
        })();
        return;
      }
    }
    if (deps.turnOnRequest === true && (isVisualSeekRequest(text) || isLookRequest(text) || addressesRobot(text, deps.sleepNames?.()))) {
      lastSeekAt = deps.now();
      send({ type: "command", name: "seek" });
      if (deps.askForPicture?.()) send({ type: "look" });
    }
    if (pendingOffer && !sleepRequest) {
      nextReplyOffer = pendingOffer;
      pendingOffer = undefined;
    }
    startReply(lastFinalText, !sleepRequest);
    if (sleepRequest) sleepGeneration = generation;
  }

  /** True when the robot declared `reply_mood` in its hello: only then does Home send a reply's mood (an optional, additive cue). */
  let replyMoodOn = false;
  /** True when the robot declared `go_on_cue`: it nods at an unfinished pause. */
  let goOnCueOn = false;
  let sawFrame = false;
  /** OVERHEARD-01: a clip is fed to the transcriber like live sound, then a little silence ends its utterance. Live audio follows as usual. */
  function audio(pcm: Int16Array) {
    if (closed || deps.muted?.() === true) return;
    if (deps.takeTurns?.() === true && replyActive()) return;
    if (clipSkip > 0) {
      const take = Math.min(pcm.length, clipSkip);
      clipSkip -= take;
      if (clipTaken) {
        frame(take === pcm.length ? pcm : pcm.subarray(0, take));
        if (clipSkip === 0) {
          const silence = new Int16Array(320);
          for (let spent = 0; spent < OVERHEARD_PAD_S * SAMPLE_RATE && !closed; spent += silence.length) frame(silence);
          // The clip is a finished recording, and live room sound follows it at once. With a television talking there is no pause after
          // it, and the pad is shorter than the pause the end-of-turn model can ask for, so the clip's line ran on to the line limit and
          // the sleeping robot gave up first. End the line here: the clip is judged on its own words as soon as it is in.
          try { deps.transcribe.end?.(); } catch { /* a transcriber that cannot end early keeps the old wait */ }
          clipTaken = false;
          if (clip) { clip.feeding = false; clip.expireAt = audioT + CLIP_WAIT_S; settleClip(clip); }
        }
      }
      if (take < pcm.length) audio(pcm.subarray(take));
      return;
    }
    frame(pcm);
  }

  function overheard(clipTimes: { startedMsAgo: number; endedMsAgo: number }, woke?: "soft_word") {
    if (closed) return;
    const samples = Math.round(((clipTimes.startedMsAgo - clipTimes.endedMsAgo) * SAMPLE_RATE) / 1000);
    if (!(samples > 0) || clipSkip > 0) return;
    let accepted = false;
    try { accepted = !replyActive() && !voiced && deps.overheard?.accept(clipTimes, woke) === true; } catch { accepted = false; }
    clipSkip = samples;
    clipTaken = accepted;
    clip = accepted ? { turn: { secondsBeforeLook: Math.max(0, Math.round(clipTimes.endedMsAgo / 1000)), ...(woke ? { woke } : {}) }, feeding: true, open: 0, finals: [], ended: false, expireAt: Number.POSITIVE_INFINITY, chunks: [], samples: 0, directions: utteranceDirections, evidence: utteranceEvidence, evidenceAt: utteranceEvidenceAt } : null;
    if (clip) { utteranceDirections = []; utteranceEvidence = []; utteranceEvidenceAt = []; } // what the robot saw and heard before the look is the clip's, not the next live line's
    if (!accepted && woke) send(robotCue("relax")); // SOFT-WORD-01: not taken up, so the robot goes back to sleep at once
  }

  /** The clip is over: its held words are judged as one line, or nothing was said and a soft wake is told to relax. */
  function settleClip(c: KeptClip): void {
    if (c.ended || c.feeding || c.open > 0) return;
    c.ended = true;
    if (clip === c) clip = null;
    clipEndedAt = audioT;
    if (c.finals.length > 0) handleFinal(c.finals.join(" "), false, false, c.turn, c);
    else if (c.turn.woke) send(robotCue("relax"));
  }
  /** The clip waited its whole lifetime for words that never came: what it holds is judged, and a late final is dropped. */
  function expireClip(c: KeptClip): void {
    c.open = 0;
    settleClip(c);
    c.ended = true;
    if (clip === c) clip = null;
  }
  /** Who the next result belongs to: the oldest unresolved utterance, or (a transcriber that gives no speechStart) the clip while it is being fed. */
  function takeOwner(): { owner: KeptClip | null; tracked: boolean; saidAt?: number } {
    const entry = utterances.shift();
    if (entry) return { owner: entry.owner, tracked: true, saidAt: entry.saidAt };
    // No utterance began for this result, so ownership cannot be told. While a clip is open or has only just ended it is the clip's (or nobody's):
    // never a live line.
    if (clip) return { owner: clip, tracked: false };
    if (audioT - clipEndedAt < CLIP_WAIT_S) return { owner: DEAD_CLIP, tracked: false };
    return { owner: null, tracked: false };
  }
  const currentOwner = (): KeptClip | null => (utterances.length > 0 ? utterances[utterances.length - 1]!.owner : (clip ?? (audioT - clipEndedAt < CLIP_WAIT_S ? DEAD_CLIP : null)));

  function frame(pcm: Int16Array) {
    if (closed) return;
    // The audio clock carries the frame length forward, so a burst of frames
    // still spaces its ticks apart, and a late frame pulls the clock up to the
    // wall clock instead of stacking ticks on top of each other.
    audioT += Math.max(pcm.length / SAMPLE_RATE, TRACE_EPSILON);
    traceT = Math.max(audioT, deps.now());
    // The first frame of a call opens a trace, so "sound arrived but no speech was found" is visible too.
    if (!sawFrame) { sawFrame = true; openTrace(); }
    while (utterances.length > 0 && audioT - utterances[0]!.at > CLIP_WAIT_S) { const old = utterances.shift()!; if (old.owner) { old.owner.open = Math.max(0, old.owner.open - 1); settleClip(old.owner); } }
    if (clip && !clip.feeding && audioT > clip.expireAt) expireClip(clip);
    const events = deps.transcribe.push(pcm);
    // The robot's own voice is not a sound in the house: nothing it plays (or is still playing) goes to the sound listener (gate G02, 2026-12-18).
    if (currentState !== "speaking" && playedMs >= streamMs && !clipTaken) { // a kept clip is speech from before the wake: no sound listening on it
      try { deps.ambient?.push(pcm); } catch { /* ambient listening never affects the conversation */ }
    }
    if (unheardSince !== null && deps.now() - unheardSince >= UNHEARD_HOLD_S) {
      const named = lastSoundAt !== null && lastSoundAt >= unheardSince - SOUND_NEAR_S;
      unheardSince = null;
      if (!named && !replyActive()) sayUnheard();
    }
    const levelDb = frameLevelDb(pcm);
    let boundary = false;
    let stop = false;
    for (const event of events) {
      switch (event.type) {
        case "speechStart": {
          const clipSpeech = clip !== null && clip.feeding;
          voiced = true;
          boundary = true;
          if (!clipSpeech) { unheardSince = null; speechStartedAt = deps.now(); speechEndedAt = null; } // a kept clip is not someone speaking now
          if (!clipSpeech) deps.onSpeech?.(); // a kept clip is not someone speaking now
          // A fresh utterance starts a fresh clip for the gate. What the robot saw and heard just before a look is kept for the clip's line.
          { const owner = clip && clip.feeding ? clip : null; utterances.push({ owner, at: audioT, saidAt: deps.now() }); if (owner) owner.open += 1; if (owner === null) { clipChunks = []; clipSamples = 0; clipTrimmed = false; utteranceDirections = []; utteranceEvidence = []; utteranceEvidenceAt = []; } }
          if (!clipSpeech) note(openTrace(), "speech_started");
          if (!clipSpeech && hearStamps === null) hearStamps = { heardAt: deps.now() };
          // Prime the prompt cache mid-speech so the first token is cheap.
          if (!clipSpeech) deps.warm?.();
          break;
        }
        case "speechEnd": {
          // A kept clip's end is not the end of someone speaking now: no look request, no speech stamps.
          const clipEnd = currentOwner() !== null;
          if (!clipEnd && deps.askForPicture?.()) send({ type: "look" });
          voiced = false;
          boundary = true;
          if (!clipEnd) { speechEndedAt = deps.now(); lastSpeechEndAt = speechEndedAt; }
          if (!clipEnd) { note(hearTrace, "speech_ended"); if (hearStamps && hearStamps.speechEnd === undefined) hearStamps.speechEnd = speechEndedAt ?? undefined; }
          break;
        }
        case "partial": {
          if (currentOwner() === null) lastWords = event.text.split(/\s+/u).filter((word) => word.length > 0); // a clip's words stay with the clip
          boundary = true;
          if (isStopWords(event.text)) stop = true;
          else if (event.edge === true && deps.edge && currentOwner() === null) { // a kept clip starts no early model run before its verdict
            try { deps.edge(event.text, medianDirection(utteranceDirections), { clip: clipSoFar(), evidence: [...utteranceEvidence], evidenceAgeS: utteranceEvidenceAt.map((at) => deps.now() - at) }); } catch { /* an early start never affects the conversation */ }
          }
          break;
        }
        case "hold": {
          // Silent, and only in a call that is already engaged: no nodding along to talk in a quiet room.
          if (goOnCueOn && !(clip !== null && clip.feeding) && !replyActive() && deps.now() - lastEngagedAt <= UNHEARD_ENGAGED_S) send(ROBOT_GO_ON_CUE);
          break;
        }
        case "unheard": {
          const { owner, tracked } = takeOwner();
          if (owner) { if (tracked) owner.open = Math.max(0, owner.open - 1); settleClip(owner); break; } // a clip that was not heard stays silent
          note(hearTrace, "not_heard");
          hearTrace = null;
          finishTurn(hearStamps, "dropped-empty", "not_heard");
          hearStamps = null;
          if (paused) { resumeReply(); break; } // noise that was never heard picks the cut reply back up
          if (replyActive() || deps.now() - lastEngagedAt > UNHEARD_ENGAGED_S) break;
          if (deps.ambient) unheardSince = deps.now();
          else sayUnheard();
          break;
        }
        case "final": {
          const { owner, tracked, saidAt = null } = takeOwner();
          if (owner) {
            // A kept clip's words wait for the rest of the clip and are judged together; no partner gate, nothing echoed to the robot, never a live line.
            if (tracked) owner.open = Math.max(0, owner.open - 1);
            if (!owner.ended) owner.finals.push(event.text);
            settleClip(owner);
            break;
          }
          const active = replyActive();
          const fromClip: OverheardTurn | null = null;
          if (active && deps.gate) {
            // Grade the overlap first, then apply whatever the gate decided.
            const gate = deps.gate;
            const input = { clip: clipSoFar(), text: event.text, sustainedMs: sustainedMsOfUtterance() };
            void runGate(gate, input).then((verdict) => {
              if (!closed) handleFinal(event.text, verdict === "ignore", false, fromClip, null, saidAt, null, event.backgroundOnly === true);
            });
            break;
          }
          handleFinal(event.text, false, false, fromClip, null, saidAt, null, event.backgroundOnly === true);
          break;
        }
      }
    }
    // The frame just landed belongs to this utterance, after any speechStart reset.
    rememberClip(pcm);
    const evidence: Evidence = {
      t: traceT,
      voiced,
      levelDb,
      boundary,
      stop,
    };
    if (lastWords) evidence.words = lastWords;
    stepPolicy(evidence);
    // Report speaking while the reply has audio to play, listening otherwise.
    // While a reply is still generating with no audio yet, keep the phase
    // state startReply set (thinking). setState dedupes, so repeats cost nothing.
    if (!paused) {
      const queued = audioOutstanding();
      if (streamMs > 0 && (queued || !streamingDone)) setState("speaking");
      else if (generation > 0 && !streamingDone) {
        // Still generating with no audio yet: stay in the current phase state.
      } else setState("listening");
    }
  }

  let lastDirection: { rad: number; at: number } | null = null;
  function direction(rad: number) {
    if (closed || !Number.isFinite(rad) || rad < 0 || rad > 2 * Math.PI) return;
    (clip && clip.feeding ? clip.directions : utteranceDirections).push(rad);
    lastDirection = { rad, at: deps.now() };
  }

  /** Keeps the newest samples only, so one long line cannot grow without bound. */
  function evidence(sample: unknown) {
    if (closed || sample === null || typeof sample !== "object") return;
    const into = clip && clip.feeding ? { e: clip.evidence, at: clip.evidenceAt } : { e: utteranceEvidence, at: utteranceEvidenceAt };
    into.e.push(sample);
    into.at.push(deps.now());
    while (into.e.length > EVIDENCE_MAX_SAMPLES) { into.e.shift(); into.at.shift(); }
  }

  function played(gen: number, ms: number) {
    if (closed || gen !== wire) return;
    const reached = Math.min(streamMs, wireBaseMs + Math.max(0, ms));
    if (reached > playedMs) { playedMs = reached; lastAudioAt = deps.now(); }
    if (playedMs > 0) note(replyTrace, "robot_play_started");
    if (streamingDone && sentBytes >= stream.length && streamMs > 0 && playedMs >= streamMs - 1) {
      note(replyTrace, "robot_play_finished");
      if (!playedOutTold) {
        playedOutTold = true;
        try { deps.replyPlayed?.(); } catch { /* the window keeps its guessed start */ }
        if (replyReason !== "unheard_line") { try { deps.robotFloor?.answered(); } catch { /* the floor keeps its guessed end */ } }
      }
    }
    if (sleepGeneration === generation && streamingDone && sentBytes >= stream.length && playedMs >= streamMs && streamMs > 0) {
      sleepGeneration = null;
      send({ type: "command", name: "sleep" });
    }
  }

  function robotTrace(id: string, stage: string, reason?: string) {
    if (closed || (id !== replyTrace && id !== hearTrace) || !(ROBOT_STAGES as readonly string[]).includes(stage)) return;
    note(id, stage as TraceStage, reason ? { reason } : {});
  }

  /** A reply that has produced no audio this long is a turn that timed out: the person got nothing. */
  const REPLY_TIMEOUT_S = 30;
  function tick() {
    if (closed) return;
    if (replyStamps && replyStamps.sent === undefined && replyStamps.replyStart !== undefined && deps.now() - replyStamps.replyStart > REPLY_TIMEOUT_S) finishTurn(replyStamps, "timeout", "no_audio_30s");
    if (paused) {
      // DUPLEX-06: a pause waits for a judgement. A voice that ended with no final at all never brings one, so after three quiet seconds
      // the reply picks itself back up; past the buffer limit the reply is over and its unheard part goes to the next turn.
      if (speechEndedAt !== null && (lastFinalAt ?? Number.NEGATIVE_INFINITY) < speechEndedAt && deps.now() - speechEndedAt >= NO_FINAL_RESUME_S) { resumeReply(); return; }
      if (pausedAt !== null && deps.now() - pausedAt >= PAUSE_MAX_S) {
        rememberUnheard();
        endReply();
        paused = false;
        pausedAt = null;
        setState("listening");
      }
      return;
    }
    const now = deps.now();
    if (anchor === null) {
      if (streamMs <= 0) return;
      anchor = now;
    }
    const aheadMs = !playoutBuffer ? AHEAD_MS : slowVoice() ? BUFFERED_SLOW_AHEAD_MS : BUFFERED_AHEAD_MS;
    const allowedMs = (now - anchor) * 1000 + aheadMs;
    while (sentBytes < stream.length) {
      const slice = Math.min(SLICE_MS * BYTES_PER_MS, stream.length - sentBytes);
      const sliceMs = slice / BYTES_PER_MS;
      if (sentMsOf(sentBytes) + sliceMs > allowedMs + 1e-9) break;
      if (sentBytes === 0) { note(replyTrace, "sent_to_robot"); if (replyStamps) { replyStamps.sent ??= now; finishTurn(replyStamps, "answered", replyReason); } }
      send(stream.subarray(sentBytes, sentBytes + slice));
      sentBytes += slice;
      lastAudioAt = now;
      if (firstFrameSentAt === null && firstPieceAt !== null) {
        firstFrameSentAt = now;
        const transcriptToText = Math.round((firstPieceAt - (replyFinalAt ?? now)) * 1000);
        const textToAudio = Math.round((now - firstPieceAt) * 1000);
        console.info(
          `[duplex] timing transcript_to_text=${transcriptToText}ms text_to_audio=${textToAudio}ms`,
        );
      }
    }
    if (streamingDone && sentBytes >= stream.length && stream.length > 0) {
      // Everything synthesized has been handed to the client.
      note(replyTrace, "reply_sent");
      if (!paused && !audioOutstanding()) setState("listening");
      if (sleepGeneration === generation && playedMs >= streamMs) {
        sleepGeneration = null;
        send({ type: "command", name: "sleep" });
      }
    }
  }

  function close() {
    if (closed) return;
    closed = true;
    if (replyStamps && replyStamps.sent === undefined) finishTurn(replyStamps, "error", "closed_mid_turn"); // the hub restarted or the robot left before the answer played
    try { deps.ambient?.close(); } catch { /* nothing to do */ }
    offPresence?.();
    void closeIterator(speechIterator).then(() => undefined);
    void closeIterator(replyIterator).then(() => undefined);
    if (speechCancel) void speechCancel().catch(() => undefined);
    speechIterator = null;
    replyIterator = null;
    speechCancel = null;
    if (replyTask) void replyTask.catch(() => undefined);
  }

  // Stop talking when the listener leaves: the reply trails off (held, then handed to the next turn like any cut reply) and picks up if
  // somebody is back in the picture. A goodbye before sleep and a crisis reply are said to the end.
  let personSeen = false;
  let trailedForLeaving = false;
  const offPresence = deps.onPresence?.((present) => {
    if (closed) return;
    if (present) {
      personSeen = true;
      if (trailedForLeaving && paused) resumeReply();
      trailedForLeaving = false;
      return;
    }
    const wasSeen = personSeen;
    personSeen = false;
    if (!wasSeen || paused || !replyPlayingOrGenerating() || sleepGeneration === generation || deps.keepSaying?.() === true) return;
    trailedForLeaving = true;
    paused = true;
    pausedAt = deps.now();
    note(replyTrace, "cut", { reason: "listener_left" });
    send({ type: "flush", generation: wire, fade_ms: 200 });
  });

  deps.ambient?.onSound((event) => {
    if (closed) return;
    lastSoundAt = deps.now();
    if (deps.turnOnRequest === true && event.class === "dog_barking" && deps.now() - lastSeekAt >= 5) {
      lastSeekAt = deps.now();
      send({ type: "command", name: "seek" });
    }
    const fresh = lastDirection && deps.now() - lastDirection.at <= 3 ? lastDirection.rad : undefined;
    send({ type: "command", name: "glance_sound", kind: event.class, ...(fresh === undefined ? {} : { yaw_deg: yawFromBearing(fresh) }) });
  });

  // PERCEPT-61: a robot that woke for an offer says its plain line first; what the person says next answers it.
  try {
    const opening = deps.openingOffer?.();
    if (opening) {
      pendingOffer = opening.offerId;
      startReply("", false, opening.line);
    } else {
      const notice = deps.openingNotice?.();
      if (notice) startReply("", false, notice.text);
    }
  } catch {
    // A failing offer lookup must not break the session.
  }

  // Ask once, at the start, whether this session should stream what the robot sees.
  try {
    if (deps.wantEvidence?.()) send({ type: "command", name: "send_evidence" });
  } catch {
    // A failing setting read must not break the session.
  }

  /** What the session holds about the speech so far, for tests and diagnostics (never sent anywhere). */
  const snapshot = () => ({ lastWords: lastWords ? [...lastWords] : null, hearTrace, openUtterances: utterances.length, clipOpen: clip !== null });
  return { setReplyMood: (on: boolean) => { replyMoodOn = on; }, setGoOnCue: (on: boolean) => { goOnCueOn = on; }, setPlayoutBuffer: (on: boolean) => { playoutBuffer = on; }, audio, overheard, direction, evidence, handled, played, robotTrace, tick, close, snapshot };
}

/** Circular median in the room frame; angles are unwrapped around the first sample. */
function medianDirection(values: number[]): number | undefined {
  if (values.length === 0) return undefined;
  const base = values[0]!;
  const unwrapped = values.map((value) => base + Math.atan2(Math.sin(value - base), Math.cos(value - base))).sort((a, b) => a - b);
  const middle = Math.floor(unwrapped.length / 2);
  const median = unwrapped.length % 2 ? unwrapped[middle]! : (unwrapped[middle - 1]! + unwrapped[middle]!) / 2;
  return ((median % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI);
}
