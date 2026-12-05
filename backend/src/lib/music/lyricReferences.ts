import artistsByGenre from "./referenceArtists.json";
import { measureLyricProfile, type LyricProfile } from "./lyricProfile";

export type ReferenceProfile = { genre: string; songs: number; profile: LyricProfile };
export interface ReferenceDeps {
  fetchJson(url: string): Promise<unknown>;
  lookup(q: { title: string; artist: string; durationS?: number | null }): Promise<{ outcome: "hit"; text: string } | { outcome: "miss" } | { outcome: "refused" }>;
  sleep(ms: number): Promise<void>;
  now(): number;
}

const GENRE_ARTISTS = artistsByGenre as Record<string, string[]>;
const SKIP = /\b(?:live|remix|demo|version|mix|edit)\b/i;
const SEARCH_GAP_MS = 1000;
const MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;

export function genreKeyFor(text: string): string | null {
  const value = text.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
  if (/\b(?:metal|thrash)\b/.test(value)) return "metal";
  if (/\bhard rock\b/.test(value)) return "hard rock";
  if (/\bclassic rock\b/.test(value)) return "classic rock";
  if (/\b(?:hip hop|hiphop|rap)\b/.test(value)) return "hip hop";
  if (/\b(?:synth pop|synthpop|new wave)\b/.test(value)) return "synth-pop";
  for (const key of ["country", "folk", "jazz", "reggae", "pop"] as const) if (new RegExp(`\\b${key}\\b`).test(value)) return key;
  return null;
}

function finite(n: number): number { return Number.isFinite(n) ? n : 0; }
function average(values: number[]): number { return values.length ? values.reduce((a, b) => a + finite(b), 0) / values.length : 0; }
function averageProfiles(profiles: LyricProfile[]): LyricProfile {
  const names = [...new Set(profiles.flatMap((p) => Object.keys(p.sections)))].sort();
  const sections: LyricProfile["sections"] = {};
  for (const name of names) {
    const parts = profiles.map((p) => p.sections[name]).filter((s): s is NonNullable<typeof s> => Boolean(s));
    sections[name] = {
      lines: average(parts.map((s) => s.lines)), syllMean: average(parts.map((s) => s.syllMean)),
      syllSd: average(parts.map((s) => s.syllSd)), rhymeDensity: average(parts.map((s) => s.rhymeDensity)),
      scheme: "",
    };
  }
  return {
    sections, hookRepeat: average(profiles.map((p) => p.hookRepeat)), secondPerson: average(profiles.map((p) => p.secondPerson)),
    concreteNounShare: average(profiles.map((p) => p.concreteNounShare)), wordsPerLine: average(profiles.map((p) => p.wordsPerLine)),
    lineCount: average(profiles.map((p) => p.lineCount)),
  };
}

function recordingRows(value: unknown): unknown[] {
  if (!value || typeof value !== "object") return [];
  const rows = (value as { recordings?: unknown }).recordings;
  return Array.isArray(rows) ? rows : [];
}

export async function buildReferenceProfile(genre: string, deps: ReferenceDeps): Promise<ReferenceProfile | null> {
  const key = genreKeyFor(genre) ?? (Object.hasOwn(GENRE_ARTISTS, genre.toLowerCase().trim()) ? genre.toLowerCase().trim() : null);
  const artists = key ? GENRE_ARTISTS[key] : undefined;
  if (!key || !artists) return null;
  const profiles: LyricProfile[] = [];
  let lookupCount = 0;
  let lastLookupAt: number | null = null;
  let lastFetchAt: number | null = null;
  let refused = false;
  for (const artist of artists.slice(0, 3)) {
    let result: unknown;
    // MusicBrainz allows one request a second and answers 503 to a faster caller (found by the real-network run).
    if (lastFetchAt !== null) await deps.sleep(Math.max(0, SEARCH_GAP_MS - (deps.now() - lastFetchAt)));
    lastFetchAt = deps.now();
    try {
      const url = `https://musicbrainz.org/ws/2/recording?query=artist:%22${encodeURIComponent(artist)}%22&limit=10&fmt=json`;
      result = await deps.fetchJson(url);
    } catch { continue; }
    const seen = new Set<string>();
    let usedForArtist = 0;
    for (const row of recordingRows(result)) {
      if (!row || typeof row !== "object") continue;
      const item = row as { title?: unknown; length?: unknown; "first-release-date"?: unknown };
      if (typeof item.title !== "string") continue;
      const title = item.title.trim();
      if (!title || SKIP.test(title) || seen.has(title.toLowerCase())) continue;
      seen.add(title.toLowerCase());
      if (usedForArtist >= 4 || lookupCount >= 12) break;
      if (lastLookupAt !== null) await deps.sleep(Math.max(0, SEARCH_GAP_MS - (deps.now() - lastLookupAt)));
      lastLookupAt = deps.now();
      lookupCount++;
      usedForArtist++;
      try {
        const durationS = typeof item.length === "number" && Number.isFinite(item.length) && item.length > 0 ? item.length / 1000 : null;
        const outcome = await deps.lookup({ title, artist, durationS });
        if (outcome.outcome === "refused") { refused = true; break; }
        if (outcome.outcome === "hit" && typeof outcome.text === "string") profiles.push(measureLyricProfile(outcome.text));
      } catch { /* A failed lookup adds no profile. */ }
    }
    if (refused || lookupCount >= 12) break;
  }
  if (profiles.length < 3) return null;
  return { genre: key, songs: profiles.length, profile: averageProfiles(profiles) };
}

export class ReferenceStore {
  constructor(private readonly io: { read(): string | null; write(text: string): void }) {}
  get(genre: string, nowMs: number): ReferenceProfile | null {
    const raw = this.io.read();
    if (!raw) return null;
    try {
      const parsed = JSON.parse(raw) as { savedAt?: unknown; ref?: unknown };
      if (typeof parsed.savedAt !== "number" || nowMs - parsed.savedAt > MAX_AGE_MS || parsed.savedAt > nowMs) return null;
      const ref = parsed.ref as ReferenceProfile | undefined;
      if (!ref || ref.genre !== genre || typeof ref.songs !== "number" || !ref.profile || typeof ref.profile !== "object") return null;
      return ref;
    } catch { return null; }
  }
  put(genre: string, ref: ReferenceProfile, nowMs: number): void {
    const safe: ReferenceProfile = { genre, songs: ref.songs, profile: averageProfiles([ref.profile]) };
    this.io.write(JSON.stringify({ savedAt: nowMs, ref: safe }));
  }
}
