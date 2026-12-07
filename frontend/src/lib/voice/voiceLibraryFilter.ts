import type { z } from "zod";
import type { VoiceLibraryEntry as VoiceLibraryEntrySchema } from "@maipai/spec/gen/ts/voice-library-entry.js";

/** One browsable voice, the same shape whatever its source (commons spec `VoiceLibraryEntry`). The browser reads only this. */
export type VoiceLibraryEntry = z.infer<typeof VoiceLibraryEntrySchema>;
export interface VoiceLibrarySource { id: string; corpus: string; licence: string; attribution: string; count: number }
export interface VoiceLibraryFilters { q?: string; gender?: string; country?: string; quality?: string; tone?: string }

/** Mirrors backend `searchVoiceLibrary` (backend/src/lib/voiceLibrary.ts); both read the same entry shape. */
export function filterVoiceLibrary(voices: VoiceLibraryEntry[], filters: VoiceLibraryFilters): VoiceLibraryEntry[] {
  const q = filters.q?.trim().toLocaleLowerCase();
  return voices.filter((v) => (!q || [v.name, v.detail ?? "", v.country_name ?? "", v.language_name ?? "", v.accent.label, ...v.tone_tags].some((s) => s.toLocaleLowerCase().includes(q)))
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

// VOICE-BROWSER-02: what the redesigned browser derives from the entry shape alone. Pure and source-blind, like everything above.
const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);
/** How many voices the grid shows at first, and how many each "Show more" adds. */
export const PAGE_SIZE = 12;
/** The short accent word a heading uses: the United Kingdom is "UK". */
const accentShort = (code: string) => code === "GB" ? "UK" : code;

/** The distinct accents in the list for the Accent menu, in first-seen order, each with its plain accent word ("British"). */
export function accentOptions(voices: VoiceLibraryEntry[]): { code: string; name: string; label: string }[] {
  const seen = new Map<string, { code: string; name: string; label: string }>();
  for (const v of voices) if (v.country && v.country_name && !seen.has(v.country)) seen.set(v.country, { code: v.country, name: v.country_name, label: v.accent.label || v.country_name });
  return [...seen.values()];
}

/** Who is speaking, for a card title: "US woman", "British man". With no accent stated it is just "Woman". */
export function voiceWho(voice: VoiceLibraryEntry): string {
  const person = voice.gender === "neutral" ? "voice" : voice.gender;
  const accent = !voice.country ? "" : voice.country === "US" ? "US" : voice.country === "GB" ? "British" : voice.accent.label || voice.country_name || "";
  return capital(accent ? `${accent} ${person}` : person);
}

/** One plain line on how a voice sounds, from its tone tags ("A bright and lively voice."). At most two tones, so the line stays short. */
export function toneSentence(voice: VoiceLibraryEntry): string {
  const tones = voice.tone_tags.slice(0, 2);
  return tones.length === 0 ? "A clear, natural voice." : `A ${tones.join(" and ")} voice.`;
}

/** The two small tags on a grid card: its tones first, then what else is known (woman or man, then the accent word), never repeating one. */
export function cardTags(voice: VoiceLibraryEntry): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const word of [...voice.tone_tags, voice.gender === "neutral" ? "" : voice.gender, voice.country ? voice.accent.label : ""]) {
    const key = word.trim().toLocaleLowerCase();
    if (key && !seen.has(key) && out.length < 2) { seen.add(key); out.push(capital(word.trim())); }
  }
  return out;
}

const RECOMMENDED_ORDER = ["US woman", "US man", "British woman", "British man"];
/** The short row that leads the page: one flagged voice for each of US woman, US man, British woman and British man, then any other flagged voice, four in all. */
export function recommendedRow(voices: VoiceLibraryEntry[]): VoiceLibraryEntry[] {
  const flagged = voices.filter((v) => v.recommended);
  const slots = RECOMMENDED_ORDER.map((who) => flagged.find((v) => voiceWho(v) === who)).filter((v): v is VoiceLibraryEntry => v !== undefined);
  return [...slots, ...flagged.filter((v) => !slots.includes(v))].slice(0, 4);
}

export interface AccentGroup { key: string; title: string; entries: VoiceLibraryEntry[] }
/** Voices grouped by accent: the US, then the UK, then any other accent by name, then voices with no accent stated. A group with no voice is not drawn. */
export function groupByAccent(voices: VoiceLibraryEntry[]): AccentGroup[] {
  const groups = new Map<string, AccentGroup>();
  for (const v of voices) {
    const key = v.country ?? "other";
    const held = groups.get(key) ?? { key, title: key === "other" ? "Accent not stated" : `${key === "US" ? "American" : key === "GB" ? "British" : v.accent.label || v.country_name || key} (${accentShort(key)})`, entries: [] };
    held.entries.push(v);
    groups.set(key, held);
  }
  const rank = (g: AccentGroup) => g.key === "US" ? 0 : g.key === "GB" ? 1 : g.key === "other" ? 3 : 2;
  return [...groups.values()].sort((a, b) => rank(a) - rank(b) || a.title.localeCompare(b.title));
}

/** The first `shown` voices across the groups, in group order, with how many are left for "Show more". */
export function pageGroups(groups: AccentGroup[], shown: number): { groups: AccentGroup[]; total: number; left: number; hasMore: boolean } {
  const total = groups.reduce((sum, g) => sum + g.entries.length, 0);
  let room = shown;
  const page: AccentGroup[] = [];
  for (const g of groups) {
    if (room <= 0) break;
    page.push({ ...g, entries: g.entries.slice(0, room) });
    room -= g.entries.length;
  }
  const left = Math.max(0, total - shown);
  return { groups: page, total, left, hasMore: left > 0 };
}

export type ChipKey = "gender" | "country" | "tone";
/** The filters in use, as removable chips in one fixed order. */
export function activeChips(filters: Pick<VoiceLibraryFilters, ChipKey>, options: { countries: { code: string; name: string; label?: string }[] }): { key: ChipKey; value: string; label: string }[] {
  const chips: { key: ChipKey; value: string; label: string }[] = [];
  if (filters.gender) chips.push({ key: "gender", value: filters.gender, label: capital(filters.gender) });
  if (filters.country) { const hit = options.countries.find((c) => c.code === filters.country); chips.push({ key: "country", value: filters.country, label: hit?.label ?? hit?.name ?? filters.country }); }
  if (filters.tone) chips.push({ key: "tone", value: filters.tone, label: capital(filters.tone) });
  return chips;
}

/** Voices whose accent the source confirmed (or that no check disagreed with); the others wait behind the page's toggle. */
export const hideUnverified = (voices: VoiceLibraryEntry[]): VoiceLibraryEntry[] => voices.filter((v) => v.accent.verified);
export const unverifiedCount = (voices: VoiceLibraryEntry[]): number => voices.filter((v) => !v.accent.verified).length;
