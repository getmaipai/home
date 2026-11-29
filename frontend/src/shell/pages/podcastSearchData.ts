// SEARCH-SAME-01: one definition of what a Podcasts search asks for and where each result goes, used by the Search page and by the search box in the header,
// so both show the same results in the same order. Episodes of shows you follow come first, then shows, then categories.
import { api } from "@/lib/api";

export type SearchRow = { id: string; title: string; channel?: string; author?: string; thumbnail?: string | null; feed_url?: string; summary?: string; remote?: boolean; followed?: boolean; action_label?: string };

export const searchParams = (words: string, shelf: "shows" | "episodes" | "categories") => ({ q: words, query: words, scope: "search", shelf });

export async function fetchPodcastSearch(words: string): Promise<{ episodes: SearchRow[]; shows: SearchRow[]; categories: SearchRow[] }> {
  const ask = (shelf: "shows" | "episodes" | "categories") => api.appData<SearchRow[]>("podcasts", "directory", searchParams(words, shelf)).then((rows) => (Array.isArray(rows) ? rows : [])).catch(() => [] as SearchRow[]);
  const [episodes, shows, categories] = await Promise.all([ask("episodes"), ask("shows"), ask("categories")]);
  return { episodes, shows, categories };
}

/** Where a result opens, as an address (the page navigates to the same places). */
export const showHref = (row: SearchRow): string => `/apps/podcasts/show?id=${encodeURIComponent(row.feed_url || row.id)}`;
export const episodeHref = (row: SearchRow): string => (row.remote ? showHref(row) : `/apps/podcasts/episode?id=${encodeURIComponent(row.id)}`);
export const categoryHref = (row: SearchRow): string => `/apps/podcasts/search?genre=${encodeURIComponent(row.id)}&category=${encodeURIComponent(row.title)}`;
