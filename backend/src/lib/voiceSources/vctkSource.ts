// VOICES-10: the community VCTK collection (the `kyutai/tts-voices` catalog) as a voice source. It was the whole library before the seam; the
// builder (`lib/voiceLibrary.ts`) is unchanged and this adapter only maps its rows to the shared entry shape and fetches a sample on request.
import { singleflight } from "@maipai/core/src/singleflight";
import { tryConsume } from "@/lib/rateLimiter";
import { getVoiceCatalog, isVoiceCatalogPath } from "@/lib/voiceCatalog";
import { buildVoiceLibrary, VCTK_ATTRIBUTION, type LibraryVoice } from "@/lib/voiceLibrary";
import { VoiceSourceError, type VoiceClip, type VoiceLibraryEntry, type VoiceSource } from "@/lib/voiceSources/types";

export const LIBRARY_SAMPLE_PATH = /^vctk\/p\d+_023(?:_enhanced)?\.wav$/;
const voiceSampleFlights = new Map<string, ReturnType<typeof singleflight<Response>>>();
export function fetchVoiceSample(url: string): Promise<Response> {
  const host = new URL(url).host;
  let flight = voiceSampleFlights.get(url);
  if (!flight) {
    flight = singleflight(async () => {
      if (!tryConsume(`voice-sample:${host}`, { capacity: 5, refillPerSecond: 1 })) throw new Error("voice sample rate limited");
      const response = await fetch(url);
      if (!response.ok || !response.body) throw new Error(`voice sample fetch returned ${response.status}`);
      return response;
    });
    voiceSampleFlights.set(url, flight);
  }
  return flight();
}
export function voiceSampleUrl(path: string): string {
  const base = process.env.MAIPAI_VOICE_SAMPLE_BASE ?? "https://huggingface.co/kyutai/tts-voices/resolve/main";
  return `${base.replace(/\/$/, "")}/${path.split("/").map(encodeURIComponent).join("/")}`;
}

/** One VCTK row as an entry. The corpus records each speaker's accent in its speaker table, so a known accent counts as verified; an unknown one does not. */
export function vctkEntry(voice: LibraryVoice): VoiceLibraryEntry {
  const speaker = /vctk\/(p\d+)_/.exec(voice.id)?.[1] ?? null;
  return {
    id: voice.id, name: voice.name, detail: voice.detail, gender: voice.gender, language: voice.language, language_name: voice.languageName,
    country: voice.country, country_name: voice.countryName,
    accent: { label: voice.countryName ?? "Not recorded", verified: voice.country !== null },
    tone_tags: [], quality: voice.quality, recommended: false,
    source: { id: "vctk", corpus: "Voice Cloning Toolkit (VCTK), University of Edinburgh", speaker_id: speaker },
    licence: "CC-BY-4.0", attribution: VCTK_ATTRIBUTION,
    clip: { address: voice.id, media_type: "audio/wav" }, render: { kind: "clip" },
  };
}

export const vctkSource: VoiceSource = {
  id: "vctk",
  async list() { return buildVoiceLibrary(await getVoiceCatalog()).map(vctkEntry); },
  async clip(id) {
    if (!LIBRARY_SAMPLE_PATH.test(id)) throw new VoiceSourceError(400, "Invalid voice sample path.");
    let entries;
    try { entries = await getVoiceCatalog(); }
    catch (err) {
      console.error("[voice] sample catalog load failed", err);
      throw new VoiceSourceError(503, "The voice catalog is unavailable. Try again later, or check Repairs.");
    }
    if (!isVoiceCatalogPath(entries, id)) throw new VoiceSourceError(404, "That sample is not in the voice catalog.");
    try {
      const response = await fetchVoiceSample(voiceSampleUrl(id));
      return { bytes: new Uint8Array(await response.clone().arrayBuffer()), mediaType: "audio/wav" } satisfies VoiceClip;
    } catch (err) {
      console.error("[voice] sample fetch failed", err);
      throw new VoiceSourceError(502, "That sample could not be loaded. Try again in a minute.");
    }
  },
};
