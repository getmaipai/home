"use client";

// VOICE-LIVE-02 (docs/plans/hardware-tiers-2026-09-23.md section 1;
// BACKLOG.md's own row). Press the waveform and talk: this hook manages
// the live voice session behind the shipped `VoiceConversation` Element - opens the
// same real STT session dictation already uses (sttSocket.ts,
// mic-capture.ts), sends the final transcript as a real turn with
// `spoken: true` through the SAME composer send path a typed message
// uses (`runtime.thread.composer.setText()` + `.send()`, so the transcript lands in
// the thread exactly like any other message - no second message-
// creation path), and lets chatModelAdapter.ts's own already-built
// sentence-by-sentence TTS pipeline (SentenceSpeechScheduler,
// `speakReplies`) speak the reply as it streams - never a second speech
// pipeline built here. The Element's own rings read a local
// AnalyserNode level (audioLevelMeter.ts), on the mic's stream while
// listening and the scheduler's own playback bus while speaking -
// nothing computed here is sent anywhere (the owner's ruling,
// 2026-09-23).
//
// Child and teen calls retain the original `listenGeneration` loop;
// adult calls keep their socket live between turns. One effect handles
// connection setup, and a second watches `isSpeaking` (relayed
// from chatModelAdapter.ts's own onSpeakingChange, since a live
// SentenceSpeechScheduler's start/end events happen inside
// useChatRuntime, not here) and bumps the generation once a reply
// finishes speaking - the whole state machine is a value the mount
// effect reacts to, never a manually chained callback tree.
import { useScreenWakeLock } from "@/shell/useScreenWakeLock";
import { useCallMediaControls } from "@/shell/useCallMediaControls";
import { speakOneLine } from "@/lib/voice/speakOneLine";
import { useEffect, useRef, useState } from "react";
import { markVoiceInterrupted } from "@/apps/chat/voiceInterrupted";
import { decideVoiceEarlyStart } from "@/apps/chat/voiceEarlyStart";
import { msSinceWakeCue, playWakeCue } from "@/lib/voice/wakeCue";
import { playCallSound } from "@/lib/voice/callSounds";
import type { VoiceMode } from "@maipai/ui/src/elements/voice-conversation";
import { createSttSocket, type SttSocket, type SttSocketHandlers } from "@/lib/voice/sttSocket";
import { MicCaptureError, startMicCapture, type MicCaptureHandle } from "@/lib/voice/mic-capture";
import { createLevelMeter, type LevelMeter } from "@/lib/voice/audioLevelMeter";
import { SentenceSpeechScheduler } from "@/lib/sentenceSpeechScheduler";
import { api } from "@/lib/api";
import type { SpeculationIds } from "@/apps/chat/useChatVoiceTurnState";
import { SPECULATIVE_REFUSAL_CODES, type SpeculativeOutcome } from "@/lib/voice/sttContract";
import { createVoiceTrace, type VoiceTrace } from "@/lib/voice/voiceTrace";
import { browserFamily, createEchoGate, type EchoGate } from "@/lib/voice/echoGate";
import { isOwnEcho, isOwnEchoTurn, normalizeOwnEchoTranscript } from "@/lib/voice/ownEcho";
import { BARGE_IDLE, nextBargeState, type BargeEvent, type BargeState } from "@/apps/chat/voiceBargeMachine";
import { decideFinal, nextSessionState, type SessionEvent } from "@/apps/chat/voiceSessionMachine";
import { isContinuePhrase, RESUME_SILENCE_MS, usableNote, type ResumeNote } from "@/apps/chat/voiceResume";
import { BACKCHANNEL_SOUNDS } from "../../../../shared/backchannels";

export interface LiveVoiceSessionProps {
  /** HOME-12: the page's speaking signal, used when a stopped reply carries on from where it stopped. */
  onSpeakingChange?: (speaking: boolean) => void;
  /** HOME-12: speaks the unplayed sentences of a reply the person cut in on and then went quiet or said "go on". Default: a new scheduler on the shared reply refs. */
  resumeReply?: (sentences: string[]) => void;
  composer: { setText: (text: string) => void; send: () => void };
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onProblem?: (kind: "listening_lost" | "listening_engine" | "speaking_failed" | "microphone_blocked" | "microphone_insecure" | "microphone_setup" | "microphone_missing" | "microphone_busy") => void;
  /** Optional quiet timeout for wake-opened sessions; null keeps a
   * person-opened voice session active until they end it. */
  idleCloseMs?: number | null;
  turnSchedulerRef: { current: SentenceSpeechScheduler | null };
  liveVoiceActiveRef: { current: boolean };
  pendingSpeechRef: { current: boolean };
  activeTurnRef: { current: { turnId: string; heardVisibleEnd: () => number } | null };
  /** STT-SMARTTURN-01: when set, a turn may begin privately on the edge partial (the first partial after the voice stops) for the
   * conversation `getConversationId` names; the final transcript confirms it on an exact match through `pendingRef`, else it is discarded. */
  speculation?: { getConversationId: () => string | undefined; pendingRef: { current: SpeculationIds | null };
  };
  cancelRun: () => void;
  voiceBargeIn?: boolean;
  /** sttDictationAdapter.ts's own established shape: `createSttSocket`
   * (the default, real `WS /api/stt/stream`) or `createMockSttSocket`
   * with a fixture in a test - this file never knows or cares which. */
  createSocket?: (handlers: SttSocketHandlers) => SttSocket;
  /** Test-only: `startMicCapture` opens a real microphone, which a unit
   * test can't do - injectable the same way, defaulting to the real
   * implementation. */
  startCapture?: typeof startMicCapture;
  /** chatModelAdapter.ts's own onSpeakingChange, relayed through
   * useChatRuntime as real state - the only way this hook (a
   * sibling of that runtime hook) learns the live
   * scheduler's own start/end. */
  isSpeaking: boolean;
  /** A code review caught this: `isSpeaking` alone misses a reply that
   * never spoke at all (empty, or every sentence's TTS synthesis
   * failed) - onFirstAudio never fires, so the "speaking ended" call
   * arrives with `isSpeaking` already false, a same-value React update
   * that never re-runs the effect below. Bumped by useChatRuntime
   * on every "false" call regardless of the previous value - depended
   * on instead of `isSpeaking` alone so "speaking is over" is never
   * missed. */
  speakingEndedAt: number;
  /** Incremented for each scheduler fetch/body failure. */
  speechFailed?: number;
  /** Injectable retry waits keep the reconnect tests quick. */
  retryDelays?: [number, number];
  installationNotice?: boolean;
  onVoiceTiming?: (timing: { sttMs: number; firstPlaybackMs?: number; phase?: "final" | "playback"; speculative?: SpeculativeOutcome; edgePartials?: number; echoDrops?: number; bargePauseMs?: number; bargeGateBlockedMs?: number; bargeSinceReplyMs?: number; bargePaused?: boolean; bargeOutcome?: "stopped" | "resumed_noise" | "resumed_reaction" | "resumed_echo" | "none" }) => void;
  voiceTimingSocketRef?: { current: SttSocket | null };
  /** VOICE-TRACE-01: an owner's live trace for the next N utterances of this call (event names and numbers only; off when 0). */
  traceUtterances?: number;
  /** ECHO-GATE-01: test seam for the microphone gate (on speakers, Home's own reply never reaches the hub while she plays). */
  createGate?: typeof createEchoGate;
}

export const WAKE_SESSION_IDLE_CLOSE_MS = 8000;
export const BARGE_IN_ARM_DELAY_MS = 400;
export const DUPLEX_PAUSE_AFTER_MS = 150;
export const DUPLEX_FALSE_INTERRUPTION_MS = 1200;
/** VOICE-QUICK-02: a reaction while the person is still talking. It needs a real stretch of speech first (words), a pause that
 * lasted this long, and this long since the last one; it is also left out some of the time so it never sounds mechanical. */
/** Jesse, 2026-10-30: the voice must not fade or stop at the first sound (it fades into silence and any breath or room noise cut her sentences short). It plays on at full volume and
 * pauses only once the sound is clearly speech: it lasted this long, or a partial transcript has real words in it. */
export const DUPLEX_CONFIRM_MS = 700;
export const REACTION_MIN_WORDS = 8;
export const REACTION_PAUSE_MS = 400;
export const REACTION_MIN_GAP_MS = 8000;
export const REACTION_CHANCE = 0.4;
export const VOICE_PREWARM_TIMEOUT_MS = 20_000;
// rule: duplexReaction (docs/design/full-duplex-voice-2026-10-24.md)
// A reaction is one of these whole phrases, matched exactly after normalising, and nothing else: "mm-hm", "oh wow", "no way".
// Benchmarks (Full-Duplex-Bench v1.5) and shipped agents (LiveKit, Retell) treat these as "keep talking", not as a new turn. Anything
// not in the list, including every phrase with "no" or "not" except "no way", is a real interruption. The words of a reaction are
// dropped: never stored, never sent. Only the counts below are kept.
export const REACTION_PHRASES: ReadonlySet<string> = new Set([
  "m", "mm", "mhm", "mm hm", "mmhm", "mmhmm", "hm", "hmm", "uh huh", "yeah", "yep", "yes", "okay", "ok", "right", "oh", "ohh", "ah", "ooh", "aw",
  "wow", "oh wow", "whoa", "oh whoa", "no way", "i see", "oh i see", "got it", "really", "oh really", "seriously", "cool", "oh cool",
  "nice", "oh nice", "great", "awesome", "amazing", "wild", "crazy", "interesting", "true", "exactly", "sure", "haha", "ha", "lol",
  "yikes", "geez", "jeez", "oh my", "oh my god", "oh my gosh", "oh okay", "oh ok", "ah okay",
]);
/** Counts only, never text (rule 6a): how often a reaction kept Home talking and how often a real interruption stopped it. */
export const duplexCounters = { reactionResumes: 0, interruptions: 0 };

// Words that only ever react ("oh", "yeah", "nice", "wow"): up to four of them together are a reaction too ("oh yeah", "uh, nice", "yeah
// right"). Nothing that stops, refuses or asks is in this set: no "no", "not", "stop", "wait", "but", question words or names.
// rule: duplexReaction (docs/design/full-duplex-voice-2026-10-24.md) - FROZEN as of 2026-10-25: a further miss is a label for the end-of-turn
// model's backchannel class (DUPLEX-02), never another entry here.
const POSITIVE_REACTION_WORDS: ReadonlySet<string> = new Set([
  ...BACKCHANNEL_SOUNDS,
  "m", "mm", "mhm", "hm", "hmm", "uh", "yeah", "yep", "yes", "okay", "ok", "right", "oh", "ohh", "ah", "ooh", "aw", "wow", "whoa", "really",
  "seriously", "cool", "nice", "great", "awesome", "amazing", "wild", "crazy", "interesting", "true", "exactly", "sure", "haha", "ha", "lol",
  "yikes", "geez", "jeez", "my", "god", "gosh", "see", "so", "good", "fun", "funny",
]);

// A drawn-out sound ("mmm", "hmmm", "woooow", "yeahhh") is the same reaction: a run of three or more of one letter counts as one. A
// reaction word said as a question ("really?", "seriously?") is a real question: the transcript's own question mark decides, since
// the person is asking Home to confirm and carry on, not just nodding.
function isReaction(normalized: string, rawText: string): boolean {
  if (rawText.trim().endsWith("?")) return false;
  const collapsed = normalized.replace(/(\p{L})\1{2,}/gu, "$1");
  if (REACTION_PHRASES.has(collapsed)) return true;
  const words = collapsed.split(" ").filter(Boolean);
  return words.length > 0 && words.length <= 4 && words.every((word) => POSITIVE_REACTION_WORDS.has(word));
}

/** ECHO-GUARD-01: text-only matching for Home's recently spoken words. */
export { isOwnEcho };
/** Counts only (rule 6a): echoes of Home's own voice that were dropped. */
export const echoCounters = { dropped: 0 };

function normalizedTranscript(text: string): string {
  return normalizeOwnEchoTranscript(text);
}

export function useLiveVoiceSession({ composer, open, onOpenChange, onProblem, idleCloseMs = null, turnSchedulerRef, liveVoiceActiveRef, pendingSpeechRef, activeTurnRef, speculation, cancelRun, voiceBargeIn = false, onSpeakingChange, resumeReply, isSpeaking, speakingEndedAt, speechFailed = 0, retryDelays = [0, 1500], installationNotice = false, createSocket = createSttSocket, startCapture = startMicCapture, onVoiceTiming, voiceTimingSocketRef, traceUtterances = 0, createGate = createEchoGate }: LiveVoiceSessionProps) {
  const [mode, setMode] = useState<VoiceMode>("connecting");
  const [amplitude, setAmplitude] = useState(0);
  const [muted, setMuted] = useState(false);
  const [listenGeneration, setListenGeneration] = useState(0);
  const [idleActivity, setIdleActivity] = useState(0);
  const modeRef = useRef<VoiceMode>("connecting");
  const warmedVoicesRef = useRef(new Set<string>());
  const voicePrewarmStartedRef = useRef(false);
  const speakingStartedAtRef = useRef(0);
  const isSpeakingRef = useRef(isSpeaking);
  const activeSpeechRef = useRef(false);
  // VOICE-QUICK-02: reactions in the person's pauses.
  const lastPartialRef = useRef("");
  const lastReactionAtRef = useRef(0);
  const lastReactionTextRef = useRef("");
  const reactionTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const reactionEpochRef = useRef(0);
  const reactionSchedulerRef = useRef<SentenceSpeechScheduler | null>(null);
  const interruptedTurnRef = useRef<string | null>(null);
  const overlapPauseTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const falseInterruptionTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // VOICE-MACHINE-01: the pause/resume/stop decisions live in voiceBargeMachine.ts; this ref holds its state, `runBarge` runs its effects.
  const bargeRef = useRef<BargeState>(BARGE_IDLE);
  const overlapPaused = () => bargeRef.current.paused;
  const bargeStartRef = useRef<number | null>(null);
  const bargePauseStartedRef = useRef<number | null>(null);
  const bargePauseMsRef = useRef<number | undefined>(undefined);
  const bargePausedRef = useRef<boolean | undefined>(undefined);
  const bargeGateBlockedMsRef = useRef<number | undefined>(undefined);
  const bargeGatePassedRef = useRef(false);
  const bargeSinceReplyMsRef = useRef<number | undefined>(undefined);
  const replyStartedAtRef = useRef(0);
  const replyStartedPerfRef = useRef(0);
  const resetBargeMetrics = () => { bargeStartRef.current = null; bargePauseStartedRef.current = null; bargePauseMsRef.current = undefined; bargePausedRef.current = undefined; bargeGateBlockedMsRef.current = undefined; bargeGatePassedRef.current = false; bargeSinceReplyMsRef.current = undefined; runBarge({ t: "reply_ended" }); };
  const mutedRef = useRef(false);
  const duckTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // STT-SMARTTURN-01: the held run begun on the edge partial, and whether the next partial is that edge partial (the first after the voice stopped).
  const speculationRef = useRef<(SpeculationIds & { text: string }) | null>(null);
  const edgePartialPendingRef = useRef(false);
  const edgeCountRef = useRef(0);
  const discardSpeculation = () => {
    const held = speculationRef.current;
    speculationRef.current = null;
    edgePartialPendingRef.current = false;
    if (held) void api.discardTurn(held.turnId).catch(() => undefined);
  };
  // What the speculative start did on the turn in progress, for the voice timing record (counts only): `armed` until a held run
  // starts, `off` when the hub refused it, then `confirmed` or `discarded` at the final.
  const speculativeOutcomeRef = useRef<SpeculativeOutcome>("armed");
  const edgeSeenRef = useRef(false);
  // The hub said "Speculative start is off." once: no more start requests this session (each would be a refused request, and a
  // burst of them hit the turn budget: ten edge partials in two seconds gave 429s on the dev hub, 2026-11-12).
  const speculationOffRef = useRef(false);
  // One start request in flight at a time, carrying the text it was sent with; a newer edge partial with other words replaces it.
  const speculationInFlightRef = useRef<string | null>(null);
  const latestEdgeTextRef = useRef<string | null>(null);
  // Kept for the server contract; interruption speculation is disabled pending interruption-aware context, see the Fable validation review.
  const latestEdgeInterruptingRef = useRef(false);
  const refusedThisUtteranceRef = useRef(false);
  const startSpeculation = (text: string, unfinished = false, interrupting = false) => {
    if (!speculation || !text) return;
    if (speculationOffRef.current) { speculativeOutcomeRef.current = "off"; return; }
    if (refusedThisUtteranceRef.current) return;
    // Every silent reason is labelled, so a live timing record names why no held run started (2026-11-12: eight live turns all read
    // "armed" and nothing said which gate it was).
    if (text.split(/\s+/).length > 40) { speculativeOutcomeRef.current = "too_long"; return; }
    const conversationId = speculation.getConversationId();
    if (!conversationId) { speculativeOutcomeRef.current = "no_conversation"; return; }
    latestEdgeTextRef.current = text;
    latestEdgeInterruptingRef.current = interrupting;
    // A plainly unfinished fragment ("what is a", "I want to, uh") is not worth a model run; the next edge partial may be.
    if (unfinished) { if (speculativeOutcomeRef.current === "armed") speculativeOutcomeRef.current = "unfinished"; return; }
    const held = speculationRef.current;
    if (held && held.text === text) return;
    if (held) { speculationRef.current = null; void api.discardTurn(held.turnId).catch(() => undefined); }
    if (speculationInFlightRef.current !== null) return; // reconciled against latestEdgeTextRef when it lands
    speculationInFlightRef.current = text;
    const epoch = reactionEpochRef.current;
    trace("speculate", { words: text.split(/\s+/).length });
    void api.speculateTurn(text, conversationId, interrupting).then((ids) => {
      speculationInFlightRef.current = null;
      // The final already went out, a new utterance began or the session changed meanwhile (the epoch moved), or another held run
      // took the slot: a run that no longer matches anything is dropped at once. The partial handler marks speech as active for
      // every partial, the edge partial included, so that flag must not be read here: it discarded every held run in the browser
      // (found 2026-11-12 on the live hub: every spoken turn still waited the whole silence timer).
      if (epoch !== reactionEpochRef.current || speculationRef.current) { void api.discardTurn(ids.turn_id).catch(() => undefined); return; }
      speculationRef.current = { turnId: ids.turn_id, resumeToken: ids.resume_token, conversationId: ids.conversation_id, text };
      speculativeOutcomeRef.current = interrupting ? "interrupt_started" : "started";
      // A later edge partial with other words arrived while this one was in flight: it is the better guess.
      const latest = latestEdgeTextRef.current;
      if (latest !== null && latest !== text) startSpeculation(latest, false, latestEdgeInterruptingRef.current);
    }).catch((error: unknown) => {
      speculationInFlightRef.current = null;
      if (epoch !== reactionEpochRef.current) return;
      const status = typeof error === "object" && error !== null && "status" in error ? (error as { status?: unknown }).status : undefined;
      const reasonCode = typeof error === "object" && error !== null && "reasonCode" in error ? (error as { reasonCode?: unknown }).reasonCode : undefined;
      // Read only to recognise the hub's "speculative start is off" answer; it is never shown to the person.
      const message = typeof error === "object" && error !== null && "message" in error ? String((error as { message?: unknown }).message ?? "") : "";
      trace(status === 400 ? "speculate_refused" : "speculate_failed", { status: typeof status === "number" ? status : 0 });
      if (status === 400 && message.startsWith("Speculative start is off")) { speculationOffRef.current = true; speculativeOutcomeRef.current = "off"; return; }
      refusedThisUtteranceRef.current = true;
      speculativeOutcomeRef.current = status === 400 ? (typeof reasonCode === "string" && SPECULATIVE_REFUSAL_CODES.includes(reasonCode as typeof SPECULATIVE_REFUSAL_CODES[number]) ? `refused_${reasonCode}` as SpeculativeOutcome : "refused") : "request_failed";
    });
  };
  const restoreVoice = () => {
    if (duckTimerRef.current) clearTimeout(duckTimerRef.current);
    duckTimerRef.current = null;
    clearPauseDeadline();
    trace("resume", { played_ms: Math.round(turnSchedulerRef.current?.playedMs?.() ?? 0) });
    turnSchedulerRef.current?.resume();
  };
  /** PAUSE-EXIT-01: the pause's one exit when no final came in time. */
  const resolvePauseByDeadline = () => {
    pauseDeadlineRef.current = null;
    runBarge({ t: "deadline" });
  };
  const pauseWithDeadline = () => {
    if (bargeStartRef.current !== null) { bargePauseMsRef.current = Math.max(0, performance.now() - bargeStartRef.current); bargePausedRef.current = true; }
    turnSchedulerRef.current?.pause();
    clearPauseDeadline();
    pauseDeadlineRef.current = setTimeout(resolvePauseByDeadline, PAUSE_DEADLINE_MS);
  };
  // HOME-12: what a reply the person cut in on still had to say, and the quiet timer that carries it on.
  const resumeNoteRef = useRef<ResumeNote | null>(null);
  const resumeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const clearResume = () => { resumeNoteRef.current = null; if (resumeTimerRef.current) clearTimeout(resumeTimerRef.current); resumeTimerRef.current = null; };
  const resumeFromNote = () => {
    const note = usableNote(resumeNoteRef.current, Date.now());
    clearResume();
    if (!note || modeRef.current !== "listening") return;
    trace("resume_after_cut_in", { sentences: note.sentences.length });
    if (resumeReply) { resumeReply(note.sentences); return; }
    const scheduler = new SentenceSpeechScheduler();
    turnSchedulerRef.current = scheduler;
    scheduler.onFirstAudio = () => onSpeakingChange?.(true);
    scheduler.onEnded = () => onSpeakingChange?.(false);
    for (const sentence of note.sentences) scheduler.enqueueSentence(sentence);
    scheduler.finish();
  };
  const armResumeTimer = () => {
    if (resumeTimerRef.current) clearTimeout(resumeTimerRef.current);
    resumeTimerRef.current = null;
    if (!resumeNoteRef.current) return;
    resumeTimerRef.current = setTimeout(() => { resumeTimerRef.current = null; if (activeSpeechRef.current) return; resumeFromNote(); }, RESUME_SILENCE_MS);
  };
  /** The thin layer: step the pure machine, then run what it asks for. */
  const runBarge = (event: BargeEvent) => {
    const step = nextBargeState(bargeRef.current, event);
    bargeRef.current = step.state;
    for (const effect of step.effects) {
      switch (effect.k) {
        case "pause": pauseWithDeadline(); break;
        case "resume": restoreVoice(); break;
        case "stop_reply": interrupt("voice"); if (event.t === "deadline") armResumeTimer(); break;
        case "clear_duck": if (duckTimerRef.current) { clearTimeout(duckTimerRef.current); duckTimerRef.current = null; } break;
        case "clear_overlap_timer": if (overlapPauseTimerRef.current) clearTimeout(overlapPauseTimerRef.current); overlapPauseTimerRef.current = null; break;
        case "clear_false_timer": if (falseInterruptionTimerRef.current) clearTimeout(falseInterruptionTimerRef.current); falseInterruptionTimerRef.current = null; break;
        case "start_false_timer":
          falseInterruptionTimerRef.current = setTimeout(() => { falseInterruptionTimerRef.current = null; runBarge({ t: "false_interruption_elapsed" }); }, DUPLEX_FALSE_INTERRUPTION_MS);
          break;
        case "wait_for_final":
          clearPauseDeadline();
          pauseDeadlineRef.current = setTimeout(() => { pauseDeadlineRef.current = null; runBarge({ t: "final_deadline" }); }, RESUME_SILENCE_MS);
          break;
        case "hold_pause":
          clearPauseDeadline();
          pauseDeadlineRef.current = setTimeout(resolvePauseByDeadline, PAUSE_DEADLINE_MS);
          break;
        case "mark_pause_ms": if (bargeStartRef.current !== null) bargePauseMsRef.current = Math.max(0, performance.now() - bargeStartRef.current); break;
        case "count": if (effect.which === "interruption") duplexCounters.interruptions++; else duplexCounters.reactionResumes++; break;
        case "trace": trace(effect.event, effect.played ? { ...effect.extra, played_ms: Math.round(turnSchedulerRef.current?.playedMs?.() ?? 0) } : effect.extra); break;
      }
    }
  };
  const cancelReaction = () => {
    reactionEpochRef.current += 1;
    if (reactionTimerRef.current) clearTimeout(reactionTimerRef.current);
    reactionTimerRef.current = null;
    reactionSchedulerRef.current?.stop();
    reactionSchedulerRef.current = null;
  };
  const retryCountRef = useRef(0);
  const speechFailureShownRef = useRef(false);
  const lastSpeechFailedRef = useRef(speechFailed);
  mutedRef.current = muted;
  isSpeakingRef.current = isSpeaking;
  const setCurrentMode = (next: VoiceMode) => { if (modeRef.current !== next) traceRef.current?.note("mode", { mode: next }); modeRef.current = next; setMode(next); };
  const isReplySpeaking = () => modeRef.current === "speaking" || isSpeakingRef.current;
  // VOICE-MACHINE-02: mode changes, reconnect retries and idle close are decided by voiceSessionMachine; these run what it asks for.
  const stepSession = (event: SessionEvent, terminal = false) => {
    const step = nextSessionState({ open: true, mode: modeRef.current, retries: retryCountRef.current, terminal }, event, { bargeIn: voiceBargeIn, idleCloseMs });
    retryCountRef.current = step.state.retries;
    return step;
  };
  const runSession = (event: SessionEvent, on: { terminal?: boolean; relisten?: () => void; retry?: (attempt: number) => void } = {}) => {
    const step = stepSession(event, on.terminal);
    // The speaking effect traces its own mode line, so it sets the mode without a second one.
    if (event.t === "speaking_started" || event.t === "speaking_ended") { modeRef.current = step.state.mode; setMode(step.state.mode); }
    else setCurrentMode(step.state.mode);
    for (const effect of step.effects) {
      switch (effect.k) {
        case "relisten": if (on.relisten) on.relisten(); else setListenGeneration((value) => value + 1); break;
        case "retry": on.retry?.(effect.attempt); break;
        case "problem": if (!(effect.kind === "listening_engine" && installationNotice)) onProblem?.(effect.kind); break;
        case "play_closed_cue": playWakeCue("closed"); break;
      }
    }
    if (!step.state.open) onOpenChange(false);
  };
  // VOICE-TRACE-01: the owner's live trace (names and numbers, never words), one timeline per utterance, posted to the hub.
  const traceRef = useRef<VoiceTrace | null>(null);
  const trace = (event: Parameters<VoiceTrace["note"]>[0], extra?: Record<string, unknown>) => traceRef.current?.note(event, extra);
  // The grant's reason and the pool size, reported on the next timing message so the record itself says why no clip could play.
  // ECHO-GATE-01 (Jesse uses laptop speakers): while Home plays, only microphone frames clearly louder than her own echo reach the hub.
  const echoGateRef = useRef<EchoGate | null>(null);
  if (!echoGateRef.current) echoGateRef.current = createGate();
  // A blocked frame is replaced by silence of the same length, never dropped: the hub's silence timer, edge marking and final run on
  // the frames it receives, and a gap with no frames left an utterance open for 25 s on the live hub (2026-11-13: the reply stayed
  // paused with no final to resolve it).
  const silentFrames = new Map<number, Float32Array>();
  const silentFrame = (length: number) => { let frame = silentFrames.get(length); if (!frame) { frame = new Float32Array(length); silentFrames.set(length, frame); } return frame; };
  // PAUSE-EXIT-01: a pause always has a deadline. At it, wordless noise resumes; words with the sound still going are a cut-in; words with
  // the sound already over wait for the final verdict, and two quiet seconds without one resume the reply.
  const PAUSE_DEADLINE_MS = 1500;
  const pauseDeadlineRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastInterruptAtRef = useRef(0);
  const clearPauseDeadline = () => { if (pauseDeadlineRef.current) clearTimeout(pauseDeadlineRef.current); pauseDeadlineRef.current = null; };
  // ECHO-GUARD-01: Home's own reply, heard back through the microphone, must not pause or stop her, start a held run, or become a turn.
  // Seen in a traced run (2026-11-12): 372 ms into a reply the hub heard the reply itself, a two-word partial of Home's words paused her
  // (the "blip"), the echo's final cancelled the turn and went out as the next question, and the next reply did the same.
  const lastSpeakingEndedAtRef = useRef(0);
  const echoDropsRef = useRef(0);
  const lastHomeSpokeAtRef = useRef(-1);
  const lastAcceptedCutInAtRef = useRef(-1);
  const speechStartedAtRef = useRef(-1);
  const ECHO_TAIL_MS = 1500;
  const homeVoiceWords = () => {
    const scheduler = turnSchedulerRef.current;
    const replyWords = scheduler && typeof scheduler.recentlySpokenWords === "function" && (isReplySpeaking() || Date.now() - lastSpeakingEndedAtRef.current <= ECHO_TAIL_MS) ? scheduler.recentlySpokenWords() : [];
    if (replyWords.length) lastHomeSpokeAtRef.current = Date.now();
    return replyWords;
  };
  const isOwnVoice = (text: string) => { const spoken = homeVoiceWords(); return spoken.length > 0 && isOwnEcho(text, spoken); };
  const traceSessionStart = (handle: MicCaptureHandle | null) => {
    // Playback goes through the page's one shared AudioContext (playbackContext.ts), the same page as the capture, so Chrome's echo
    // cancellation has its reference; `same_page` records that fact beside the browser family.
    trace("session_open", { bargein: voiceBargeIn, trace_left: traceRef.current?.utterancesLeft ?? 0, browser: typeof navigator === "undefined" ? "other" : browserFamily(navigator.userAgent), same_page: true });
    const s = handle?.settings;
    if (s) trace("mic_settings", { aec: s.echoCancellation ?? "unknown", ns: s.noiseSuppression ?? "unknown", agc: s.autoGainControl ?? "unknown", rate: s.sampleRate ?? 0, channels: s.channelCount ?? 0 });
    try {
      const context = turnSchedulerRef.current ? undefined : undefined;
      void context;
      if (typeof navigator !== "undefined" && navigator.mediaDevices?.enumerateDevices) {
        void navigator.mediaDevices.enumerateDevices().then((devices) => {
          const outputs = devices.filter((d) => d.kind === "audiooutput");
          const inputs = devices.filter((d) => d.kind === "audioinput");
          // Device labels are never recorded: only how many and whether any label names headphones or a headset.
          const headset = outputs.some((d) => /head|ear|airpod|buds/i.test(d.label)) || inputs.some((d) => /head|ear|airpod|buds/i.test(d.label));
          trace("output", { outputs: outputs.length, inputs: inputs.length, headset_named: headset, sink_api: typeof (HTMLMediaElement.prototype as { setSinkId?: unknown }).setSinkId === "function" });
        }).catch(() => undefined);
      }
    } catch { /* diagnostics only */ }
  };
  const interrupt = (reason: "voice" | "tap") => {
    clearPauseDeadline();
    lastInterruptAtRef.current = Date.now();
    if (overlapPauseTimerRef.current) clearTimeout(overlapPauseTimerRef.current);
    if (falseInterruptionTimerRef.current) clearTimeout(falseInterruptionTimerRef.current);
    overlapPauseTimerRef.current = null;
    falseInterruptionTimerRef.current = null;
    runBarge({ t: "interrupted" });
    const active = activeTurnRef.current;
    if (reason === "voice" && active) markVoiceInterrupted(active.turnId);
    if (active && interruptedTurnRef.current !== active.turnId) {
      interruptedTurnRef.current = active.turnId;
      const scheduler = turnSchedulerRef.current;
      const heard = scheduler && typeof scheduler.heardVisibleEndFine === "function" ? scheduler.heardVisibleEndFine() : active.heardVisibleEnd();
      void api.cancelTurn(active.turnId, heard).catch(() => {});
    }
    const wasSpeaking = isReplySpeaking();
    turnSchedulerRef.current?.stop();
    // HOME-12: a cut-in on a reply that was being spoken keeps the sentences not yet played, so the reply can carry on.
    const left = reason === "voice" && wasSpeaking ? turnSchedulerRef.current?.unplayedSentences?.() ?? [] : [];
    resumeNoteRef.current = left.length > 0 ? { sentences: left, stoppedAt: Date.now(), complete: turnSchedulerRef.current?.replyComplete?.() ?? true } : null;
    cancelRun();
    runSession({ t: "interrupt" });
    setAmplitude(0);
  };

  // Reset all local display state the moment the overlay opens, so a
  // second call never shows the previous one's mode.
  // VOICE-SOUNDS-01: a bright sound when the call starts, a soft different one when it ends; a wake cue that just played stands in for either.
  const wasOpenRef = useRef(false);
  useEffect(() => {
    if (open === wasOpenRef.current) return;
    wasOpenRef.current = open;
    if (msSinceWakeCue() > 3000) playCallSound(open ? "start" : "end");
  }, [open]);

  useEffect(() => {
    if (!open) return;
    setCurrentMode("connecting");
    setAmplitude(0);
    setListenGeneration(0);
    // VOICE-PREWARM-01: put this person's prompt prefix back in the engine's cache before they speak. Best effort.
    void api.prewarmTurn().catch(() => undefined);
  }, [open]);

  useEffect(() => {
    if (!open) {
      speechFailureShownRef.current = false;
      lastSpeechFailedRef.current = speechFailed;
      retryCountRef.current = 0;
      return;
    }
    if (speechFailed > lastSpeechFailedRef.current) {
      lastSpeechFailedRef.current = speechFailed;
      if (!speechFailureShownRef.current) {
        speechFailureShownRef.current = true;
        onProblem?.("speaking_failed");
      }
    }
  }, [open, speechFailed, onProblem]);

  // Listens once per `listenGeneration` - (re)connects the STT socket,
  // starts the mic, and on a real "final" transcript sends the turn.
  // Cleanup here is what mic-capture.ts's own `stop()` and the socket's
  // own `close()` are for: it runs both on a real teardown (the overlay
  // closing) and between generations (the previous session's own
  // handlers must never fire again once a new one starts).
  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    let micHandle: MicCaptureHandle | null = null;
    let levelMeter: LevelMeter | null = null;
    // A polling interval, not requestAnimationFrame: this value only
    // ever feeds a slow-changing ring, never a paint-synced animation,
    // and rAF's own real-browser 60Hz throttle doesn't exist the same
    // way in every test environment - a tight, un-throttled recursive
    // rAF loop was found starving happy-dom's own event loop in a test,
    // silently blocking the mock socket's own setTimeout-based fixture
    // delivery forever.
    let levelTimer: ReturnType<typeof setInterval> | undefined;
    let retryTimer: ReturnType<typeof setTimeout> | undefined;
    let connectionFailureHandled = false;
    let terminalServerError = false;
    let sttMsForNextTurn: number | null = null;
    if (modeRef.current === "listening" || modeRef.current === "connecting") setCurrentMode("connecting");
    // Full-duplex: while a reply plays, report how much has played every 250 ms so the server knows to pause it on the first voiced frame.
    let playedTimer: ReturnType<typeof setInterval> | undefined;
    const socket = createSocket({
      onMessage(message) {
        if (cancelled) return;
        // DICT-01 (found live, 2026-09-23): the real wire contract uses
        // short keys, `t` and `v`, never `type`/`text` - this file's own
        // first draft was written against the same wrong guessed shape
        // dictation's own bug was, caught here before ever shipping
        // rather than live.
        switch (message.t) {
          case "ready":
            stepSession({ t: "ready" }); // the reconnect count starts over; the mode moves when the microphone opens
            if (traceUtterances > 0 && !traceRef.current) traceRef.current = createVoiceTrace(traceUtterances);
            if (voiceBargeIn && !playedTimer) {
              playedTimer = setInterval(() => {
                const scheduler = turnSchedulerRef.current;
                if (scheduler && isReplySpeaking()) socket.sendPlayed?.(activeTurnRef.current?.turnId ?? "reply", scheduler.playedMs());
              }, 250);
            }
            const openMicrophone = () => {
              if (cancelled || !(voiceBargeIn || (!isSpeakingRef.current && modeRef.current !== "thinking" && modeRef.current !== "speaking"))) return;
              runSession({ t: "ready" });
              void startCapture({
              onFrame: (frame) => {
                if (mutedRef.current) return;
                // ECHO-GATE-01: while she plays, her own echo is dropped here; a voice well above it passes (a cut-in).
                const playing = isReplySpeaking();
                const gate = echoGateRef.current;
                const playbackLevel = turnSchedulerRef.current?.readLevel() ?? 0;
                const passed = gate?.pass(frame, playing, undefined, playbackLevel) !== false;
                const loud = playing && (gate?.acceptsPersonLoudness ? gate.acceptsPersonLoudness(frame, playbackLevel) : gate?.isLoud(frame, playbackLevel)) === true;
                if (loud) {
                  if (bargeStartRef.current === null) {
                    bargeStartRef.current = performance.now();
                    bargeSinceReplyMsRef.current = Math.max(0, performance.now() - replyStartedPerfRef.current);
                  }
                }
                if (loud && !bargeGatePassedRef.current) {
                  if (passed) bargeGatePassedRef.current = true;
                  else if (gate?.lastFrameBlocked()) bargeGateBlockedMsRef.current = (bargeGateBlockedMsRef.current ?? 0) + frame.length / 16;
                }
                socket.sendAudio(passed ? frame : silentFrame(frame.length));
              },
              onSource: (context, source) => {
                levelMeter?.stop();
                levelMeter = createLevelMeter(context, source);
                clearInterval(levelTimer);
                levelTimer = setInterval(() => setAmplitude(levelMeter?.read() ?? 0), 60);
              },
              })
              .then((handle) => {
                if (cancelled) {
                  handle.stop();
                  return;
                }
                micHandle = handle;
                traceSessionStart(handle);
              })
              .catch((error: unknown) => {
                if (!cancelled) {
                  const kind = error instanceof MicCaptureError ? error.kind : "setup";
                  runSession({ t: "mic_failed", kind: kind === "denied" ? "microphone_blocked" : kind === "insecure" ? "microphone_insecure" : kind === "not_found" ? "microphone_missing" : kind === "in_use" ? "microphone_busy" : "microphone_setup" });
                }
              });
            };
            // Best-effort selected-voice warm-up before the mic opens. The bounded wait avoids holding readiness forever.
            void (async () => {
              try {
                if (voicePrewarmStartedRef.current) { openMicrophone(); return; }
                voicePrewarmStartedRef.current = true;
                const { voice } = await api.activeChatVoice();
                if (voice && !warmedVoicesRef.current.has(voice)) {
                  warmedVoicesRef.current.add(voice);
                  const warming = api.prewarmSpeech(voice).then(async (response) => { await response.body?.cancel().catch(() => undefined); });
                  await Promise.race([warming, new Promise<void>((resolve) => setTimeout(resolve, VOICE_PREWARM_TIMEOUT_MS))]);
                }
              } catch { /* readiness proceeds even when speech warm-up fails */ }
              openMicrophone();
            })();
            break;
          case "reply_pause":
            // The server heard the first voiced frame while a reply plays. That is too early to stop her: a breath or room noise would cut her
            // sentence short. The voice session decides from how long the sound lasts and from the words in the partial transcript.
            trace("reply_pause");
            break;
          case "reply_resume":
            // The sound was not speech: carry on from the same spot.
            runBarge({ t: "hub_resume" });
            break;
          case "timing":
            sttMsForNextTurn = message.speech_end_to_final_ms;
            trace("timing", { stt_ms: message.speech_end_to_final_ms, silence_ms: message.silence_wait_ms });
            break;
          case "partial":
            // STT-SMARTTURN-01: the edge partial (the hub marks the one it transcribed at its first silent frame with `edge: true`; the
            // `vad speaking: false` event only comes at finalize, after it) may begin a held run. The armed flag stays for a partial
            // that follows a vad-false from an older hub.
            trace("edge" in message && message.edge === true ? "edge" : "partial", { words: message.v.trim().split(/\s+/).filter(Boolean).length, mode: modeRef.current, speaking: isReplySpeaking(), ...("end" in message && message.end ? { unfinished: message.end.unfinished } : {}) });
            if ("edge" in message && message.edge === true) { edgeSeenRef.current = true; edgeCountRef.current += 1; }
            if (("edge" in message && message.edge === true) || (edgePartialPendingRef.current && !activeSpeechRef.current)) {
              const edgeText = message.v.trim();
              if (isOwnVoice(edgeText)) { trace("echo_partial", { words: edgeText.split(/\s+/).length, edge: true }); if (speculativeOutcomeRef.current === "armed") speculativeOutcomeRef.current = "echo"; }
              else if (isReaction(normalizedTranscript(edgeText), edgeText)) { /* reactions resume the reply; they do not start a held answer */ }
              else {
                const decision = decideVoiceEarlyStart({ mode: modeRef.current, muted: mutedRef.current, overlapPaused: overlapPaused(), replySpeaking: isReplySpeaking() });
                if (decision.allow) startSpeculation(edgeText, "end" in message && message.end?.unfinished === true, false);
                else if (speculativeOutcomeRef.current === "armed") speculativeOutcomeRef.current = decision.blocker;
              }
            }
            edgePartialPendingRef.current = false;
            activeSpeechRef.current = true;
            lastPartialRef.current = message.v;
            setIdleActivity((value) => value + 1);
            if (voiceBargeIn && !mutedRef.current && isReplySpeaking() && Date.now() - speakingStartedAtRef.current >= BARGE_IN_ARM_DELAY_MS) {
              // A partial is only a guess at what is being said, so it never cancels the reply (a cancel cannot be undone, and a wrong guess
              // from background TV or a cough left Home silent). The reply stays paused; the final transcript decides. Real-looking
              // words just stop the pause from timing out into a resume.
              const heard = normalizedTranscript(message.v);
              const ownVoice = Boolean(heard) && isOwnVoice(message.v);
              if (ownVoice) trace("echo_partial", { words: heard.split(" ").length });
              // A stop word she has just said herself ("he had to wait") is not a reason to pause her: the microphone hears her own words back.
              const stopMatch = /\b(?:stop|wait|hold|pause|quiet|enough|shush|shh|nope|hang|no)\b/.exec(heard);
              const stopWord = stopMatch !== null && !homeVoiceWords().includes(stopMatch[0]);
              runBarge({ t: "partial", heard: Boolean(heard), heardWords: heard ? heard.split(" ").length : 0, reaction: Boolean(heard) && isReaction(heard, message.v), ownVoice, stopWord });
            }
            // Not shown: a partial can revise itself several times a
            // second (interim ASR hypotheses) - the listening ring's
            // own movement (the level meter) is already the "it's
            // hearing you" signal while this is live.
            break;
          case "vad":
            trace(message.speaking ? "vad_on" : "vad_off", { mode: modeRef.current, speaking: isReplySpeaking() });
            if (message.speaking) {
              if (!activeSpeechRef.current) speechStartedAtRef.current = Date.now();
              refusedThisUtteranceRef.current = false; latestEdgeTextRef.current = null;
              cancelReaction();
              discardSpeculation(); // STT-SMARTTURN-01: a new utterance means the held run's words were not the final ones
              activeSpeechRef.current = true;
              setIdleActivity((value) => value + 1);
              // ECHO-GUARD-01 (2026-11-12): a sound with no words never pauses her any more. The pause that fired 850 ms into any sound while
              // she spoke was the "blip" the owner heard: the microphone hears her own reply, that sound lasts as long as the reply, and
              // the pause came before any transcript could say whose voice it was. Her words in a partial (two real words that are not
              // her own) pause her; the final decides the rest (Jesse, 2026-10-30: she pauses only once the sound is clearly speech).
              if (resumeTimerRef.current) { clearTimeout(resumeTimerRef.current); resumeTimerRef.current = null; }
              runBarge({ t: "sound_start", live: voiceBargeIn && !mutedRef.current && isReplySpeaking() });
            } else {
              activeSpeechRef.current = false;
              edgePartialPendingRef.current = true; // STT-SMARTTURN-01: the next partial is the edge partial
              // VOICE-QUICK-02: a pause in the middle of what the person is saying may get a short, fitting reaction from the small model.
              const said = lastPartialRef.current.trim();
              if (open && !mutedRef.current && modeRef.current === "listening" && !isReplySpeaking() && said.split(/\s+/).length >= REACTION_MIN_WORDS
                && Date.now() - lastReactionAtRef.current >= REACTION_MIN_GAP_MS && Math.random() < REACTION_CHANCE) {
                cancelReaction();
                const epoch = reactionEpochRef.current;
                reactionTimerRef.current = setTimeout(() => {
                  reactionTimerRef.current = null;
                  if (activeSpeechRef.current) return;
                  void api.reactTurn(said).then(({ text }) => {
                    if (!text || epoch !== reactionEpochRef.current || activeSpeechRef.current || modeRef.current !== "listening") return;
                    lastReactionAtRef.current = Date.now();
                    lastReactionTextRef.current = text;
                    const reaction = new SentenceSpeechScheduler();
                    reactionSchedulerRef.current = reaction;
                    reaction.enqueueSentence(text);
                  }).catch(() => undefined);
                }, REACTION_PAUSE_MS);
              }
              runBarge({ t: "sound_end" });
              if (resumeNoteRef.current && modeRef.current === "listening") armResumeTimer();
            }
            break;
          case "final": {
            if (duckTimerRef.current) { clearTimeout(duckTimerRef.current); duckTimerRef.current = null; }
            cancelReaction();
            lastPartialRef.current = "";
            activeSpeechRef.current = false;
            setIdleActivity((value) => value + 1);
            const text = message.v.trim();
            const normalized = normalizedTranscript(text);
            const nowMs = Date.now();
            const spokenWords = homeVoiceWords();
            const echoTurn = isOwnEchoTurn({ transcript: text, spoken: spokenWords.join(" "), speechStartMs: speechStartedAtRef.current, lastSpokeMs: lastHomeSpokeAtRef.current, nowMs, followedAcceptedCutIn: lastAcceptedCutInAtRef.current > lastHomeSpokeAtRef.current });
            trace("final", { words: text.split(/\s+/).filter(Boolean).length, stripped: text.length !== message.v.trim().length, mode: modeRef.current, speaking: isReplySpeaking() });
            // VOICE-MACHINE-01: voiceSessionMachine.decideFinal picks the route; the branches below only run its effects.
            const ownReactionEcho = Boolean(normalized && lastReactionTextRef.current && Date.now() - lastReactionAtRef.current < 4000 && normalized === normalizedTranscript(lastReactionTextRef.current));
            const decision = decideFinal({
              text, normalized, reaction: Boolean(normalized) && isReaction(normalized, text), continuePhrase: isContinuePhrase(text), ownReactionEcho,
              ownEcho: Boolean(normalized) && (isOwnEcho(text, spokenWords) || echoTurn.drop), hasResumeNote: Boolean(resumeNoteRef.current), resumeComplete: resumeNoteRef.current?.complete,
              mode: modeRef.current, bargeIn: voiceBargeIn, replySpeaking: isReplySpeaking(), muted: mutedRef.current, paused: bargeRef.current.paused,
            });
            // VOICE-QUICK-02: the microphone can hear Home's own reaction. A transcript that is just that reaction, right after it played, is her voice, not the person's.
            if (decision.kind === "drop_own_reaction") { lastReactionTextRef.current = ""; break; }
            // ECHO-GUARD-01: a final that is Home's own voice, while she speaks or just after, is dropped: she carries on, nothing is sent.
            if (decision.kind === "drop_echo") {
              echoCounters.dropped++; echoDropsRef.current += 1;
              trace("echo_final", { words: normalized.split(" ").length });
              runBarge({ t: "final_echo" });
              traceRef.current?.endUtterance();
              discardSpeculation();
              if (speculativeOutcomeRef.current === "armed" || speculativeOutcomeRef.current === "echo") speculativeOutcomeRef.current = "armed";
              break;
            }
            // HOME-12: she was cut in on and stopped. Quiet, a bare reaction or "go on" carries her on from the sentence she stopped in; anything else is a new turn.
            if (decision.kind === "resume_note") {
              speechStartedAtRef.current = -1;
              resumeFromNote();
              traceRef.current?.endUtterance();
              discardSpeculation();
              break;
            }
            clearResume();
            if (decision.markCutIn) lastAcceptedCutInAtRef.current = nowMs;
            speechStartedAtRef.current = -1;
            if (decision.kind === "reaction_carry_on") {
              // Only noise or a bare reaction: carry on speaking.
              runBarge({ t: "final_reaction", words: decision.words });
              if (speculationRef.current) { discardSpeculation(); speculativeOutcomeRef.current = "discarded"; }
              break;
            }
            if (decision.kind === "send" && decision.stopForWords > 0) runBarge({ t: "final_words", words: decision.stopForWords });
            else if (decision.kind === "send" && decision.interruptThinking) {
              trace("interrupt", { words: normalized.split(" ").length, thinking: true });
              interrupt("voice");
            }
            if (!voiceBargeIn) {
              micHandle?.stop();
              micHandle = null;
              levelMeter?.stop();
              levelMeter = null;
              clearInterval(levelTimer);
              setAmplitude(0);
            }
            if (!text) {
              // Nothing usable - listen again rather than send an empty
              // turn.
              if (!voiceBargeIn) setListenGeneration((g) => g + 1);
              break;
            }
            runSession({ t: "final_sent" });
            const sttMs = sttMsForNextTurn;
            sttMsForNextTurn = null;
            // STT-SMARTTURN-01: an exact trimmed match confirms the held run through this one send; anything else discards it first.
            let speculative: SpeculativeOutcome = speculativeOutcomeRef.current;
            if (speculation) {
              const held = speculationRef.current;
              speculationRef.current = null;
              edgePartialPendingRef.current = false;
              if (held && held.text === text) { speculation.pendingRef.current = { turnId: held.turnId, resumeToken: held.resumeToken, conversationId: held.conversationId }; speculative = "confirmed"; trace("confirm"); }
              else if (held) { void api.discardTurn(held.turnId).catch(() => undefined); speculative = "discarded"; trace("discard", { at_final: true }); }
              else if (speculative === "started") speculative = "discarded";
              else if (speculationInFlightRef.current !== null) speculative = "late_start";
              else if (speculative === "armed" && !edgeSeenRef.current) speculative = "no_edge";
            }
            edgeSeenRef.current = false;
            speculativeOutcomeRef.current = speculationOffRef.current ? "off" : "armed";
            latestEdgeTextRef.current = null;
            refusedThisUtteranceRef.current = false;
            const edgePartials = edgeCountRef.current; edgeCountRef.current = 0;
            const echoDrops = echoDropsRef.current; echoDropsRef.current = 0;
            if (bargeStartRef.current !== null && overlapPaused() && bargePauseMsRef.current === undefined) { bargePauseMsRef.current = Math.max(0, performance.now() - bargeStartRef.current); bargePausedRef.current = true; }
            trace("turn_send", { words: text.split(/\s+/).filter(Boolean).length, speculative, edges: edgePartials, echo_drops: echoDrops });
            traceRef.current?.endUtterance();
            const bargeFields = bargeStartRef.current !== null ? { ...(bargePauseMsRef.current !== undefined && bargePauseMsRef.current <= 60_000 ? { bargePauseMs: bargePauseMsRef.current } : {}), ...(bargeGateBlockedMsRef.current !== undefined && bargeGateBlockedMsRef.current <= 60_000 ? { bargeGateBlockedMs: bargeGateBlockedMsRef.current } : {}), ...(bargeSinceReplyMsRef.current !== undefined && bargeSinceReplyMsRef.current <= 60_000 ? { bargeSinceReplyMs: bargeSinceReplyMsRef.current } : {}), bargePaused: bargePausedRef.current ?? false, bargeOutcome: bargeRef.current.outcome } : {};
            if (bargeStartRef.current !== null && [bargePauseMsRef.current, bargeGateBlockedMsRef.current, bargeSinceReplyMsRef.current].some((value) => value !== undefined && value > 60_000)) trace("barge_metric_out_of_range");
            onVoiceTiming?.({ sttMs: sttMs !== null && Number.isFinite(sttMs) && sttMs >= 0 ? sttMs : 0, phase: "final", ...(speculation ? { speculative } : {}), edgePartials, echoDrops, ...bargeFields });
            resetBargeMetrics();
            pendingSpeechRef.current = true;
            composer.setText(text);
            void Promise.resolve(composer.send());
            break;
          }
          case "no_speech":
            trace("no_speech");
            // FEEL-1: the hub heard sound but no words and sent one short line to say; it never arrives while a reply is speaking.
            // The microphone stays closed while the line plays (it would hear her own voice); listening reopens when it ends.
            const unheardLine = "line" in message && typeof message.line === "string" && message.line && !isReplySpeaking() ? message.line : null;
            activeSpeechRef.current = false;
            micHandle?.stop();
            micHandle = null;
            levelMeter?.stop();
            levelMeter = null;
            clearInterval(levelTimer);
            setAmplitude(0);
            runSession({ t: "no_speech" }, { relisten: () => {
              if (unheardLine) void speakOneLine(unheardLine).then(() => { if (!cancelled) setListenGeneration((g) => g + 1); });
              else setListenGeneration((g) => g + 1);
            } });
            break;
          // A real server-side STT failure (the spec's own `{ t: "error",
          // v: string }`) - distinct from a dropped socket (onError
          // below): the session is still connected, but nothing further
          // will transcribe correctly, so this ends the call the same
          // way a connection-level failure does rather than looping on a
          // broken session.
          case "error":
            terminalServerError = true;
            micHandle?.stop();
            levelMeter?.stop();
            clearInterval(levelTimer);
            runSession({ t: "server_error" });
            break;
        }
      },
      onError() {
        if (cancelled || connectionFailureHandled || terminalServerError) return;
        connectionFailureHandled = true;
        micHandle?.stop();
        levelMeter?.stop();
        clearInterval(levelTimer);
        runSession({ t: "connection_error" }, { retry: (attempt) => { retryTimer = setTimeout(() => { if (!cancelled) setListenGeneration((generation) => generation + 1); }, retryDelays[attempt]); } });
      },
    });
    if (voiceTimingSocketRef) voiceTimingSocketRef.current = socket;

    return () => {
      cancelled = true;
      if (overlapPauseTimerRef.current) clearTimeout(overlapPauseTimerRef.current);
      if (falseInterruptionTimerRef.current) clearTimeout(falseInterruptionTimerRef.current);
      clearTimeout(retryTimer);
      clearInterval(levelTimer);
      if (playedTimer) clearInterval(playedTimer);
      micHandle?.stop();
      levelMeter?.stop();
      socket.close();
      if (voiceTimingSocketRef?.current === socket) voiceTimingSocketRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- aui/onOpenChange/pendingSpeechRef are stable refs/client accessors; listenGeneration is the deliberate re-run trigger.
  }, [open, listenGeneration]);

  // The speaking half of the loop: chatModelAdapter.ts's own scheduler
  // fires this through useChatRuntime's state. Its own onEnded also
  // fires when NOTHING was ever scheduled at all (an empty reply, or
  // every sentence's synthesis failed) - checked against "thinking" too,
  // not only "speaking", so that case still resumes listening instead of
  // leaving the session stuck.
  useEffect(() => {
    if (!open) return;
    // VOICE-TRACE-01: the current reply's audio events ride on the same trace; the scheduler is the one the adapter made for this reply.
    const scheduler = turnSchedulerRef.current;
    if (scheduler && traceRef.current && !scheduler.onTrace) scheduler.onTrace = (event, extra) => trace(event, extra);
    trace("mode", { mode: isSpeaking ? "speaking" : modeRef.current, speaking: isSpeaking });
    if (isSpeaking) {
      clearResume();
      const wasSpeaking = modeRef.current === "speaking";
      if (!wasSpeaking) { echoGateRef.current?.replyStarted(); replyStartedAtRef.current = performance.now(); replyStartedPerfRef.current = replyStartedAtRef.current; }
      if (!wasSpeaking) speakingStartedAtRef.current = Date.now();
      runSession({ t: "speaking_started" });
      const timer = setInterval(() => setAmplitude(turnSchedulerRef.current?.readLevel() ?? 0), 60);
      return () => clearInterval(timer);
    }
    lastSpeakingEndedAtRef.current = Date.now();
    resetBargeMetrics();
    // The reply ended: what the microphone heard of it, as numbers (the echo's level over the room's silence, frames dropped and passed).
    if (echoGateRef.current && traceRef.current) { const report = echoGateRef.current.report(); trace("mic_echo", { ratio_db: report.ratio_db ?? -1, echo_rms: report.echo_rms ?? 0, silence_rms: report.silence_rms ?? 0, coupling: report.coupling ?? -1, threshold_rms: report.threshold_rms ?? 0 }); trace("mic_gate", { blocked: report.blocked, passed: report.passed }); }
    if (modeRef.current === "speaking" || modeRef.current === "thinking") setAmplitude(0);
    runSession({ t: "speaking_ended" });
    return undefined;
    // eslint-disable-next-line react-hooks/exhaustive-deps -- runSession/resetBargeMetrics read refs; this runs on a speaking change only.
  }, [isSpeaking, speakingEndedAt, open, turnSchedulerRef, voiceBargeIn]);

  useEffect(() => {
    if (!open || mode !== "listening" || activeSpeechRef.current || typeof idleCloseMs !== "number") return;
    // Read the speech flag again when the timer fires: a stalled event loop can run this callback before React has
    // re-rendered from the speech message that set it, which closed a call whose person was already talking.
    const timer = setTimeout(() => { runSession({ t: "idle_elapsed", speech: activeSpeechRef.current }); }, idleCloseMs);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- runSession reads refs; a new one each render must not re-arm the quiet timer.
  }, [open, mode, idleCloseMs, idleActivity, onOpenChange]);

  // Arms/disarms the "this send speaks" flag chatModelAdapter.ts reads
  // (speakReplies) for the whole time the overlay is open, and tears
  // down anything still running the moment it closes (End the call, or
  // an unmount) - a stop from here must be immediate, the same
  // guarantee VOICE-01's future barge-in will build on.
  useEffect(() => {
    liveVoiceActiveRef.current = open;
    if (!open) { clearPauseDeadline(); clearResume(); turnSchedulerRef.current?.stop(); cancelReaction(); discardSpeculation(); traceRef.current?.close(); traceRef.current = null; }
    return () => {
      liveVoiceActiveRef.current = false;
    };
  }, [open, liveVoiceActiveRef, turnSchedulerRef]);

  const toggleMute = () => setMuted((value) => !value);
  const end = () => onOpenChange(false);
  useScreenWakeLock(open);
  useCallMediaControls(open, muted, toggleMute, end);

  return {
    mode,
    amplitude,
    muted,
    onToggleMute: toggleMute,
    onEnd: end,
    onInterrupt: () => interrupt("tap"),
  };
}
