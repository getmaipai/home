// VOICE-MACHINE-01 (slice 3): the session half of the live voice call as plain state and pure functions: which way a final transcript
// goes, how the mode moves (connecting, listening, thinking, speaking), when a lost connection retries or gives up, and when a quiet
// call closes. It reads no clock, timer, socket or microphone; liveVoiceSession.tsx runs the effects. The barge-in pause decisions are
// in voiceBargeMachine.ts and the early-start gate in voiceEarlyStart.ts.
import type { VoiceMode } from "@maipai/ui/src/elements/voice-conversation";

export type SessionProblem = "listening_lost" | "listening_engine" | "speaking_failed" | "microphone_blocked" | "microphone_insecure" | "microphone_setup" | "microphone_missing" | "microphone_busy";

export interface FinalInput {
  /** The trimmed transcript. */
  text: string;
  /** The transcript normalised for matching (empty for noise). */
  normalized: string;
  reaction: boolean;
  continuePhrase: boolean;
  /** The transcript is Home's own short reaction heard back. */
  ownReactionEcho: boolean;
  /** The transcript is Home's own reply heard back. */
  ownEcho: boolean;
  /** A reply the person cut in on still has unplayed sentences. */
  hasResumeNote: boolean;
  /** False when that reply was cut before it was all written: "go on" then goes to the model, which has the heard part. */
  resumeComplete?: boolean;
  mode: VoiceMode;
  bargeIn: boolean;
  replySpeaking: boolean;
  muted: boolean;
  /** Her reply is paused because of an overlap. */
  paused: boolean;
}

export type FinalDecision =
  | { kind: "drop_own_reaction" }
  | { kind: "drop_echo" }
  /** Quiet, a reaction or "go on" (on a fully written reply) after a cut-in: speak the rest of the stopped reply. */
  | { kind: "resume_note" }
  /** Noise or a bare reaction while she speaks: she carries on, nothing is sent. */
  | { kind: "reaction_carry_on"; words: number; markCutIn: boolean }
  /** Nothing usable: no turn is sent. `relisten`: the one-turn loop opens a fresh listen. */
  | { kind: "empty"; relisten: boolean; markCutIn: boolean }
  /** Send the transcript as the next turn. `stopForWords` is the word count when real words stopped a playing reply (0 otherwise). */
  | { kind: "send"; stopForWords: number; interruptThinking: boolean; markCutIn: boolean };

const wordCount = (normalized: string) => (normalized ? normalized.split(" ").length : 0);

export function decideFinal(input: FinalInput): FinalDecision {
  const { normalized } = input;
  if (normalized && input.ownReactionEcho) return { kind: "drop_own_reaction" };
  if (normalized && input.ownEcho) return { kind: "drop_echo" };
  if (input.hasResumeNote && input.mode === "listening" && (!normalized || input.reaction || (input.continuePhrase && input.resumeComplete !== false))) return { kind: "resume_note" };
  const markCutIn = Boolean(normalized);
  if (input.bargeIn && input.replySpeaking && !input.muted) {
    if (!normalized || input.reaction || (input.paused && input.continuePhrase)) return { kind: "reaction_carry_on", words: wordCount(normalized), markCutIn };
    return input.text ? { kind: "send", stopForWords: wordCount(normalized), interruptThinking: false, markCutIn } : { kind: "empty", relisten: !input.bargeIn, markCutIn };
  }
  const interruptThinking = input.bargeIn && input.mode === "thinking" && !input.muted;
  if (!input.text) return { kind: "empty", relisten: !input.bargeIn, markCutIn };
  return { kind: "send", stopForWords: 0, interruptThinking, markCutIn };
}

export interface SessionState {
  open: boolean;
  mode: VoiceMode;
  /** Reconnects tried since the socket was last ready (0 to 2). */
  retries: number;
  /** The server said the engine failed: no retry follows. */
  terminal: boolean;
}

export const SESSION_START: SessionState = { open: false, mode: "connecting", retries: 0, terminal: false };
export const MAX_RETRIES = 2;

export type SessionEvent =
  | { t: "open" }
  | { t: "close" }
  /** The socket is ready and the microphone may open. */
  | { t: "ready" }
  | { t: "mic_failed"; kind?: SessionProblem }
  | { t: "speaking_started" }
  | { t: "speaking_ended" }
  /** A final transcript went out as a turn. */
  | { t: "final_sent" }
  | { t: "no_speech" }
  | { t: "server_error" }
  | { t: "connection_error" }
  /** interrupt() ran (a tap, or her reply cut for good). */
  | { t: "interrupt" }
  /** The quiet timer fired; `speech` is whether the person is mid-speech. */
  | { t: "idle_elapsed"; speech: boolean };

export type SessionEffect =
  | { k: "relisten" }
  | { k: "retry"; attempt: number }
  | { k: "problem"; kind: SessionProblem }
  | { k: "play_closed_cue" };

export interface SessionConfig { bargeIn: boolean; idleCloseMs: number | null }
export interface SessionStep { state: SessionState; effects: SessionEffect[] }

const same = (state: SessionState): SessionStep => ({ state, effects: [] });
const close = (state: SessionState, effects: SessionEffect[] = []): SessionStep => ({ state: { ...state, open: false }, effects });

export function nextSessionState(state: SessionState, event: SessionEvent, config: SessionConfig): SessionStep {
  if (event.t === "open") return { state: { open: true, mode: "connecting", retries: 0, terminal: false }, effects: [] };
  if (!state.open) return same(state);
  switch (event.t) {
    case "close": return close(state);
    case "ready": return same({ ...state, retries: 0, mode: state.mode === "connecting" ? "listening" : state.mode });
    case "mic_failed": return close(state, [{ k: "problem", kind: event.kind ?? "microphone_setup" }]);
    case "speaking_started": return same({ ...state, mode: "speaking" });
    case "speaking_ended":
      if (state.mode !== "speaking" && state.mode !== "thinking") return same(state);
      return { state: { ...state, mode: "listening" }, effects: config.bargeIn ? [] : [{ k: "relisten" }] };
    case "final_sent": return same({ ...state, mode: "thinking" });
    case "no_speech": return { state: { ...state, mode: "listening" }, effects: [{ k: "relisten" }] };
    case "server_error": return close({ ...state, mode: "connecting", terminal: true }, [{ k: "problem", kind: "listening_engine" }]);
    case "connection_error": {
      if (state.terminal) return same(state);
      const mode = state.mode === "listening" || state.mode === "connecting" ? "connecting" : state.mode;
      if (state.retries < MAX_RETRIES) return { state: { ...state, mode, retries: state.retries + 1 }, effects: [{ k: "retry", attempt: state.retries }] };
      return close({ ...state, mode }, [{ k: "problem", kind: "listening_lost" }]);
    }
    case "interrupt": return { state: { ...state, mode: "listening" }, effects: config.bargeIn ? [] : [{ k: "relisten" }] };
    case "idle_elapsed":
      if (typeof config.idleCloseMs !== "number" || state.mode !== "listening" || event.speech) return same(state);
      return close(state, [{ k: "play_closed_cue" }]);
  }
}
