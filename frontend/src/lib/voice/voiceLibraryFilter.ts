import type { z } from "zod";
import type { VoiceLibraryEntry as VoiceLibraryEntrySchema } from "@maipai/spec/gen/ts/voice-library-entry.js";

/** One browsable voice, the same shape whatever its source (commons spec `VoiceLibraryEntry`). The browser reads only this. */
export type VoiceLibraryEntry = z.infer<typeof VoiceLibraryEntrySchema>;
export interface VoiceLibrarySource { id: string; corpus: string; licence: string; attribution: string; count: number }
export interface VoiceLibraryFilters { q?: string; gender?: string; country?: string; quality?: string; tone?: string }

/** Mirrors backend `searchVoiceLibrary` (backend/src/lib/voiceLibrary.ts); both read the same entry shape. */
export function filterVoiceLibrary(voices: VoiceLibraryEntry[], filters: VoiceLibraryFilters): VoiceLibraryEntry[] {
  const q = filters.q?.trim().toLocaleLowerCase();
  return voices.filter((v) => (!q || [v.name, v.detail ?? "", v.country_name ?? "", v.language_name ?? "", ...v.tone_tags].some((s) => s.toLocaleLowerCase().includes(q)))
    && (!filters.gender || filters.gender === v.gender) && (!filters.country || filters.country === v.country)
    && (!filters.quality || filters.quality === v.quality) && (!filters.tone || v.tone_tags.includes(filters.tone)));
}

/** Recommended voices first, then the order the hub gave. Stable, so a source's own ordering survives. */
export function recommendedFirst(voices: VoiceLibraryEntry[]): VoiceLibraryEntry[] {
  return [...voices.filter((v) => v.recommended), ...voices.filter((v) => !v.recommended)];
}

/** The distinct tone words in the list, most common first, for the tone filter. */
export function toneOptions(voices: VoiceLibraryEntry[]): string[] {
  const counts = new Map<string, number>();
  for (const voice of voices) for (const tone of voice.tone_tags) counts.set(tone, (counts.get(tone) ?? 0) + 1);
  return [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([tone]) => tone);
}

/** The distinct countries in the list, in first-seen order. */
export function countryOptions(voices: VoiceLibraryEntry[]): { code: string; name: string }[] {
  return [...new Map(voices.filter((v) => v.country && v.country_name).map((v) => [v.country!, { code: v.country!, name: v.country_name! }])).values()];
}

/** The line under a name: the entry's own detail, and "accent unverified" when the source could not confirm the accent. */
export function accentNote(voice: VoiceLibraryEntry): string | null {
  return voice.accent.verified ? null : "Accent unverified";
}
