// COMP-23 talking stage: the spoken line a photo human is lip-synced to. One fixed, neutral sample line, said in the character's own voice by the
// existing speech path, so the clip the Stack makes matches how this character sounds. Nothing here names a model.
import { LipSyncError, type LipSyncAudio } from "@/lib/companionRig/lipSync";

export const TALKING_SAMPLE_LINE = "Hello there, it is good to see you. Let me tell you a little about my day.";

/** The length of a WAV in seconds from its header, or null when the header is not a plain PCM one. A streamed file may carry a size of 0 or 0xFFFFFFFF, so the bytes after the header decide. */
export function wavSeconds(wav: Uint8Array): number | null {
  if (wav.length < 44 || String.fromCharCode(...wav.subarray(0, 4)) !== "RIFF" || String.fromCharCode(...wav.subarray(8, 12)) !== "WAVE") return null;
  const view = new DataView(wav.buffer, wav.byteOffset, wav.byteLength);
  let at = 12, rate = 0, channels = 0, bits = 0;
  while (at + 8 <= wav.length) {
    const id = String.fromCharCode(...wav.subarray(at, at + 4)), size = view.getUint32(at + 4, true);
    if (id === "fmt ") { channels = view.getUint16(at + 10, true); rate = view.getUint32(at + 12, true); bits = view.getUint16(at + 22, true); }
    if (id === "data") { if (!rate || !channels || !bits) return null; const bytes = Math.min(size === 0 || size === 0xffffffff ? wav.length : size, wav.length - (at + 8)); return bytes / (rate * channels * (bits / 8)); }
    at += 8 + size + (size % 2);
  }
  return null;
}

export type SpeechSampler = (voiceId: string | undefined, signal?: AbortSignal) => Promise<LipSyncAudio>;

/** The real sampler: the household's speech path (the same one every spoken answer uses). A voice the engine does not offer falls back to its default voice; no speech at all is the `no_voice` failure. */
export const sampleSpeech: SpeechSampler = async (voiceId, signal) => {
  const { synthesizeSpeech } = await import("@/lib/tts");
  const say = async (voice?: string) => synthesizeSpeech(TALKING_SAMPLE_LINE, voice, { normalize: false });
  let spoken = await say(voiceId && voiceId !== "default" ? voiceId : undefined);
  if (!spoken.ok && voiceId && voiceId !== "default") spoken = await say(undefined);
  if (!spoken.ok) throw new LipSyncError("no_voice");
  signal?.throwIfAborted();
  const wav = Buffer.from(await new Response(spoken.value.stream).arrayBuffer());
  if (wav.length < 2_000) throw new LipSyncError("no_voice");
  return { wav, seconds: wavSeconds(wav), text: TALKING_SAMPLE_LINE };
};

/** The sample line as the Stack takes it: WAV PCM, 16 kHz, mono, 16-bit, at most 30 s. A clip shorter than the Stack's half second minimum is a plain failure. */
export async function toTalkingWav(wav: Buffer): Promise<Buffer> {
  const { findFfmpeg } = await import("@/lib/ffmpegPath"), ff = findFfmpeg();
  if (!ff) throw new LipSyncError("failed");
  const { mkdtempSync, readFileSync, rmSync, writeFileSync } = await import("node:fs"), { tmpdir } = await import("node:os"), { join } = await import("node:path");
  const dir = mkdtempSync(join(tmpdir(), "maipai-line-"));
  try {
    writeFileSync(join(dir, "in.wav"), wav);
    const run = Bun.spawnSync([ff, "-y", "-loglevel", "error", "-i", join(dir, "in.wav"), "-t", "30", "-ar", "16000", "-ac", "1", "-c:a", "pcm_s16le", join(dir, "out.wav")]);
    if (run.exitCode !== 0) throw new LipSyncError("bad_audio");
    const out = readFileSync(join(dir, "out.wav")), seconds = wavSeconds(out);
    if (seconds === null || seconds < 0.5) throw new LipSyncError("bad_audio");
    return out;
  } finally { rmSync(dir, { recursive: true, force: true }); }
}
