// Server-side STT endpointing (session-c-brain-and-voice.md step 5),
// ported from the archived legacy hub's lib/voice/sttSession.ts - the
// exact tuned numbers the plan names verbatim ("the numbers legacy
// tuned") - wired to the Stack's transcription route instead of
// legacy's HTTP call to a separate whisper.cpp sidecar.
//
// VAD is Silero (neural, via sileroVad.ts) gated by a cheap RMS
// pre-check, so typing/music/fan noise never opens an utterance and
// steady noise can't grow the buffer to the 30s force-flush. Falls back
// to pure-RMS thresholds when the model isn't installed yet (boot
// before background download) or inference fails.
//
// The Stack accepts complete WAV files, so partials re-transcribe the
// growing buffer at a fixed interval.
// A complete WAV with a long silent pre-roll can decode to an empty string,
// so finalize() retries once from the voiced onset before giving up.
import { ForegroundVoice } from "@/lib/foregroundVoice";
import { transcribeUtterance } from "@/lib/stt";
import { getHouseholdSettingValue } from "@/lib/settings";
import { getStackClient } from "@/lib/stackEngine";
import { voiceFailureLine } from "@/lib/failureCopy";
import { getSileroStream, type SileroVadStream } from "@/lib/sileroVad";
import type { SttWireEvent } from "@maipai/spec/voice/ts/sttTypes.js";
import { isFinishedSentence, SENTENCE_END_COMMIT_S, type TurnEndScore } from "@/lib/turnEnd";
import { TIMEOUTS } from "@/lib/timeouts";
import type { TurnTiming, WaitAdapter } from "@/lib/learnedWait";

export interface SttSessionConfig {
  sampleRate: number;
  silenceTimeoutS: number;
  partialIntervalS: number;
  /** Silence after a finished sentence that commits the turn. Defaults to SENTENCE_END_COMMIT_S; the robot call asks for less. */
  sentenceCommitS?: number;
  /** Silence before the transcript at the first silent frame is marked as the edge of the pause. Defaults to EDGE_SILENCE_S. */
  edgeSilenceS?: number;
  endpointing?: { endpointer: Endpointer; holdS: number };
  /** The longest one line may run before it is ended and sent on with the words so far. Defaults to MAX_SPEECH_SECONDS (30). The robot call
   * asks for less: with a television talking the sound never dips into silence, so a person's request never ended. */
  maxSpeechS?: number;
  /** Adjusts the end-of-speech timers to the person, read at the start of each utterance. */
  adapt?: WaitAdapter;
  /** Crisis checked unfinished marker for the speculative start path. */
  turnEnd?: (text: string) => TurnEndScore;
  /** Optional private voice-match input. Called once at finalization with a copy of voiced audio only. */
  onSpeechClip?: (clip: Float32Array, sampleRate: number) => void;
  /** Fresh eligibility gate, checked before any audio buffer is flattened or copied. */
  shouldCaptureClip?: () => boolean;
  /** Injectable timers for deterministic replay and tests. */
  timers?: { setTimeout(callback: () => void, delayMs: number): ReturnType<typeof setTimeout>; clearTimeout(id: ReturnType<typeof setTimeout>): void };
  /** Optional transcription function for deterministic replay. */
  transcribe?: typeof transcribeUtterance;
  /** Disable model VAD when replaying deterministic synthetic PCM. */
  disableSilero?: boolean;
  /** A voice in front of speech that never stops (lib/foregroundVoice.ts): once a voice clearly above the speech that has been going on is
   * heard in a line, sound back at that level counts as silence, and the line's transcript is that voice's own audio. The robot call asks for it. */
  foreground?: boolean;
}

/** STT-SMARTTURN-01 (2026-11-12, seen in a real browser on the dev hub): the recognizer's voice detector goes silent between words and phrases,
 * so a partial transcribed at the first silent frame was marked `edge` ten times in a two-second question and each started a held run on
 * a fragment. The transcription still starts at the first silent frame (so the text is ready early), but the partial is marked `edge`
 * only once the silence has lasted this long with no voice in between; a shorter gap sends it as a plain partial. */
export const EDGE_SILENCE_S = 0.2;
/** The first partials of an utterance come sooner (every 0.5 s for the first EARLY_PARTIALS), then the configured interval continues. A person
 * talking over her is judged from these: the first one lands about 0.6 s after the person starts, the next ones follow at the same pace. */
export const FIRST_PARTIAL_S = 0.5;
export const EARLY_PARTIALS = 4;

export interface Endpointer {
  isComplete(audio: Float32Array, sampleRate: number): Promise<boolean>;
}

/** The Stack-served Smart Turn endpointer, only while `stack.engines.stt.smart_turn` is on. */
export async function getEndpointer(): Promise<Endpointer | null> {
  return endpointerNow();
}

/** The same choice without waiting, for a session that must be built at once (the robot voice wire). */
export function endpointerNow(): Endpointer | null {
  return getHouseholdSettingValue("stack.engines.stt.smart_turn") === true ? stackEndpointer : null;
}

export const stackEndpointer: Endpointer = {
  async isComplete(audio, sampleRate) {
    const form = new FormData();
    form.append("file", new File([encodeWav(audio, sampleRate)], "utterance.wav", { type: "audio/wav" }));
    const result = await getStackClient().endpoint(form);
    return result.data.complete;
  },
};

let sileroLoader: typeof getSileroStream = getSileroStream;
export function __setSileroLoaderForTests(loader: typeof getSileroStream): void { sileroLoader = loader; }
export function __resetSileroLoaderForTests(): void { sileroLoader = getSileroStream; }

// Fallback energy thresholds (Silero unavailable).
const VAD_ONSET_RMS = 0.02;
const VAD_OFFSET_RMS = 0.012; // hysteresis: lower bar to KEEP speaking
// Silero decision thresholds (session-c-brain-and-voice.md step 5's own
// numbers), applied per completed 512-sample (32ms) chunk.
const SILERO_ONSET_PROB = 0.5; // chunk prob >= this while not speaking -> voiced
const SILERO_OFFSET_PROB = 0.35; // < this while speaking -> unvoiced (hold in between)
// Below this RMS while not speaking the room is silent: skip inference
// entirely (a stale RNN state across the gap is fine - probs
// re-converge within a chunk).
const PRE_GATE_RMS = 0.006;
// Pre-onset rolling window prepended to the utterance at onset. Silero
// decides per 32ms chunk and its onset probability ramps over a chunk
// or two, so without this the first phoneme would be clipped from what
// gets sent to the Stack.
const PREROLL_S = 0.32;
const MIN_SPEECH_SAMPLES_FRAC = 0.2; // ignore bursts shorter than 0.2s
// Hard cap on buffered audio (~30s). Steady noise that never dips below
// the VAD offset threshold would otherwise grow the f32 buffer without
// bound; force a finalize once this is hit so memory stays flat.
const MAX_SPEECH_SECONDS = 30;
// local-voice bargein.py: resume_after_s 0.4, max_pause_s 1.5, 0.1 s hangover, 2 unconfirmed pauses per 10 s.
const REPLY_RESUME_S = 0.4;
const REPLY_MAX_PAUSE_S = 1.5;
const REPLY_HANGOVER_S = 0.1;
const REPLY_PAUSE_BUDGET = 2;
const REPLY_PAUSE_WINDOW_MS = 10_000;
const PLAYBACK_FRESH_MS = 700;
// HUM-31: below this much voiced audio a pause is too short to read as "still thinking".
export const HOLD_MIN_SPEECH_S = 1.5;
/** The foreground voice's own audio: this much before where it was found, this much after its last voiced frame, and only when at least
 * FOREGROUND_MIN_CUT_S of other speech came before it in the line. */
const FOREGROUND_PREROLL_S = 0.3;
const FOREGROUND_TAIL_S = 0.15;
const FOREGROUND_MIN_CUT_S = 0.6;

// The Stack recognizer sometimes transcribes non-speech
// sounds as bracketed/parenthetical annotations - "[BLANK_AUDIO]",
// "(keyboard clicking)", "(typing)", "♪♪♪", "*sighs*". The energy VAD
// can't tell these from speech, so without this filter a few keystrokes
// become a "turn". Strip those annotations; if no actual letters
// survive, it wasn't speech.
function speechContent(text: string): string {
  return text
    .replace(/\[[^\]]*\]/g, " ")
    .replace(/\([^)]*\)/g, " ")
    .replace(/\*[^*]*\*/g, " ")
    .replace(/♪[^♪]*♪|♪+/g, " ")
    .replace(/[^\p{L}\p{N}\s'’]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function isLikelySpeech(text: string): boolean {
  return /\p{L}/u.test(speechContent(text));
}

export type SttSessionEvent =
  | SttWireEvent
  | { t: "partial"; v: string; edge: true; end?: TurnEndScore }
  /** FEEL-1: enough sound to be speech reached the recognizer, but no words came out. `line` is added by the socket route. */
  | { t: "no_speech"; heard_sound: true; line?: string }
  /** HUM-31: the endpointer answered not complete after at least HOLD_MIN_SPEECH_S of voiced audio, so the person paused without finishing.
   * Serves both the robot's nod (HUM-32) and DUPLEX-07's spoken continuer. Sent at most once per utterance. Additive. */
  | { t: "hold" }
  | { t: "timing"; speech_end_to_final_ms: number; silence_wait_ms: number };

export class SttSession {
  private cfg: SttSessionConfig;
  /** STT-SMARTTURN-01: the partial transcribed at the first silent frame carries `edge: true` (an additive field; older clients ignore it), so the client
   * can begin a speculative turn on it. The `vad speaking: false` event comes later, at finalize, so it cannot mark the edge. */
  private send: (msg: SttSessionEvent) => void;
  private speech: Float32Array[] = [];
  private speechLen = 0;
  // How many of the leading samples in `speech` are pre-roll (not real
  // voiced audio) - the retry drops exactly this
  // many samples and re-decodes from the real onset.
  private prerollIncludedLen = 0;
  private speaking = false;
  private silenceSamples = 0;
  private foreground: ForegroundVoice | null = null;
  private samplesSincePartial = 0;
  private partialsEmitted = 0;
  private partialInFlight = false;
  private partialPromise: Promise<void> | null = null;
  private finalizing = false;
  private finalizeStartedAtMs = 0;
  private closed = false;
  private silero: SileroVadStream | null = null;
  private sileroVoiced = false;
  private preroll: Float32Array[] = [];
  private prerollLen = 0;
  private lastVoicedLen = 0;
  private lastVoicedAtMs = 0;
  private silenceStartedAtMs = 0;
  private reusablePartial: { text: string; voicedLen: number } | null = null;
  private redecodeAtEdge = false;
  private endpointAsked = false;
  private endpointPending = false;
  private endpointDecision: boolean | null = null;
  private endpointGeneration = 0;
  private endpointCheckScheduled = false;
  // HUM-31: whether a hold was already sent for the current utterance.
  private holdSent = false;
  private chain: Promise<void> = Promise.resolve();
  private now: () => number;
  private timers: NonNullable<SttSessionConfig["timers"]>;
  private playbackAt = 0;
  private pauseSamples = 0;
  private samplesSinceVoiced = 0;
  private pauseOpen = false;
  // The reply stays paused on the client from reply_pause until a reply_resume, a transcript, or the end of the utterance: a pause the
  // server stopped managing (voice confirmed) still resumes if the utterance turns out to hold no speech.
  private replyPaused = false;
  private unconfirmedPauses: number[] = [];
  // An edge transcript whose silence has not yet lasted EDGE_SILENCE_S: sent as the edge partial when it does, as a plain partial if the voice comes back first.
  private pendingEdge: string | null = null;

  // The timers of the current utterance.
  private timing: TurnTiming;
  // When the voice of the last ended turn stopped, and how long after it this utterance began.
  private endedVoiceAtMs = 0;
  private followGapS: number | null = null;

  constructor(cfg: SttSessionConfig, send: (msg: SttSessionEvent) => void, now: () => number = Date.now) {
    this.cfg = cfg;
    this.timing = this.baseTiming();
    this.send = send;
    this.now = now;
    this.timers = cfg.timers ?? { setTimeout, clearTimeout };
    if (cfg.foreground) this.foreground = new ForegroundVoice(cfg.sampleRate);
    if (cfg.sampleRate === 16_000 && !cfg.disableSilero) {
      void sileroLoader().then((s) => {
        if (!this.closed) this.silero = s;
      });
    }
  }

  private baseTiming(): TurnTiming {
    return { silenceTimeoutS: this.cfg.silenceTimeoutS, sentenceCommitS: this.cfg.sentenceCommitS ?? SENTENCE_END_COMMIT_S, holdS: this.cfg.endpointing?.holdS ?? 0 };
  }

  notePlayback(_replyId: string, _ms: number, nowMs = this.now()): void {
    this.playbackAt = nowMs;
  }

  /** The turn has been judged over and its text is being made (replay). */
  get ending(): boolean {
    return this.finalizing;
  }

  /** Resolves once every frame pushed so far has been processed (replay). */
  drained(): Promise<void> {
    return this.chain;
  }

  pushPcm(samples: Float32Array): void {
    if (this.closed || this.finalizing) return;
    this.chain = this.chain.then(() => this.processFrame(samples)).catch(() => {});
  }

  private async processFrame(samples: Float32Array): Promise<void> {
    if (this.closed || this.finalizing) return;
    const rms = computeRms(samples);
    let voiced: boolean;
    const wasSpeaking = this.speaking;
    const silero = this.silero && !this.silero.failed ? this.silero : null;

    if (silero) {
      if (!this.speaking && rms < PRE_GATE_RMS) {
        this.sileroVoiced = false;
      } else {
        for (const prob of await silero.push(samples)) {
          if (prob >= SILERO_ONSET_PROB) this.sileroVoiced = true;
          else if (prob < SILERO_OFFSET_PROB) this.sileroVoiced = false;
        }
      }
      voiced = this.sileroVoiced;
    } else {
      const threshold = this.speaking ? VAD_OFFSET_RMS : VAD_ONSET_RMS;
      voiced = rms >= threshold;
    }

    // A person's voice over a television: when it stops, the television's talk is the silence that ends the line.
    if (this.foreground?.frame(rms, samples.length, voiced, wasSpeaking ? this.speechLen : 0) === true && wasSpeaking) voiced = false;

    if (voiced) {
      this.samplesSinceVoiced = 0;
      if (this.pauseOpen) {
        this.pauseSamples += samples.length;
        this.checkReplyPause();
      }
      if (!this.speaking) {
        this.speaking = true;
        this.followGapS = this.endedVoiceAtMs > 0 ? (this.now() - this.endedVoiceAtMs) / 1000 : null;
        this.timing = this.cfg.adapt?.timing(this.baseTiming()) ?? this.baseTiming();
        for (const p of this.preroll) {
          this.speech.push(p);
          this.speechLen += p.length;
        }
        this.prerollIncludedLen = this.prerollLen;
        this.preroll = [];
        this.prerollLen = 0;
        this.send({ t: "vad", speaking: true, rms });
        this.startReplyPause();
      }
      if (this.silenceSamples > 0) {
        this.cfg.adapt?.paused(this.silenceSamples / this.cfg.sampleRate);
        if (this.pendingEdge !== null) { const text = this.pendingEdge; this.pendingEdge = null; this.send({ t: "partial", v: text }); }
      }
      this.silenceSamples = 0;
      this.endpointCheckScheduled = false;
      this.endpointGeneration++;
      this.endpointAsked = false;
      this.endpointPending = false;
      this.endpointDecision = null;
      this.speech.push(samples.slice());
      this.speechLen += samples.length;
      this.lastVoicedLen = this.speechLen;
      this.lastVoicedAtMs = this.now();
      this.samplesSincePartial += samples.length;
      const partialIntervalS = this.partialsEmitted < EARLY_PARTIALS ? FIRST_PARTIAL_S : this.cfg.partialIntervalS;
      if (this.samplesSincePartial >= partialIntervalS * this.cfg.sampleRate && !this.partialInFlight) {
        this.samplesSincePartial -= partialIntervalS * this.cfg.sampleRate;
        this.partialsEmitted++;
        void this.emitPartial();
      }
    } else {
      if (this.pauseOpen) {
        this.pauseSamples += samples.length;
        this.samplesSinceVoiced += samples.length;
      }
      this.checkReplyPause();
      if (this.speaking) {
      const firstSilenceFrame = this.silenceSamples === 0;
      if (firstSilenceFrame) { this.silenceStartedAtMs = this.now(); }
      this.speech.push(samples.slice());
      this.speechLen += samples.length;
      this.silenceSamples += samples.length;
      if (firstSilenceFrame) {
        // DUPLEX-EDGE (2026-11-11): transcribe at the first silent frame whether or not the end-of-turn check is on, so the text is ready by
        // the time the turn ends (finalize reuses it when no voice followed). It used to be skipped with the check on, which put the whole
        // transcription after the pause.
        if (this.partialInFlight) this.redecodeAtEdge = true;
        else void this.emitPartial(true);
      }
      if (this.pendingEdge !== null && this.silenceSamples >= (this.cfg.edgeSilenceS ?? EDGE_SILENCE_S) * this.cfg.sampleRate) { const text = this.pendingEdge; this.pendingEdge = null; this.sendEdge(text); }
      const endpointing = this.cfg.endpointing;
      const baseSamples = this.timing.silenceTimeoutS * this.cfg.sampleRate;
      const sentenceSamples = this.timing.sentenceCommitS * this.cfg.sampleRate;
      const reusableText = this.reusablePartial && this.reusablePartial.voicedLen === this.lastVoicedLen
        ? this.reusablePartial.text
        : null;
      const sentenceCommitReady = this.silenceSamples >= sentenceSamples && reusableText !== null && isFinishedSentence(reusableText);
      if (sentenceCommitReady) {
        void this.finalize();
      } else if (endpointing && this.silenceSamples >= baseSamples) {
        if (!this.endpointAsked) this.askEndpointer(endpointing.endpointer);
        const sentenceText = reusableText !== null && isFinishedSentence(reusableText);
        if ((this.endpointDecision === true || this.silenceSamples >= (this.timing.silenceTimeoutS + this.timing.holdS) * this.cfg.sampleRate) && (!sentenceText || sentenceCommitReady)) {
          void this.finalize();
        }
      } else if (this.silenceSamples >= baseSamples && !(reusableText !== null && isFinishedSentence(reusableText))) {
        void this.finalize();
      }
      } else if (silero) {
        this.preroll.push(samples.slice());
        this.prerollLen += samples.length;
        const cap = PREROLL_S * this.cfg.sampleRate;
        while (this.prerollLen > cap && this.preroll.length > 1) {
          this.prerollLen -= this.preroll.shift()!.length;
        }
      }
    }

    if (this.speaking && this.speechLen >= Math.min(MAX_SPEECH_SECONDS, this.cfg.maxSpeechS ?? MAX_SPEECH_SECONDS) * this.cfg.sampleRate) {
      void this.finalize();
    }
  }

  private startReplyPause(): void {
    if (this.pauseOpen || this.now() - this.playbackAt > PLAYBACK_FRESH_MS) return;
    this.unconfirmedPauses = this.unconfirmedPauses.filter((at) => this.now() - at < REPLY_PAUSE_WINDOW_MS);
    if (this.unconfirmedPauses.length >= REPLY_PAUSE_BUDGET) return;
    this.pauseOpen = true;
    this.replyPaused = true;
    this.pauseSamples = 0;
    this.samplesSinceVoiced = 0;
    this.send({ t: "reply_pause" });
  }

  // After 0.4 s of audio: voice heard within the last 0.1 s confirms the speech (the client now waits for the transcript); no
  // voice means the sound was not speech (a cough), so the reply resumes. A pause still open at 1.5 s counts as confirmed.
  private checkReplyPause(): void {
    if (!this.pauseOpen) return;
    const rate = this.cfg.sampleRate;
    if (this.pauseSamples >= REPLY_MAX_PAUSE_S * rate) {
      this.pauseOpen = false;
      return;
    }
    if (this.pauseSamples < REPLY_RESUME_S * rate) return;
    this.pauseOpen = false;
    if (this.samplesSinceVoiced <= REPLY_HANGOVER_S * rate) return;
    this.resumeReply();
  }

  // The pause turned out not to be speech: tell the client to carry on, and remember it for the budget of unconfirmed pauses.
  private resumeReply(): void {
    this.replyPaused = false;
    const now = this.now();
    this.unconfirmedPauses = this.unconfirmedPauses.filter((at) => now - at < REPLY_PAUSE_WINDOW_MS);
    this.unconfirmedPauses.push(now);
    this.send({ t: "reply_resume" });
  }

  private finishReplyPause(): void {
    this.pauseOpen = false;
    this.replyPaused = false;
    this.pauseSamples = 0;
    this.samplesSinceVoiced = 0;
  }

  private scheduleEndpointCheck(): void {
    if (this.endpointCheckScheduled || this.finalizing || this.closed) return;
    this.endpointCheckScheduled = true;
    const checkGeneration = this.endpointGeneration;
    this.timers.setTimeout(() => {
      this.endpointCheckScheduled = false;
      if (this.closed || this.finalizing || !this.speaking || !this.cfg.endpointing || checkGeneration !== this.endpointGeneration) return;
      const sentenceSamples = this.timing.sentenceCommitS * this.cfg.sampleRate;
      const reusableText = this.reusablePartial && this.reusablePartial.voicedLen === this.lastVoicedLen
        ? this.reusablePartial.text
        : null;
      const sentenceCommitReady = this.silenceSamples >= sentenceSamples && reusableText !== null && isFinishedSentence(reusableText);
      const sentenceText = reusableText !== null && isFinishedSentence(reusableText);
      const baseReached = this.silenceSamples >= this.timing.silenceTimeoutS * this.cfg.sampleRate;
      const holdReached = this.silenceSamples >= (this.timing.silenceTimeoutS + this.timing.holdS) * this.cfg.sampleRate;
      if (sentenceCommitReady || (baseReached && this.endpointDecision === true || holdReached && this.endpointDecision === false) && (!sentenceText || sentenceCommitReady)) {
        void this.finalize();
      }
    }, TIMEOUTS.endpointCheckDelayMs);
  }

  /** Client asked to flush (e.g. end of turn) - finalize whatever we
   * have. Routed through the chain so a queued frame can't race it. */
  end(): void {
    this.chain = this.chain
      .then(() => {
        if (this.closed) return;
        if (this.speaking) void this.finalize();
        // Nothing was said: answer now, so a robot that asks to end a quiet listen does not wait for a reply that never comes.
        else if (!this.finalizing) this.send({ t: "no_speech" });
      })
      .catch(() => {});
  }

  private askEndpointer(endpointer: Endpointer): void {
    this.endpointAsked = true;
    this.endpointPending = true;
    const generation = this.endpointGeneration;
    let timeoutId: ReturnType<typeof setTimeout>;
    let timedOut = false;
    const result = Promise.resolve().then(() => endpointer.isComplete(this.flatten(), this.cfg.sampleRate));
    const timeout = new Promise<boolean>((resolve) => {
      timeoutId = this.timers.setTimeout(() => { timedOut = true; resolve(true); }, TIMEOUTS.endpointerAskMs);
    });
    void Promise.race([result, timeout])
      .then((complete) => {
        if (this.closed || this.finalizing || generation !== this.endpointGeneration) return;
        this.timers.clearTimeout(timeoutId!);
        this.endpointDecision = timedOut ? true : complete;
        this.endpointPending = false;
        if (timedOut) console.info("STT endpointer timed out; finalizing at base silence");
        if (!timedOut && !complete && !this.holdSent && this.lastVoicedLen >= HOLD_MIN_SPEECH_S * this.cfg.sampleRate) {
          this.holdSent = true;
          this.send({ t: "hold" });
        }
        this.scheduleEndpointCheck();
      })
      .catch(() => {
        if (this.closed || this.finalizing || generation !== this.endpointGeneration) return;
        this.timers.clearTimeout(timeoutId!);
        console.info("STT endpointer failed; finalizing at base silence");
        this.endpointDecision = true;
        this.endpointPending = false;
        this.scheduleEndpointCheck();
      });
  }

  close(): void {
    this.closed = true;
    this.speech = [];
  }

  private emitPartial(edge = false): Promise<void> {
    if (this.partialInFlight || this.speechLen === 0) { if (!edge) this.samplesSincePartial = Math.min(this.samplesSincePartial, this.cfg.sampleRate * (this.partialsEmitted < EARLY_PARTIALS ? FIRST_PARTIAL_S : this.cfg.partialIntervalS)); return Promise.resolve(); }
    this.partialInFlight = true;
    const run = async () => {
      const capturedVoicedLen = this.lastVoicedLen;
      try {
        const text = await (this.cfg.transcribe ?? transcribeUtterance)(this.flatten(), this.cfg.sampleRate);
        if (text && isLikelySpeech(text)) {
          this.reusablePartial = { text, voicedLen: capturedVoicedLen };
          if (!this.closed && !this.finalizing) {
            if (!edge) this.send({ t: "partial", v: text });
            else if (!this.speaking || this.silenceSamples === 0) this.send({ t: "partial", v: text }); // the voice came back while it decoded
            else if (this.silenceSamples >= (this.cfg.edgeSilenceS ?? EDGE_SILENCE_S) * this.cfg.sampleRate) this.sendEdge(text);
            else this.pendingEdge = text;
          }
        }
      } catch {
        // model down: let finalize surface it; partials stay silent
      } finally {
        this.partialInFlight = false;
        this.partialPromise = null;
        if (this.redecodeAtEdge && !this.finalizing && !this.closed && this.speaking && this.silenceSamples > 0) {
          this.redecodeAtEdge = false;
          void this.emitPartial(true);
        } else {
          this.redecodeAtEdge = false;
        }
      }
    };
    this.partialPromise = run();
    return this.partialPromise;
  }

  private sendEdge(text: string): void {
    this.send({ t: "partial", v: text, edge: true, ...(this.cfg.turnEnd ? { end: this.cfg.turnEnd(text) } : {}) });
  }

  private async finalize(): Promise<void> {
    if (this.finalizing) return;
    this.finalizing = true;
    // A pending edge whose silence ran out is the final's own text: the final event follows at once, so nothing is lost by dropping it.
    this.pendingEdge = null;
    this.finalizeStartedAtMs = this.now();
    this.send({ t: "vad", speaking: false, rms: 0 });

    if (this.partialPromise) {
      try {
        await this.partialPromise;
      } catch {
        /* ignored */
      }
    }
    if (this.closed) {
      this.reset();
      return;
    }

    const minSamples = MIN_SPEECH_SAMPLES_FRAC * this.cfg.sampleRate;
    if (this.speechLen < minSamples) {
      const wasPaused = this.replyPaused;
      this.reset();
      if (wasPaused) this.resumeReply();
      this.send({ t: "no_speech" });
      return;
    }

    // Keep only the last ten seconds of voiced speech. This copy is handed
    // to the optional matcher before the transcription buffer is discarded;
    // partials never reach the callback.
    if (this.cfg.onSpeechClip && this.lastVoicedLen >= this.cfg.sampleRate && (this.cfg.shouldCaptureClip?.() ?? true)) {
      const voiced = this.flatten().subarray(0, this.lastVoicedLen);
      const clip = voiced.slice(Math.max(0, voiced.length - 10 * this.cfg.sampleRate));
      try { this.cfg.onSpeechClip(clip, this.cfg.sampleRate); } catch { /* matching must never fail transcription */ }
    }

    let text = "";
    // The line had a voice in front of the speech around it: its words are decoded from where that voice began to where it stopped, so the
    // television's sentence before it and after it is not in the transcript. Empty (nothing was understood there): the whole line, as before.
    const voiceStart = this.foreground?.startInLine() ?? null;
    const voiceEnd = this.foreground?.endInLine() ?? null;
    const spanRule = this.foreground?.startRule() ?? "off";
    // A start at a wake is exact (the request comes after it): no lead is kept and no cut is too small. The replay of 2027-01-02 showed a
    // line only 840 ms old at the wake: its cut was dropped as too small, and that much of the call over a television stayed in the words.
    const atWake = voiceStart !== null && this.foreground?.startAtWake() === true;
    let cutFrom = voiceStart === null ? 0 : atWake ? Math.floor(voiceStart) : Math.max(0, Math.floor(voiceStart - FOREGROUND_PREROLL_S * this.cfg.sampleRate));
    if (!atWake && cutFrom < FOREGROUND_MIN_CUT_S * this.cfg.sampleRate) cutFrom = 0; // too little before the voice to be worth cutting
    const cutTo = voiceStart === null ? this.speechLen : Math.min(this.speechLen, (voiceEnd ?? this.lastVoicedLen) + Math.floor(FOREGROUND_TAIL_S * this.cfg.sampleRate));
    { const ms = (n: number): number => Math.round((n * 1000) / this.cfg.sampleRate); console.info(`[stt-span] at=final rule=${spanRule} start_ms=${ms(cutFrom)} end_ms=${ms(cutTo)} line_ms=${ms(this.speechLen)} last_voiced_ms=${ms(this.lastVoicedLen)} voice_start_ms=${voiceStart === null ? "none" : ms(voiceStart)} voice_end_ms=${voiceEnd === null ? "none" : ms(voiceEnd)}`); }
    if (voiceStart !== null && cutTo - cutFrom >= MIN_SPEECH_SAMPLES_FRAC * this.cfg.sampleRate && (cutFrom > 0 || this.speechLen - cutTo >= FOREGROUND_MIN_CUT_S * this.cfg.sampleRate / 2)) {
      try { text = await (this.cfg.transcribe ?? transcribeUtterance)(this.flatten().subarray(cutFrom, cutTo), this.cfg.sampleRate); } catch { text = ""; }
      if (this.closed) { this.reset(); return; }
    }
    const rp = this.reusablePartial;
    if (text) {
      // decoded above
    } else if (rp && rp.voicedLen > 0 && rp.voicedLen === this.lastVoicedLen) {
      // No voiced audio arrived after this partial's snapshot: everything
      // since was trailing silence, which the model ignores. The partial
      // already transcribes the whole utterance, so skip a redundant
      // full re-decode.
      text = rp.text;
    } else {
      // Flattened once here and reused (a code review, 2026-09-06, found
      // the retry path below calling flatten() a SECOND time - up to a
      // 30-second, ~1.9MB buffer, redundantly copied twice): the retry's
      // own subarray() is a view into this same array, not a second copy.
      const full = this.flatten();
      try {
        text = await (this.cfg.transcribe ?? transcribeUtterance)(full, this.cfg.sampleRate);
      } catch (err) {
        this.reset();
        console.error("STT transcription failed:", err);
        if (!this.closed) this.send({ t: "error", v: voiceFailureLine("listening_engine", { minor: false, canOpenRepairs: true }) });
        return;
      }
      if (!text && this.prerollIncludedLen > 0) {
        // Retry once from the real
        // voiced onset, dropping the pre-roll that may have read as
        // dead air with nothing to transcribe.
        try {
          text = await (this.cfg.transcribe ?? transcribeUtterance)(full.subarray(this.prerollIncludedLen), this.cfg.sampleRate);
        } catch {
          // the retry failing is not itself a new error worth surfacing -
          // the first attempt's empty result already stands.
        }
      }
    }

    const wasPaused = this.replyPaused;
    this.finishReplyPause();
    // reset() zeroes the stamps, so read them first (a stamp read after it made stt_ms the epoch time, seen on the live hub 2026-11-11)
    const lastVoicedAt = this.lastVoicedAtMs, silenceStartedAt = this.silenceStartedAtMs, finalizeStartedAt = this.finalizeStartedAtMs;
    const followGapS = this.followGapS;
    const backgroundOnly = this.foreground?.backgroundOnly() === true;
    this.reset();
    if (this.closed) return;
    if (text && isLikelySpeech(text)) {
      if (followGapS !== null) this.cfg.adapt?.followedTurn(followGapS);
      this.endedVoiceAtMs = lastVoicedAt;
      const sentAt = this.now();
      this.send({ t: "timing", speech_end_to_final_ms: lastVoicedAt > 0 ? Math.max(0, sentAt - lastVoicedAt) : 0, silence_wait_ms: silenceStartedAt > 0 && finalizeStartedAt >= silenceStartedAt ? finalizeStartedAt - silenceStartedAt : 0 });
      this.send({ t: "final", v: text, ...(backgroundOnly ? { background_only: true } : {}) });
    }
    else {
      if (wasPaused) this.resumeReply();
      // A person talking over a paused reply is not "unheard": only a plain listen that got sound and no words says so.
      this.send(wasPaused ? { t: "no_speech" } : { t: "no_speech", heard_sound: true });
    }
  }

  private flatten(): Float32Array {
    const out = new Float32Array(this.speechLen);
    let off = 0;
    for (const chunk of this.speech) {
      out.set(chunk, off);
      off += chunk.length;
    }
    return out;
  }

  /** A person just woke the robot: the request that follows may come with no background speech learned yet (lib/foregroundVoice.ts). */
  wake(): void { this.chain = this.chain.then(() => { const ms = (n: number): number => Math.round((n * 1000) / this.cfg.sampleRate); console.info(`[stt-span] at=wake line_open=${this.speaking} line_ms=${ms(this.speaking ? this.speechLen : 0)}`); this.foreground?.wake(this.speaking ? this.speechLen : 0); }).catch(() => {}); }

  private reset(): void {
    this.finishReplyPause();
    this.foreground?.lineEnded();
    this.speech = [];
    this.speechLen = 0;
    this.prerollIncludedLen = 0;
    this.speaking = false;
    this.silenceSamples = 0;
    this.samplesSincePartial = 0;
    this.partialsEmitted = 0;
    this.finalizing = false;
    this.sileroVoiced = false;
    this.preroll = [];
    this.prerollLen = 0;
    this.lastVoicedLen = 0;
    this.lastVoicedAtMs = 0;
    this.silenceStartedAtMs = 0;
    this.finalizeStartedAtMs = 0;
    this.reusablePartial = null;
    this.redecodeAtEdge = false;
    this.pendingEdge = null;
    this.endpointAsked = false;
    this.endpointPending = false;
    this.endpointDecision = null;
    this.endpointGeneration++;
    this.endpointCheckScheduled = false;
    this.holdSent = false;
    this.silero?.reset();
  }
}

function computeRms(pcm: Float32Array): number {
  let sumSq = 0;
  for (let i = 0; i < pcm.length; i++) sumSq += pcm[i]! * pcm[i]!;
  return Math.sqrt(sumSq / Math.max(1, pcm.length));
}

/** Encode mono Float32 PCM as a 16-bit WAV container - used by
 * routes/stt.ts's own transcribe route (a household's uploaded WAV
 * still needs decoding TO this shape, not from it, but the route's own
 * fixture tests build synthetic WAV bytes with this), never by the
 * session's own internal transcribe calls above (which pass raw
 * Float32Array straight to lib/stt.ts). */
export function encodeWav(pcm: Float32Array, sampleRate: number): Uint8Array {
  const dataLen = pcm.length * 2;
  const buf = new ArrayBuffer(44 + dataLen);
  const view = new DataView(buf);
  const writeStr = (off: number, s: string) => {
    for (let i = 0; i < s.length; i++) view.setUint8(off + i, s.charCodeAt(i));
  };
  writeStr(0, "RIFF");
  view.setUint32(4, 36 + dataLen, true);
  writeStr(8, "WAVE");
  writeStr(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, 1, true); // mono
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true); // byte rate
  view.setUint16(32, 2, true); // block align
  view.setUint16(34, 16, true); // bits per sample
  writeStr(36, "data");
  view.setUint32(40, dataLen, true);
  let off = 44;
  for (let i = 0; i < pcm.length; i++) {
    const s = Math.max(-1, Math.min(1, pcm[i]!));
    view.setInt16(off, s < 0 ? s * 0x8000 : s * 0x7fff, true);
    off += 2;
  }
  return new Uint8Array(buf);
}

/** Decodes a 16-bit mono PCM WAV back to Float32 samples in [-1, 1] -
 * the inverse of encodeWav(), used by routes/stt.ts's transcribe route
 * to turn an uploaded WAV file into the Stack transcription route's
 * input shape. Only the one format this repo ever produces or
 * accepts (16-bit PCM, mono) - a real, named gap for a WAV in a
 * different bit depth or channel count, not silently mishandled: it
 * throws rather than guessing. */
export function decodeWav(bytes: Uint8Array): { samples: Float32Array; sampleRate: number } {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const readStr = (off: number, len: number) => String.fromCharCode(...bytes.subarray(off, off + len));
  if (readStr(0, 4) !== "RIFF" || readStr(8, 4) !== "WAVE") {
    throw new Error("not a RIFF/WAVE file");
  }
  let off = 12;
  let sampleRate = 0;
  let bitsPerSample = 0;
  let channels = 0;
  let dataOff = -1;
  let dataLen = 0;
  while (off + 8 <= bytes.length) {
    const id = readStr(off, 4);
    const size = view.getUint32(off + 4, true);
    const body = off + 8;
    if (id === "fmt ") {
      channels = view.getUint16(body + 2, true);
      sampleRate = view.getUint32(body + 4, true);
      bitsPerSample = view.getUint16(body + 14, true);
    } else if (id === "data") {
      dataOff = body;
      dataLen = size;
    }
    off = body + size + (size % 2);
  }
  if (dataOff < 0) throw new Error("no data chunk found");
  if (bitsPerSample !== 16 || channels !== 1) {
    throw new Error(`only 16-bit mono WAV is supported (got ${bitsPerSample}-bit, ${channels}ch)`);
  }
  // Streaming WAVs declare a size they have not written yet (often
  // 0xFFFFFFFF), so clamp to what is actually present and drop any odd
  // trailing byte instead of reading past the end.
  dataLen = Math.min(dataLen, bytes.length - dataOff);
  const n = Math.floor(dataLen / 2);
  const samples = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const s = view.getInt16(dataOff + i * 2, true);
    samples[i] = s < 0 ? s / 0x8000 : s / 0x7fff;
  }
  return { samples, sampleRate };
}
