// MP-U2: what the song list decides without drawing anything: which rows a filter chip and the search box leave, how the style line
// splits into tags, how long a row reads, and what the take strip offers. The hub returns one card per song; a song asked for as
// several takes is already one card whose versions are the takes (MP-05), so nothing here regroups.
import type { MusicCard, MusicVersion, SavedSound } from "@/lib/musicApi";
import { trackIsPlayable, type Track } from "@/shell/music/musicQueue";

export type LibraryFilter = "all" | "songs" | "sounds";
export type LibrarySort = "newest" | "oldest" | "az";
export type LibraryRow = { kind: "song"; key: string; card: MusicCard } | { kind: "sound"; key: string; sound: SavedSound };

/** The hub answers one tile instead of any locked song: no id, no title, nothing to read. */
export const isLockedTile = (card: unknown): card is { locked: true; making: boolean } => !!card && typeof card === "object" && (card as { locked?: unknown }).locked === true;

export const isMaking = (card: MusicCard): boolean => card.state === "queued" || card.state === "running";

/** `3:07`, or an empty string when the length is not known. */
export function clockOf(seconds: number | null | undefined): string {
  if (!seconds || seconds <= 0 || !Number.isFinite(seconds)) return "";
  const whole = Math.round(seconds);
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, "0")}`;
}

/** The style line as tags: split on commas, trimmed, no empties, no repeats, at most `max`. A line with no comma stays whole. */
export function styleTags(description: string | null | undefined, max = 8): string[] {
  const seen = new Set<string>();
  const tags: string[] = [];
  for (const part of (description ?? "").split(/[,;\n]/)) {
    const tag = part.replace(/\s+/g, " ").trim();
    if (!tag || seen.has(tag.toLowerCase())) continue;
    seen.add(tag.toLowerCase());
    tags.push(tag);
    if (tags.length >= max) break;
  }
  return tags;
}

/** The takes of one card, in order, each with the label the hub gave it; empty for a song with one version. */
export function takeStrip(card: MusicCard): Array<{ id: string; number: number; label: string; seed: number | null }> {
  if (!card.takes || card.versions.length < 2) return [];
  return card.versions.map((version: MusicVersion, index: number) => ({ id: version.id, number: index + 1, label: version.label, seed: version.seed ?? null }));
}

/** The version a row plays: the chosen take when it is still there, else the current version, else the newest. */
export function playableVersion(card: MusicCard, takeId?: string | null): MusicVersion | undefined {
  return card.versions.find((version) => version.id === takeId) ?? card.versions.find((version) => version.id === card.current_id) ?? card.versions.at(-1);
}

const norm = (text: string): string => text.toLowerCase().replace(/\s+/g, " ").trim();

/** One list from the songs and the saved sounds, filtered by the chip and the search words (title, style line, any tag).
 * The hub's one locked tile is never a row: it has nothing to read (see `isLockedTile`). */
export function libraryRows(cards: readonly MusicCard[], sounds: readonly SavedSound[], filter: LibraryFilter, query: string): LibraryRow[] {
  const q = norm(query);
  const songRows: LibraryRow[] = filter === "sounds" ? [] : cards.filter((card) => !isLockedTile(card) && !card.sound && (!q || norm(`${card.title ?? ""} ${card.description ?? ""}`).includes(q))).map((card) => ({ kind: "song", key: card.id, card }));
  const soundRows: LibraryRow[] = filter === "songs" ? [] : sounds.filter((sound) => !q || norm(sound.title).includes(q)).map((sound) => ({ kind: "sound", key: `sound-${sound.id}`, sound }));
  return [...songRows, ...soundRows];
}

/** The rows in the chosen order: songs by when they started or by title (case-insensitive), then the sounds in their given order. Stable. */
export function sortRows(rows: readonly LibraryRow[], sort: LibrarySort): LibraryRow[] {
  const songs = rows.filter((row): row is Extract<LibraryRow, { kind: "song" }> => row.kind === "song");
  const rest = rows.filter((row) => row.kind !== "song");
  const started = (row: Extract<LibraryRow, { kind: "song" }>) => row.card.started_at ?? 0;
  const ordered = [...songs].sort(sort === "az" ? (a, b) => (a.card.title ?? "").localeCompare(b.card.title ?? "", undefined, { sensitivity: "base" })
    : sort === "oldest" ? (a, b) => started(a) - started(b) : (a, b) => started(b) - started(a));
  return [...ordered, ...rest];
}

/** How many rows each chip holds, counted the way `libraryRows` lists them (no locked tile, no sound card among the songs). */
export function libraryCounts(cards: readonly MusicCard[], sounds: readonly SavedSound[]): { all: number; songs: number; sounds: number } {
  const songs = cards.filter((card) => !isLockedTile(card) && !card.sound).length;
  return { all: songs + sounds.length, songs, sounds: sounds.length };
}

/** The track a song plays as: the chosen take (or the current version), its style line, cover, words and the ids the waveform route needs.
 * Null when the song has nothing to play yet. A locked tile never reaches here (it is not a card). */
export function trackOf(card: MusicCard, takeId: string | null | undefined, untitled: string): Track | null {
  const version = playableVersion(card, takeId);
  if (!version) return null;
  const take = takeStrip(card).find((one) => one.id === version.id);
  const lyrics = card.lyrics?.trim() && card.lyrics.trim() !== "[Instrumental]" ? card.lyrics : undefined;
  return {
    key: version.id, url: version.url, ...(version.media_id ? { mediaId: version.media_id } : {}), title: `${card.title ?? untitled}${take ? ` (${take.label})` : ""}`,
    ...(styleTags(card.description, 3).length ? { subtitle: styleTags(card.description, 3).join(", ") } : {}),
    artworkUrl: card.cover_url, songId: card.id, jobId: card.id, duration: card.duration_s,
    state: card.state, hasFile: version.has_file ?? false, mediaType: version.media_type ?? "audio/mp4",
    ...(lyrics ? { lyrics } : {}), ...(card.timed_lyrics?.length ? { timed: card.timed_lyrics } : {}),
  };
}

/** The songs a list plays one after another: every finished song row that has a version, in the order shown, each as the take chosen on its row. */
export function queueOf(rows: readonly LibraryRow[], takes: Readonly<Record<string, string>>, untitled: string, canPlayType?: (type: string) => string): Track[] {
  return rows.flatMap((row) => (row.kind === "song" ? [trackOf(row.card, takes[row.card.id], untitled)] : []))
    .filter((one): one is Track => !!one && (canPlayType ? trackIsPlayable(one, canPlayType) : trackIsPlayable(one)));
}
