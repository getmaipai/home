// The `tts` role port (platform plan 4.11), the same shape llm.ts's
// complete() already set for `chat`: validate, resolve a backend, turn a
// client failure into a typed result a route can translate straight into
// an HTTP response, instead of a thrown error a caller has to guess the
// right status code for.
import { getTtsTags } from "@/lib/ttsCapabilities";
import { sanitizeSpeechTags } from "@/lib/voiceCues";
import { sayCode, toSpokenText } from "@/lib/spokenText";
import { applyPronunciations, pronunciationsProblem, PRONUNCIATIONS_KEY, type Pronunciation } from "@/lib/speechPronunciations";
import { getHouseholdSettingValue } from "@/lib/settings";
import { getOfferedVoices, resolveVoice } from "@/lib/voiceResolve";
import { fillMissingVoiceText, householdVoiceSpeech, readClonedVoiceClip, whisperDefaultVoiceSpeech, whisperVoiceSpeech } from "@/lib/clonedVoices";
import { ensureDefaultWhisperSample, ensureWhisperSample } from "@/lib/whisperSample";
import { fetchRecordedSpeech, recordedSpeechReferenceForTest, submitRecordedSpeech, waitForRecordedSpeech } from "@/lib/recordedSpeech";
import { CONVERTED_SPEECH_TIMEOUT_MS } from "@/lib/stack/client";
import { getStackClient, isStackConfigured, resolveStackOffline, stackEpoch, stackFailureResult } from "@/lib/stackEngine";
import { transcribeClonedVoiceOnce } from "@/lib/clonedVoiceTranscript";
import { classFolderMissing } from "@/lib/classFolders";
import { clonedVoicesDir } from "@/lib/paths";

const TTS_UNAVAILABLE_COPY = "Home can't speak right now. Read the reply on screen and try again in a minute. If it keeps happening, an owner or admin can check Repairs.";

// Bound a speech request generously above any real reply length.
const MAX_TEXT_LENGTH = 4_000;

export interface TtsSynthesizeValue {
  stream: ReadableStream<Uint8Array>;
  contentType: string;
  tts_resolve_ms?: number;
  tts_stack_ms?: number;
}

export type RecordedSpeechEngine = "fish-audio-drama-3" | "chatterbox-turbo";
export type RecordedSpeechResult = ({ ok: true; value: TtsSynthesizeValue } | { ok: false; status: 400 | 503; code: "invalid_input" | "unavailable"; error: string }) & { engine: RecordedSpeechEngine; revision?: string };

export type TtsOpResult =
  | { ok: true; value: TtsSynthesizeValue }
  | { ok: false; status: 400 | 503; code: "invalid_input" | "unavailable"; error: string };

async function recordedReferenceFor(voiceUrl?: string): Promise<{ clip: { bytes: Uint8Array; mimeType: string; transcript?: string | null } | null; transcript: string | null }> {
  const testReference = recordedSpeechReferenceForTest(voiceUrl);
  const household = testReference ? true : householdVoiceSpeech(voiceUrl);
  const match = typeof voiceUrl === "string" ? /(?:\/cloned\/)?(voice-[a-z0-9]{6,})(?:\/file)?/.exec(voiceUrl) : null;
  const clip = testReference ?? (household && match ? readClonedVoiceClip(match[1]!) : null);
  let transcript = testReference?.transcript ?? clip?.transcript ?? null;
  if (clip && !transcript && match) transcript = await transcribeClonedVoiceOnce(match[1]!, clip.bytes, clip.mimeType);
  return { clip, transcript };
}

/** Whether the recorded engine will actually be selected for this voice. */
export async function plannedRecordedEngine(voiceUrl?: string): Promise<RecordedSpeechEngine> {
  try {
    const { clip, transcript } = await recordedReferenceFor(voiceUrl);
    if (!clip || !transcript?.trim()) return "chatterbox-turbo";
    const status = await waitForRecordedSpeech();
    return status?.available && status.ready && status.installed ? "fish-audio-drama-3" : "chatterbox-turbo";
  } catch { return "chatterbox-turbo"; }
}

/** `voiceUrl` (2026-09-04, "per user selection of voice"): the caller's
 * already-resolved choice (routes/tts.ts reads it from the signed-in
 * actor's `tts.voice_id` person setting) - this function stays a plain
 * passthrough, the same "validate/resolve/call" shape as before this
 * parameter existed, since which values are even reachable here is
 * already restricted by that setting key's own `select` options, not
 * anything this function re-checks. */
/** The Stack's /v1/audio/speech accepts text and voice_url. */
async function synthesizeViaStack(client: ReturnType<typeof getStackClient>, text: string, voiceUrl?: string, household?: { temperature?: number; pitchSemitones?: number; voiceText?: string; conversionUrl?: string; conversionIndexUrl?: string }): Promise<TtsOpResult> {
  const form = new FormData();
  form.append("text", text);
  if (voiceUrl) form.append("voice_url", voiceUrl);
  // VOICES-04: a household voice carries its own sampling temperature and pitch offset (set when it was made, never per request).
  if (household?.temperature !== undefined) form.append("temperature", String(household.temperature));
  if (household?.pitchSemitones !== undefined && household.pitchSemitones !== 0) form.append("pitch_semitones", String(household.pitchSemitones));
  // VOICE-VOXCPM2-01: the words spoken in the clip, when stored; the Stack hands them to VoxCPM2 only. Absent, the engine reads the clip itself.
  if (household?.voiceText) form.append("voice_text", household.voiceText);
  if (household?.conversionUrl) form.append("conversion_url", household.conversionUrl);
  if (household?.conversionIndexUrl) form.append("conversion_index_url", household.conversionIndexUrl);
  form.append("model", "tts");
  try {
    const stackStarted = performance.now();
    const res = await client.speak(form, household?.conversionUrl ? { timeoutMs: CONVERTED_SPEECH_TIMEOUT_MS } : undefined);
    const tts_stack_ms = Math.max(0, Math.round(performance.now() - stackStarted));
    resolveStackOffline("tts");
    return { ok: true, value: { stream: res.body!, contentType: res.headers.get("content-type") ?? "audio/wav", tts_resolve_ms: 0, tts_stack_ms } };
  } catch (err) {
    return stackFailureResult(err, "tts");
  }
}

/** A short discarded utterance loads a selected voice after a speech engine restart. */
async function prewarmVoice(client: ReturnType<typeof getStackClient>, voiceUrl: string): Promise<void> {
  const result = await synthesizeViaStack(client, "Hello.", voiceUrl);
  if (result.ok) await result.value.stream.cancel().catch(() => undefined);
}

/** COMP-16: the household's fixes applied to final spoken text. An unreadable list is empty: speech never fails over a pronunciation. */
export function pronounceForHousehold(text: string): string {
  try {
    const list = getHouseholdSettingValue(PRONUNCIATIONS_KEY);
    return Array.isArray(list) && pronunciationsProblem(list) === null ? applyPronunciations(text, list as Pronunciation[]) : text;
  } catch { return text; }
}

export async function synthesizeSpeech(rawText: string, voiceUrl?: string, opts: { normalize?: boolean; whisper?: boolean } = {}): Promise<TtsOpResult> {
  const resolveStarted = performance.now();
  const startedAtStackEpoch = stackEpoch();
  let client: ReturnType<typeof getStackClient> | undefined;
  try { if (isStackConfigured()) client = getStackClient(); } catch { /* reported through the ordinary unavailable result below */ }
  // REG-02: a bracketed tag the active engine does not advertise is dropped here, the last step before the engine, so "[laugh]" is never read aloud.
  const taggedText = typeof rawText === "string" ? sanitizeSpeechTags(rawText, await getTtsTags()) : rawText;
  // COMP-16: the household's pronunciation fixes are the last change to the spoken text, after normalizing, so a replacement is never expanded again.
  const text = typeof taggedText === "string" && opts.normalize !== false ? pronounceForHousehold(toSpokenText(sayCode(taggedText))) : taggedText;
  if (typeof text !== "string" || text.trim().length === 0) {
    return { ok: false, status: 400, code: "invalid_input", error: "text must be a non-empty string" };
  }
  if (text.length > MAX_TEXT_LENGTH) {
    return { ok: false, status: 400, code: "invalid_input", error: `text must be ${MAX_TEXT_LENGTH} characters or fewer` };
  }

  if (!isStackConfigured()) {
    return { ok: false, status: 503, code: "unavailable", error: TTS_UNAVAILABLE_COPY };
  }

  try {
    // VOICE-PICK-01: a saved voice the engine in use does not offer, or "default", is not sent; the engine speaks its own default.
    // A voice an admin made from a clip is not on the Stack's list: Home sends its clip address and its own settings.
    // WHISPER-01: a whispered reply is spoken from the voice's whisper sample. A voice without one yet speaks normally, and one is made in the background.
    // DATA-LOCATION-01e: with the cloned voices' drive away, speech uses the engine's default voice.
    if (householdVoiceSpeech(voiceUrl) && classFolderMissing(clonedVoicesDir)) voiceUrl = undefined;
    let household = householdVoiceSpeech(voiceUrl);
    if (household && !household.voiceText) fillMissingVoiceText(voiceUrl);
    if (opts.whisper) {
      if (household) {
        const whispered = whisperVoiceSpeech(voiceUrl);
        if (whispered) household = whispered;
        else { const id = /\/cloned\/(voice-[a-z0-9]{6,})\/file/.exec(household.voiceUrl)?.[1]; if (id) void ensureWhisperSample(id); }
      } else {
        // Not a home voice: the engine speaks its own default voice, so the whisper is made from that voice.
        const whispered = whisperDefaultVoiceSpeech();
        if (whispered) household = whispered;
        else void ensureDefaultWhisperSample();
      }
    }

    if (!client || stackEpoch() !== startedAtStackEpoch) return { ok: false, status: 503, code: "unavailable", error: TTS_UNAVAILABLE_COPY };
    const offered = household ? null : await getOfferedVoices();
    const resolution = household ? null : resolveVoice(voiceUrl, offered);
    let result = household
      ? await synthesizeViaStack(client, text, household.voiceUrl, household)
      : await synthesizeViaStack(client, text, resolution?.voiceUrl);
    // A listed choice that fails to load must keep its identity. Warm it once, then retry once.
    if (!household && resolution?.voiceUrl && !resolution.unavailable && !result.ok) {
      if (stackEpoch() !== startedAtStackEpoch) return { ok: false, status: 503, code: "unavailable", error: TTS_UNAVAILABLE_COPY };
      await prewarmVoice(client, resolution.voiceUrl);
      if (stackEpoch() !== startedAtStackEpoch) return { ok: false, status: 503, code: "unavailable", error: TTS_UNAVAILABLE_COPY };
      result = await synthesizeViaStack(client, text, resolution.voiceUrl);
    }
    if (resolution?.unavailable) console.info(JSON.stringify({ event: "tts.voice_fallback", count: 1 }));
    return result.ok ? { ...result, value: { ...result.value, tts_resolve_ms: Math.max(0, Math.round(performance.now() - resolveStarted - (result.value.tts_stack_ms ?? 0))) } } : { ...result, error: TTS_UNAVAILABLE_COPY };
  } catch {
    return { ok: false, status: 503, code: "unavailable", error: TTS_UNAVAILABLE_COPY };
  }
}

/** Recorded work tries Fish only for an explicitly transcript-backed household clip.
 * Typed inline Fish cues are retained verbatim; Home never adds a cue here. */
export async function synthesizeRecordedSpeech(rawText: string, voiceUrl?: string, opts: { normalize?: boolean } = {}): Promise<RecordedSpeechResult> {
  const fallback = async (): Promise<RecordedSpeechResult> => ({ ...(await synthesizeSpeech(rawText, voiceUrl, opts)), engine: "chatterbox-turbo" });
  if (typeof rawText !== "string" || rawText.trim().length === 0 || rawText.length > MAX_TEXT_LENGTH) return { ...(await synthesizeSpeech(rawText, voiceUrl, opts)), engine: "chatterbox-turbo" };
  try {
    const { clip, transcript } = await recordedReferenceFor(voiceUrl);
    if (!clip || !transcript?.trim()) return await fallback();
    const status = await waitForRecordedSpeech();
    if (!status?.available || !status.ready || !status.installed) return await fallback();
    const text = opts.normalize === false ? rawText : pronounceForHousehold(toSpokenText(sayCode(rawText)));
    const submitted = await submitRecordedSpeech(text, clip.bytes, clip.mimeType, transcript);
    const audio = await fetchRecordedSpeech(submitted.job, submitted.done ? submitted.data : null);
    if (!audio || !audio.bytes.length) return await fallback();
    const revision = status.models?.find((model) => model.installed && model.revision)?.revision;
    return { ok: true, value: { stream: new ReadableStream({ start(controller) { controller.enqueue(audio.bytes); controller.close(); } }), contentType: audio.contentType }, engine: "fish-audio-drama-3", ...(revision ? { revision } : {}) };
  } catch {
    return await fallback();
  }
}
