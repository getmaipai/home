// COMP-23: the slot for real lip sync on a photo of a person. Home holds only this interface; a real model lives in a Stack pack and is registered here
// when one exists. With no provider registered the Talking stage of a photo human reports "not available yet" and the gentle nod stays.
import type { Affine } from "./instantPackFormat";

/** The spoken line the clip is lip-synced to: a WAV, and its length in seconds when known. */
export interface LipSyncAudio { wav: Buffer; seconds: number | null; text?: string }
export interface LipSyncInput {
  /** The 480x480 rest picture (PNG with alpha). */
  rest: Buffer;
  /** Who the picture is for: `adult` or `minor`, from the person's age band. */
  audience: "adult" | "minor";
  /** True only after Home's own checks cleared this picture for lip sync; the adapter sends nothing without it. */
  photoConsent: boolean;
  /** Tells the screen the model is being set up for the first time (a long wait that is not a failure) or is working. */
  onStatus?(status: "setting_up" | "working"): void;
  /** The spoken line to lip sync (the pack job's sample line in the character's voice). */
  audio: LipSyncAudio;
  /** A folder inside the companion's own folder where the adapter may put files the Stack reads and writes. */
  workDir?: string;
  /** Called with each Stack job id as soon as it exists, so a cancel can stop it. */
  onJob?(id: string): void;
  /** The idle loop's length, so the clip can match it. */
  frames: number; fps: number;
  signal?: AbortSignal;
  /** Tell the screen how far along the work is (0 to 100). */
  onProgress(percent: number): void;
}
/** A finished speaking clip in the pack's stacked-alpha H.264 form, with its head track. It replaces the speak state's clip. */
export interface LipSyncClip { mp4: Uint8Array; transforms: Affine[]; frames: number; /** Milliseconds the Stack spent on the model, when it said. */ stackMs?: number }

/** Why a lip-sync run did not produce a clip. Each code has one plain sentence (`lipSyncLine`); the screen translates the code. */
export type LipSyncCode = "no_face" | "busy" | "memory" | "gate" | "consent" | "timeout" | "no_voice" | "bad_picture" | "bad_audio" | "unsupported" | "setup_failed" | "failed";
export const LIP_SYNC_CODES: readonly LipSyncCode[] = ["no_face", "busy", "memory", "gate", "consent", "timeout", "no_voice", "bad_picture", "bad_audio", "unsupported", "setup_failed", "failed"];
const KEPT = "The picture still idles and nods.";
const LIP_SYNC_REASON: Record<LipSyncCode, string> = {
  no_face: `Couldn't make it talk: no face was found. ${KEPT}`,
  busy: `Couldn't make it talk: the engine is busy with something else. ${KEPT} Choose Try again in a few minutes.`,
  memory: `Couldn't make it talk: the engine does not have enough free memory right now. ${KEPT} Close other big jobs, then choose Try again.`,
  gate: `Couldn't make it talk: the safety check did not allow the result. ${KEPT}`,
  consent: `Couldn't make it talk: this picture has not been cleared for lip sync. ${KEPT} Approve it as the starting picture, then choose Try again.`,
  timeout: `Couldn't make it talk: it took too long. ${KEPT} Choose Try again.`,
  no_voice: `Couldn't make it talk: the voice could not say the sample line. ${KEPT} Check the voice in Settings, then choose Try again.`,
  bad_picture: `Couldn't make it talk: the picture could not be used (it must be at least 128 pixels wide and tall). ${KEPT} Choose a larger picture, then choose Try again.`,
  bad_audio: `Couldn't make it talk: the sample line could not be used. ${KEPT} Choose Try again.`,
  unsupported: `Making it talk is not available on this computer. ${KEPT}`,
  setup_failed: `Couldn't make it talk: the first-time setup of the talking tools failed. ${KEPT} Check that the engine computer is online, then choose Try again.`,
  failed: `Couldn't make it talk: the lip sync stopped. ${KEPT} Choose Try again.`,
};
export const lipSyncLine = (code: LipSyncCode): string => LIP_SYNC_REASON[code];
export class LipSyncError extends Error {
  readonly reasons: string[];
  constructor(readonly code: LipSyncCode) { const line = LIP_SYNC_REASON[code]; super(line); this.name = "LipSyncError"; this.reasons = [line]; }
}
/** The Stack's own typed codes (talking-head role) to ours. */
const STACK_CODE: Record<string, LipSyncCode> = {
  no_face: "no_face", audience_required: "gate", audience_invalid: "gate", consent_required: "consent",
  bad_image: "bad_picture", image_too_small: "bad_picture", image_too_large: "bad_picture",
  bad_audio: "bad_audio", audio_too_short: "bad_audio", audio_too_long: "bad_audio", audio_too_large: "bad_audio",
  queue_full: "busy", no_memory: "memory", cancelled: "failed", engine_failed: "failed", encode_failed: "failed", failed: "failed",
  unsupported: "unsupported", setup_failed: "setup_failed", timeout: "timeout", busy: "busy", memory: "memory", gate: "gate", no_voice: "no_voice",
};
/** The code a Stack answer maps to: its own typed code first, then the words of its sentence. */
export function lipSyncCodeOf(code: unknown, text = ""): LipSyncCode {
  const c = typeof code === "string" ? code.toLowerCase() : "";
  if (STACK_CODE[c]) return STACK_CODE[c]!;
  const hay = `${c} ${text}`.toLowerCase();
  if (/no[_ -]?face|no face|face (was )?not found/.test(hay)) return "no_face";
  if (/busy|queue|occupied/.test(hay)) return "busy";
  if (/memory|oom|out of memory|resource/.test(hay)) return "memory";
  if (/gate|refus|not allowed|blocked|safety/.test(hay)) return "gate";
  if (/timeout|timed out|too long/.test(hay)) return "timeout";
  return "failed";
}

export interface LipSyncProvider {
  id: string;
  /** True when the model behind it is installed and ready to run. */
  available(): Promise<boolean> | boolean;
  makeSpeakClip(input: LipSyncInput): Promise<LipSyncClip>;
}

let provider: LipSyncProvider | null = null;
export const lipSyncProvider = (): LipSyncProvider | null => provider;
/** A Stack-pack adapter registers itself here; tests register a fake. Null removes it. */
export function registerLipSyncProvider(next: LipSyncProvider | null): void { provider = next; }
