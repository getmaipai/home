// Every voice separation threshold lives here (docs/design/voice-separation-2027-01-01.md). They are starting guesses
// from one room and a computer-voice bench, kept in one place so a measured change is a one-line change.
import { HEARD_COSINE } from "./voiceHeardBefore";

export const BUSY_ROOM = {
  /** Talk share above this is one strong sign on its own. */
  TALK_SHARE_STRONG: 0.4,
  /** Talk share at or above this is one weaker sign. */
  TALK_SHARE_WEAK: 0.25,
  /** Sound between words at or above this level is one weaker sign. */
  BACKGROUND_WEAK_DBFS: -45,
  /** How long the switch stays on after the last sign, and after a turn with a real second voice. */
  STAY_ON_MS: 5 * 60_000,
  /** How long it stays on after a turn whose second stream was empty. */
  EMPTY_STREAM_STAY_MS: 60_000,
  /** The separated stream is used only at this voice match or better. */
  USE_MIN_MATCH: 0.45,
  /** And only when it beats the other stream by at least this much. */
  USE_MIN_GAP: 0.25,
  /** The used stream must hold at least this part of the clip: a voice far under another is not the person asking. */
  USE_MIN_SHARE: 0.35,
  /** A line joins the waker sample only when the smaller separated stream holds less than this: one voice. Measured on computer
   *  voices: clean clips at most 0.122, mixes at least 0.133, so this errs toward refusing. */
  ONE_VOICE_MAX_SHARE: 0.1,
  /** Voice prints kept for one bot's waker, all sent as references (the Stack takes 1 to 8). */
  SAMPLE_ENOUGH: 3,
  /** A bot's waker sample is dropped after this long unused. */
  SAMPLE_TTL_MS: 7 * 24 * 60 * 60_000,
  /** A line joins the waker sample only at this match with it: the value voiceHeardBefore.ts uses for "the same voice". */
  SAME_VOICE_MIN: HEARD_COSINE,
  /** The longest wait for the transcript of the chosen stream. Later lines wait behind it. */
  TRANSCRIBE_TIMEOUT_MS: 4000,
  SAMPLE_WEAK_RESET: 5, MAX_BOTS: 200, INSTALL_ASK_MS: 24 * 60 * 60_000, PART_CHECK_MS: 5 * 60_000,
} as const;
