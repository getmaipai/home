import { sharedMusicBrainzClient } from "@/lib/media/musicbrainzMatch";
import type { LookupResultShape, LookupRow } from "@/lib/retrieval/lookup";
import { runPlugin } from "@/lib/plugins";
import type { PersonRow } from "@/types";

export type SearchKind = "screen" | "music" | "book" | "product" | "general";
export function parseSearchKind(value: unknown): SearchKind {
  return value === "screen" || value === "music" || value === "book" || value === "product" ? value : "general";
}

export interface TypedSourceDeps {
  actor?: PersonRow;
  runPackage?: typeof runPlugin;
  media?: (query: string) => Promise<{ title: string; cast: string[]; director?: string | null; source: string } | null>;
  music?: (query: string) => Promise<LookupRow[]>;
  book?: (query: string) => Promise<LookupRow[]>;
}

function row(title: string, url: string | null, snippet: string | null, source_label: string): LookupRow {
  return { title, url, snippet, source_label };
}

async function mediaLookup(query: string): Promise<{ title: string; cast: string[]; director?: string | null; source: string } | null> {
  return null;
}

async function bookLookup(query: string): Promise<LookupRow[]> {
  return [];
}

async function musicLookup(query: string): Promise<LookupRow[]> {
  const recordings = await sharedMusicBrainzClient().searchRecordings(query, 5);
  return recordings.filter((item) => typeof item.title === "string" && item.title.length > 0).map((item) => {
    const artists = (item["artist-credit"] ?? []).map((credit) => credit.artist?.name).filter((name): name is string => Boolean(name));
    return row(item.title!, item.id ? `https://musicbrainz.org/recording/${item.id}` : null, artists.length ? artists.join(", ") : null, "MusicBrainz");
  });
}

export async function lookupTypedSource(kind: SearchKind, query: string, deps: TypedSourceDeps = {}): Promise<LookupResultShape | null> {
  if (kind === "screen") {
    let result = deps.media ? await deps.media(query) : await mediaLookup(query);
    if (!deps.media && deps.actor) {
      const outcome = await (deps.runPackage ?? runPlugin)("media-lookup", deps.actor, { title: query });
      if (outcome.ok) result = outcome.value as unknown as typeof result;
    }
    if (!result) return null;
    return { text: `${result.title}${result.director ? `, directed by ${result.director}` : ""}${result.cast.length ? `. Cast: ${result.cast.join(", ")}` : ""}.`, rows: [row(result.title, null, result.cast.length ? `Cast: ${result.cast.join(", ")}` : result.director ?? null, "Wikidata")] };
  }
  if (kind === "music") {
    const rows = deps.music ? await deps.music(query) : await musicLookup(query);
    return rows.length ? { text: rows.map((item) => `${item.title}${item.snippet ? ` - ${item.snippet}` : ""}`).join("\n"), rows } : null;
  }
  if (kind === "book") {
    let rows = deps.book ? await deps.book(query) : await bookLookup(query);
    if (!deps.book && deps.actor) {
      const outcome = await (deps.runPackage ?? runPlugin)("book-lookup", deps.actor, { query });
      if (outcome.ok) {
        const data = (outcome.value as { data?: { items?: Array<{ title: string; author?: string | null; year?: string | null; url?: string | null }> } }).data;
        rows = (data?.items ?? []).map((item) => row(item.title, item.url ?? null, [item.author, item.year].filter(Boolean).join(" · ") || null, "Library of Congress"));
      }
    }
    return rows.length ? { text: rows.map((item) => `${item.title}${item.snippet ? ` - ${item.snippet}` : ""}`).join("\n"), rows } : null;
  }
  return null;
}
