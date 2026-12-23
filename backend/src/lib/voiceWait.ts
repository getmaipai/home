// HOME-12: the person's own wait length (`voice.wait_ms`) applied to the end-of-speech timers of one STT session.
// "Normal" (1200 ms) leaves both timer shapes exactly as they were: 0.4 s plus a 0.8 s hold with the endpointer, 0.75 s without it.
import { VOICE_WAIT_DEFAULT_MS } from "@/settings/voiceKeys";
import { SENTENCE_END_COMMIT_S } from "@/lib/turnEnd";

export interface WaitableConfig {
  silenceTimeoutS: number;
  sentenceCommitS?: number;
  endpointing?: { endpointer: unknown; holdS: number };
}

const ENDPOINTER_BASE_S = 0.4;

/** Reads the stored value as a wait in ms; anything that is not one of the four choices is Normal. */
export function parseVoiceWaitMs(value: unknown): number {
  const ms = typeof value === "number" ? value : typeof value === "string" ? Number(value) : NaN;
  return [800, 1200, 2500, 4000].includes(ms) ? ms : VOICE_WAIT_DEFAULT_MS;
}

/** The session config with its silence timers scaled to the wait. With the endpointer the base stays 0.4 s and the hold carries the rest;
 * without it the single silence timeout scales by wait/Normal. */
export function withVoiceWait<T extends WaitableConfig>(config: T, waitMs: number): T & { sentenceCommitS?: number } {
  if (waitMs === VOICE_WAIT_DEFAULT_MS) return config;
  const scale = waitMs / VOICE_WAIT_DEFAULT_MS;
  // A finished sentence commits early; scale that shortcut too, or a longer wait would never apply after a full stop.
  const scaled = { ...config, sentenceCommitS: (config.sentenceCommitS ?? SENTENCE_END_COMMIT_S) * scale };
  if (config.endpointing) return { ...scaled, endpointing: { ...config.endpointing, holdS: Math.max(0.2, waitMs / 1000 - ENDPOINTER_BASE_S) } };
  return { ...scaled, silenceTimeoutS: config.silenceTimeoutS * scale };
}
