// VOICES-10: the voice library over every source. The browser and the routes call only these functions; a source is an adapter
// (`vctkSource`, `packVoiceSources`, a test's fake) and nothing here knows what a corpus is.
import { VoiceLibraryEntry as EntrySchema } from "@maipai/spec/gen/ts/voice-library-entry.js";
import { packVoiceSources } from "@/lib/voiceSources/packSource";
import { vctkSource } from "@/lib/voiceSources/vctkSource";
import { VoiceSourceError, type VoiceClip, type VoiceLibraryEntry, type VoiceSource } from "@/lib/voiceSources/types";

export { VoiceSourceError } from "@/lib/voiceSources/types";
export type { VoiceClip, VoiceLibraryEntry, VoiceSource } from "@/lib/voiceSources/types";

/** The sources in use now: the community VCTK collection, then every installed voice package that lists clips. */
export function voiceSources(): VoiceSource[] { return [vctkSource, ...packVoiceSources()]; }

export interface VoiceLibrarySourceInfo { id: string; corpus: string; licence: string; attribution: string; count: number }
export interface VoiceLibraryListing { entries: VoiceLibraryEntry[]; sources: VoiceLibrarySourceInfo[] }

/** The hub path the browser plays an entry from. */
export const clipUrl = (id: string): string => `/api/voice/library/sample?path=${encodeURIComponent(id)}`;

/** Recommended voices first, then by country and name, so the order is the same on every screen. */
export function compareEntries(a: VoiceLibraryEntry, b: VoiceLibraryEntry): number {
  return Number(b.recommended) - Number(a.recommended) || (a.country_name ?? "ZZZ").localeCompare(b.country_name ?? "ZZZ") || a.name.localeCompare(b.name);
}

/** Every source's voices in the shared shape. A source that cannot list (offline, say) is skipped and the rest still show; only when every source fails does this throw. */
export async function listVoiceLibrary(sources: VoiceSource[] = voiceSources()): Promise<VoiceLibraryListing> {
  const settled = await Promise.allSettled(sources.map(async (source) => ({ source, entries: await source.list() })));
  const entries: VoiceLibraryEntry[] = [];
  const seen = new Set<string>();
  let failures = 0;
  for (const [i, result] of settled.entries()) {
    if (result.status === "rejected") { failures++; console.error(`[voice] source ${sources[i]!.id} could not list`, result.reason); continue; }
    for (const row of result.value.entries) {
      const parsed = EntrySchema.safeParse({ ...row, clip: { ...row.clip, url: clipUrl(row.id) } });
      if (!parsed.success || !row.id.startsWith(`${result.value.source.id}/`) || seen.has(row.id)) { console.error(`[voice] source ${result.value.source.id}: dropped an entry that is not valid or is a duplicate`); continue; }
      seen.add(row.id);
      entries.push(parsed.data);
    }
  }
  if (failures === sources.length && failures > 0) throw new Error("no voice source could list");
  entries.sort(compareEntries);
  const info = new Map<string, VoiceLibrarySourceInfo>();
  for (const entry of entries) {
    const held = info.get(entry.source.id);
    if (held) held.count++;
    else info.set(entry.source.id, { id: entry.source.id, corpus: entry.source.corpus, licence: entry.licence, attribution: entry.attribution, count: 1 });
  }
  return { entries, sources: [...info.values()] };
}

const sourceFor = (id: string, sources: VoiceSource[]): VoiceSource | null => sources.find((source) => id.startsWith(`${source.id}/`)) ?? null;

/** One entry by its full id, asking only the source it belongs to. */
export async function findVoiceEntry(id: string, sources: VoiceSource[] = voiceSources()): Promise<VoiceLibraryEntry | null> {
  const source = sourceFor(id, sources);
  if (!source) return null;
  return (await source.list()).find((entry) => entry.id === id) ?? null;
}

/** The audio for an entry id. Throws a `VoiceSourceError` with the status to answer: 400 for an id no source owns, 404 for a voice the source lacks. */
export async function voiceLibraryClip(id: string, sources: VoiceSource[] = voiceSources()): Promise<VoiceClip> {
  const source = sourceFor(id, sources);
  if (!source) throw new VoiceSourceError(400, "Invalid voice sample path.");
  const clip = await source.clip(id);
  if (!clip) throw new VoiceSourceError(404, "That voice is not in the library.");
  return clip;
}
