// Home sends complete utterances to the configured Stack for speech to
// text. Home keeps only the small Silero model for cutting live audio
// into utterances until the Stack provides a streaming transcription
// session.
import { encodeWav } from "@/lib/sttSession";
import { getStackClient, resolveStackOffline, reportStackFailure } from "@/lib/stackEngine";

const STT_ROLE = "stt";

/** One Stack STT call for both entry points: the form carries the audio, success clears the offline flag, failure reports it. */
async function transcribeViaStack(form: FormData): Promise<string> {
  form.append("model", STT_ROLE);
  try {
    const result = await getStackClient().transcribe(form);
    resolveStackOffline(STT_ROLE);
    return result.data.text;
  } catch (err) {
    reportStackFailure(err, STT_ROLE);
    throw err;
  }
}

export function transcribeUtterance(samples: Float32Array, sampleRate: number): Promise<string> {
  const form = new FormData();
  form.append("file", new File([encodeWav(samples, sampleRate)], "utterance.wav", { type: "audio/wav" }));
  return transcribeViaStack(form);
}

/** Transcribe a saved audio clip through the same Stack STT role/client. */
export function transcribeAudioClip(bytes: Uint8Array, mimeType: string): Promise<string> {
  const form = new FormData();
  form.append("file", new File([bytes], `voice.${mimeType.split("/")[1] ?? "audio"}`, { type: mimeType }));
  return transcribeViaStack(form);
}
