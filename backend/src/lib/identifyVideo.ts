// PERCEPT-15 and 26: "what is this?" about a video in chat. The Stack splits the clip in memory, lib/perception/chatVideo.ts decides what may be
// looked at, and one plain sentence comes back. The frames and the sound are dropped when the call returns.
import { answerVideo, type VideoDeps } from "@/lib/perception/chatVideo";
import { sortVerdict, identifyThingDefaultDeps } from "@/lib/identifyThing";
import { getStackClient } from "@/lib/stackEngine";
import { transcribeAudioClip } from "@/lib/stt";
import { resolveLocale } from "@/lib/locale";
import { notificationLanguage } from "@/lib/i18nServer";
import type { PersonRow } from "@/types";

const SPLIT_TIMEOUT_MS = 60_000;

const LINES = {
  en: { named: (name: string) => `That looks like ${name}.`, unknown: "I do not recognise what is in that video.", refused: "I will not look into that video." },
  es: { named: (name: string) => `Eso parece ${name}.`, unknown: "No reconozco lo que hay en ese video.", refused: "No voy a examinar ese video." },
} as const;

async function split(video: Uint8Array): Promise<{ frames: Uint8Array[]; audio: Float32Array | null }> {
  const form = new FormData();
  form.set("video", new Blob([video]), "clip.mp4");
  const reply = await getStackClient().videoSplit(form, { signal: AbortSignal.timeout(SPLIT_TIMEOUT_MS) });
  const frames = reply.data.frames.map((frame) => new Uint8Array(Buffer.from(frame.jpeg_b64, "base64")));
  const wav = reply.data.audio_wav_b64 ? Buffer.from(reply.data.audio_wav_b64, "base64") : null;
  return { frames, audio: wav ? wavToSamples(wav) : null };
}

/** 16 kHz mono 16-bit PCM WAV, the one form the Stack sends, into samples. */
function wavToSamples(wav: Buffer): Float32Array {
  const data = wav.subarray(44);
  const samples = new Float32Array(Math.floor(data.length / 2));
  for (let i = 0; i < samples.length; i += 1) samples[i] = data.readInt16LE(i * 2) / 32768;
  return samples;
}

function samplesToWav(samples: Float32Array): Uint8Array {
  const out = Buffer.alloc(44 + samples.length * 2);
  out.write("RIFF", 0); out.writeUInt32LE(36 + samples.length * 2, 4); out.write("WAVEfmt ", 8); out.writeUInt32LE(16, 16);
  out.writeUInt16LE(1, 20); out.writeUInt16LE(1, 22); out.writeUInt32LE(16000, 24); out.writeUInt32LE(32000, 28);
  out.writeUInt16LE(2, 32); out.writeUInt16LE(16, 34); out.write("data", 36); out.writeUInt32LE(samples.length * 2, 40);
  samples.forEach((sample, i) => out.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(sample * 32768))), 44 + i * 2));
  return new Uint8Array(out);
}

function defaultDeps(companion: string | null): VideoDeps {
  const thing = identifyThingDefaultDeps();
  return {
    companion,
    now: Date.now,
    split,
    transcribe: (audio) => transcribeAudioClip(samplesToWav(audio), "audio/wav"),
    fingerprint: thing.fingerprint,
    screen: { classify: async (picture) => sortVerdict(await thing.classify(picture)), readText: thing.readText },
    search: async () => null,
    maySearch: () => false,
    mayName: () => true,
  };
}

export async function runIdentifyVideo(input: { actor: PersonRow; companion: string | null; video: Uint8Array }, deps: VideoDeps = defaultDeps(input.companion)): Promise<string> {
  const say = LINES[notificationLanguage(resolveLocale(input.actor))];
  const result = await answerVideo(input.video, deps);
  if (result.problem) return result.problem;
  if (result.private || result.withheld) return say.refused;
  return result.answer ? say.named(result.answer) : say.unknown;
}
