// Home sends complete utterances to the configured Stack for speech to
// text. Home keeps only the small Silero model for cutting live audio
// into utterances until the Stack provides a streaming transcription
// session.
import { encodeWav } from "@/lib/sttSession";
import { getStackClient, resolveStackOffline, reportStackFailure } from "@/lib/stackEngine";

const STT_ROLE = "stt";

/** PERCEPT-13: the language the Stack read in the last few utterances, by their words. In memory only, never stored with anything. */
const heard = new Map<string, { language: string; confidence?: number }>();
const HEARD_KEPT = 20;
export function noteHeardLanguage(text: string, language: string | undefined, confidence?: number): void {
  if (!language || language === "und") return;
  heard.set(text, { language, ...(typeof confidence === "number" ? { confidence } : {}) });
  while (heard.size > HEARD_KEPT) heard.delete(heard.keys().next().value!);
}
/** The language tag and, when the Stack says how sure it is (0 to 1), the confidence. */
export function languageHeardDetail(text: string): { language: string; confidence?: number } | undefined {
  return heard.get(text) ?? heard.get(text.trim());
}
export function languageHeard(text: string): string | undefined {
  return languageHeardDetail(text)?.language;
}

/** How sure the speech model was of its words, by those words, for the last few utterances. In memory only. */
const unsure = new Set<string>();
/** Under this (the geometric mean of the token probabilities) the words may be wrong. Clear speech reads near 1. */
export const UNSURE_BELOW = 0.7;
function noteHeardSureness(text: string, confidence: number | undefined): void {
  unsure.delete(text);
  if (typeof confidence !== "number" || confidence >= UNSURE_BELOW || text === "") return;
  unsure.add(text);
  while (unsure.size > HEARD_KEPT) unsure.delete(unsure.values().next().value!);
}
/** The ask-back rule for a line the speech model was not sure of, or null. */
export function unsureHeardLine(text: string): string | null {
  return unsure.has(text.trim())
    ? "Their words may have been misheard. Before you act on them or answer at length, ask in one short question whether you heard right. If it sounds like someone is hurt or in danger, deal with that first."
    : null;
}

/** One Stack STT call for both entry points: the form carries the audio, success clears the offline flag, failure reports it. */
async function transcribeViaStack(form: FormData): Promise<string> {
  form.append("model", STT_ROLE);
  try {
    const result = await getStackClient().transcribe(form);
    resolveStackOffline(STT_ROLE);
    noteHeardLanguage(result.data.text.trim(), result.data.detected_language, result.data.language_confidence);
    noteHeardSureness(result.data.text.trim(), result.data.text_confidence);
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
