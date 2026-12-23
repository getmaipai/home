// VOICES-04: voices a member makes from a reference clip (the hub's /api/voice/cloned routes).
import { i18n } from "@lingui/core";
import { requestJson } from "@/lib/api";

export interface HouseholdVoice {
  id: string;
  label: string;
  creatorId: string;
  creatorName: string;
  bytes: number;
  createdAt: string;
  hasConversion?: boolean;
  /** Sampling temperature (0.1 to 2.0); absent means the engine default. */
  temperature?: number;
  /** Pitch offset in semitones (-12 to 12); absent means no shift. */
  pitchSemitones?: number;
  /** Set only on an Inspired voice (AUDIO-PARITY-01 V5), with how far it was moved from the recording it is based on. */
  kind?: "inspired";
  inspiredLevel?: InspiredLevel;
  /** The household voice this one was blended with, when it was (VOICE-INSPIRED-02). */
  inspiredBaseId?: string;
}

export type InspiredLevel = "much_lower" | "lower" | "different" | "very_different";
/** In the order the person sees them: lowest first. */
export const INSPIRED_LEVELS: InspiredLevel[] = ["much_lower", "lower", "different", "very_different"];
export const inspiredLevelLabel = (level: InspiredLevel): string => level === "much_lower" ? i18n._({ id: "Much lower", message: "Much lower" }) : level === "lower" ? i18n._({ id: "Lower", message: "Lower" }) : level === "different" ? i18n._({ id: "Different", message: "Different" }) : i18n._({ id: "Very different", message: "Very different" });

/** MAKE-VOICE-01: what the Stack found in the recordings a person sent to make a converted voice. */
export interface PreparedVoiceClips { dataset: string; pieces: number; reference_seconds: number; reference_text: string; clean_seconds: number; needed_seconds: number; more_seconds: number; enough: boolean; isolated: boolean; skipped: number }
export interface VoiceTrainingStatus { job: string; state: string; phase: string; stage_label: string | null; progress: number; error: string | null; code: string | null; result: { epochs: number; checkpoints: { epoch: number }[]; bytes: number } | null }

/** COMP-11: how the recordings rank (best first, a plain reason each) and the stretch of the best one that would be used. */
export interface VoiceSampleReport { name: string; score: number; reason: string; seconds: number; duration: number }
export interface VoiceSampleRanking { samples: VoiceSampleReport[]; best: string | null; span: { start: number; end: number; seconds: number } | null }

export const householdVoicesApi = {
  /** Measured on the hub, nothing saved. */
  rankSamples: (clips: File[]) => {
    const form = new FormData();
    clips.slice(0, 3).forEach((clip, index) => form.append(index === 0 ? "file" : `file${index + 1}`, clip, clip.name));
    return requestJson<VoiceSampleRanking>("/api/voice/cloned/rank", { method: "POST", body: form });
  },
  /** A first draft of the words spoken between `start` and `end` seconds of the clip, for the person to fix. */
  spanText: (input: { clip: File; start: number; end: number }) => {
    const form = new FormData();
    form.append("file", input.clip, input.clip.name);
    form.append("start", String(input.start));
    form.append("end", String(input.end));
    return requestJson<{ text: string }>("/api/voice/cloned/span-text", { method: "POST", body: form });
  },
  /** Cleans and splits the recordings and counts the clean speech. */
  prepareClips: (input: { clips: File[]; isolateVoice: boolean }) => {
    const form = new FormData();
    for (const clip of input.clips) form.append("file", clip, clip.name);
    if (input.isolateVoice) form.append("isolate_voice", "1");
    return requestJson<PreparedVoiceClips>("/api/voice/make/prepare", { method: "POST", body: form });
  },
  startTraining: (dataset: string) => requestJson<VoiceTrainingStatus>("/api/voice/make/train", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ dataset }) }),
  trainingStatus: (job: string) => requestJson<VoiceTrainingStatus>(`/api/voice/make/train/${encodeURIComponent(job)}`),
  stopTraining: (job: string) => requestJson<{ job: string; state: string }>(`/api/voice/make/train/${encodeURIComponent(job)}`, { method: "DELETE" }),
  discardClips: (dataset: string) => requestJson<{ deleted: boolean }>(`/api/voice/make/prepare/${encodeURIComponent(dataset)}`, { method: "DELETE" }),
  /** Saves the trained converter and the reference as one household voice. */
  finishConverted: (input: { job: string; dataset: string; label: string }) => requestJson<HouseholdVoice>("/api/voice/make/finish", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(input) }),
  list: () => requestJson<{ voices: HouseholdVoice[] }>("/api/voice/cloned"),
  /** `temperature` and `pitchSemitones` are sent only when given (a blank field means the default). */
  make: (input: { name: string; clip: File; extraClips?: File[]; whisperClip?: File; angerClip?: File; reduceNoise?: boolean; reduceEcho?: boolean; isolateVoice?: boolean; temperature?: number; pitchSemitones?: number; inspiredLevel?: InspiredLevel; baseVoiceId?: string; spanStart?: number; spanEnd?: number; transcript?: string }) => {
    const form = new FormData();
    form.append("label", input.name);
    form.append("file", input.clip);
    (input.extraClips ?? []).slice(0, 2).forEach((extra, index) => form.append(`file${index + 2}`, extra));
    if (input.isolateVoice) form.append("isolate_voice", "1");
    if (input.reduceNoise) form.append("reduce_noise", "1");
    if (input.reduceEcho) form.append("reduce_echo", "1");
    if (input.whisperClip) form.append("whisper_file", input.whisperClip);
    if (input.angerClip) form.append("anger_file", input.angerClip);
    if (input.temperature !== undefined) form.append("temperature", String(input.temperature));
    if (input.pitchSemitones !== undefined) form.append("pitch_semitones", String(input.pitchSemitones));
    if (input.inspiredLevel !== undefined) form.append("inspired_level", input.inspiredLevel);
    if (input.baseVoiceId) form.append("base_voice_id", input.baseVoiceId);
    if (input.spanStart !== undefined && input.spanEnd !== undefined) { form.append("span_start", String(input.spanStart)); form.append("span_end", String(input.spanEnd)); }
    if (input.transcript) form.append("transcript", input.transcript);
    return requestJson<HouseholdVoice>("/api/voice/cloned", { method: "POST", body: form });
  },
  /** A short shifted sample of the clip (about four seconds of WAV). Saves nothing. */
  preview: async (input: { clip: File; inspiredLevel: InspiredLevel; baseVoiceId?: string }): Promise<Blob> => {
    const form = new FormData();
    form.append("file", input.clip);
    form.append("inspired_level", input.inspiredLevel);
    if (input.baseVoiceId) form.append("base_voice_id", input.baseVoiceId);
    const res = await fetch("/api/voice/cloned/preview", { method: "POST", body: form, credentials: "include" });
    if (!res.ok) {
      const body = await res.json().catch(() => ({})) as { error?: string };
      throw new Error(body.error ?? i18n._({ id: "Could not play a sample. Try again.", message: "Could not play a sample. Try again." }));
    }
    return res.blob();
  },
  /** VOICE-EDIT-01: changes a voice in place (same id). Every field is optional; with no new recording the cleaning options clean the existing one. */
  update: (id: string, input: { clip?: File; extraClips?: File[]; whisperClip?: File; angerClip?: File; reduceNoise?: boolean; reduceEcho?: boolean; isolateVoice?: boolean; temperature?: number; pitchSemitones?: number }) => {
    const form = new FormData();
    if (input.clip) form.append("file", input.clip);
    (input.extraClips ?? []).slice(0, 2).forEach((extra, index) => form.append(`file${index + 2}`, extra));
    if (input.whisperClip) form.append("whisper_file", input.whisperClip);
    if (input.angerClip) form.append("anger_file", input.angerClip);
    if (input.isolateVoice) form.append("isolate_voice", "1");
    if (input.reduceNoise) form.append("reduce_noise", "1");
    if (input.reduceEcho) form.append("reduce_echo", "1");
    if (input.temperature !== undefined) form.append("temperature", String(input.temperature));
    if (input.pitchSemitones !== undefined) form.append("pitch_semitones", String(input.pitchSemitones));
    return requestJson<HouseholdVoice>(`/api/voice/cloned/${encodeURIComponent(id)}/update`, { method: "POST", body: form });
  },
  conversion: (id: string, model: File, index?: File) => {
    const form = new FormData(); form.append("model", model); if (index) form.append("index", index);
    return requestJson<{ success: true }>(`/api/voice/cloned/${encodeURIComponent(id)}/conversion`, { method: "POST", body: form });
  },
  deleteConversion: (id: string) => requestJson<{ success: true }>(`/api/voice/cloned/${encodeURIComponent(id)}/conversion/delete`, { method: "POST" }),
  rename: (id: string, label: string) => requestJson<HouseholdVoice>(`/api/voice/cloned/${encodeURIComponent(id)}/rename`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ label }) }),
  remove: (id: string) => requestJson<{ success: true }>(`/api/voice/cloned/${encodeURIComponent(id)}/delete`, { method: "POST" }),
};
