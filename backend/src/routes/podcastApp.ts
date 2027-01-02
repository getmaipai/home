// MEDIA-PODCASTS-01: the Podcasts routes that sit beside the shared media-app ones (data, progress, queue). Everything under
// /api/plugins/podcasts; adults and admins only where noted. The shows an admin follows live in `feeds` (purpose podcast) and `media_sources`.
import { findFeedByUrl } from "@/lib/shelf/feedStore";
import { sourceRowForFeed } from "@/lib/media/podcasts";
import type { Context } from "hono";
import { allowedSources, artworkUrl, queryItems, readableIn } from "@/lib/media/appHost";
import { correctedStamp, getProgress, percentOf, writeProgress } from "@/lib/media/progress";
import { coerceNumber } from "@/lib/media/appHost";
import { queuePodcastAutoRules, getPodcastTranscript, pollPodcastNow, saveEpisode, subscribePodcast, importOpml, exportOpml, unsaveEpisode, updatePodcastSource } from "@/lib/media/podcasts";
import { jsonBody } from "@/lib/validation";
import { onSharedScreen } from "@/lib/media/webWatch";
import { gateMediaApp } from "@/middleware/mediaAppGate";
import { apiRouter, refuseWith } from "@/lib/openapi";
import { requireAuth } from "@/middleware/auth";
import type { PersonRow } from "@/types";
import { mediaBandOf } from "@/lib/media/band";
import { getHouseholdSettingValue } from "@/lib/settings";
import { minorQueryHit } from "@/lib/retrieval/minorQueryCheck";
import { deleteCollection, resolveCollection } from "@/lib/media/collections";
import { personFilters, saveFilter, viewOf } from "@/lib/media/podcastFilters";
import { setShowRate, showRateOf } from "@/lib/media/podcastRates";
import { artProxyAddress, searchEpisodesDirectory, directoryAllowed, podcastDirectoryStatus, fetchDirectoryArt, searchDirectory, topShows, topShowsForGenre, PODCAST_GENRES, directoryShowForFeed } from "@/lib/media/podcastDirectory";
import { podcastSnipLabel, podcastSnipRowsForRoute } from "@/lib/media/podcastApp";
import { podcastGenreArt } from "@/lib/media/podcastGenreArt";
import { searchItemIds, pageItems, cursorOf } from "@/lib/media/scale";
import type { MediaItem } from "@/lib/media/model";
import { previewEpisodeAddress, previewPodcastFeed, previewedEpisodes } from "@/lib/media/podcasts";
import { guardedFetch, type DnsLookup } from "@maipai/core/src/ssrfGuard";
import { lookup } from "node:dns/promises";
import { mediaItems } from "@/db/schema";
import { mediaSources, mediaProductions } from "@/db/schema";
import { db } from "@/db";
import { eq, inArray } from "drizzle-orm";
import { isOwnerOrAdmin } from "@/lib/access";
import { setShowAutoSave, setShowPlayed, showSaveRows, episodeFields, episodeSortOf, followPodcast, isFollowed, orderEpisodes, seasonsOf, setPlayed, unfollowPodcast, type SortableEpisode } from "@/lib/media/podcastParity";
import { NOT_AVAILABLE_HERE } from "@/lib/notAvailable";
import { autoPrepareEpisode, episodeWatchStatus, requestEpisodeAnalysis, retryWatchEpisode, showWatchState } from "@/lib/media/podcastWatch";
import { episodeAdInfo, recordAdSkip } from "@/lib/media/podcastAdStats";
import { localSkipChoice, setLocalSkip, skipPlanFor, playbackSkipPlanFor, segmentReviewFor, podcastSkipSummary, correctPodcastSegment, reportMissingPodcastAd, podcastSkipAction, canAnalyseEpisode, pollPodcastSegments, queuePodcastRows, cancelPodcastProcessing, backfillPodcastShow } from "@/lib/media/podcastSegments";
import { isChildBand } from "@/lib/audience";


type DirectoryRow = { id: string; title: string; author: string; summary: string; thumbnail: string | null; feed_url: string; action_label?: string };

/** The Find shows rows for the page's shelf: the search when words are typed, else Apple's top list. Not allowed, or no answer, is an empty list (the page says so). */
/** The feed source this home already has for a feed address: found by the source's own address or, for a followed show, through its feed record. */
function sourceForFeedAddress(address: string) {
  const byUrl = db.select().from(mediaSources).where(eq(mediaSources.url, address)).all().find((row) => row.kind === "feed" && !row.deletedAt);
  if (byUrl) return byUrl;
  const feed = findFeedByUrl(address);
  const row = feed ? sourceRowForFeed(feed.id) : undefined;
  return row && row.kind === "feed" && !row.deletedAt ? row : undefined;
}

/** A show page opened by feed address (a Top Shows tile) shows the followed show's own stored episodes when the person follows it, not a temporary preview. */
export function followedIdFor(person: PersonRow, id: string): string {
  if (!/^https?:\/\//i.test(id)) return id;
  const source = sourceForFeedAddress(id);
  return source && allowedSources(person).some((row) => row.id === source.id) ? source.id : id;
}

/** SEARCH-EP-01: words typed into Search, folded to plain lower-case letters and digits (accents and punctuation do not matter). */
export const searchTokens = (text: string): string[] => text.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLocaleLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);

/** Episodes of followed shows that hold every typed word in their title, show name or notes, best match first (title words, then show name, then notes), newest first within a rank. */
export function searchStoredEpisodes<T extends { title: string; description?: string | null; artist?: string | null; subtitle?: string | null; external?: { published_at?: string | null } | null; added_at: string }>(items: readonly T[], words: string): T[] {
  const tokens = searchTokens(words);
  if (tokens.length === 0) return [];
  const ranked: Array<{ item: T; score: number; at: string }> = [];
  for (const item of items) {
    const title = searchTokens(item.title).join(" ");
    const show = searchTokens(`${item.artist ?? ""} ${item.subtitle ?? ""}`).join(" ");
    const notes = searchTokens(item.description ?? "").join(" ");
    const all = `${title} ${show} ${notes}`;
    if (!tokens.every((token) => all.includes(token))) continue;
    const inTitle = tokens.filter((token) => title.includes(token)).length;
    const inShow = tokens.filter((token) => show.includes(token)).length;
    ranked.push({ item, score: inTitle * 3 + inShow * 2 + (title.includes(tokens.join(" ")) ? 5 : 0), at: String(item.external?.published_at ?? item.added_at) });
  }
  return ranked.sort((x, y) => y.score - x.score || y.at.localeCompare(x.at)).map((entry) => entry.item);
}

export async function podcastDirectoryRows(person: PersonRow, q: string, scope = "search", shelf?: string, kind?: string, genreId?: string): Promise<DirectoryRow[]> {
  if (scope === "opml-import" || scope === "opml-export") {
    if (!isOwnerOrAdmin(person) || mediaBandOf(person) !== "adult") return [];
    const row = scope === "opml-import" ? { id: "import", title: "Bring in shows from another app" } : { id: "export", title: "Export the show list (OPML)", url: "/api/plugins/podcasts/opml/export.opml", name: "podcasts.opml" };
    return [row as unknown as DirectoryRow];
  }
  // APPS-PARITY: the Search page's Shows and Episodes shelves ask separately, and the Shows / Episodes chip (`kind`) switches the other one off.
  if (scope === "search" && (shelf === "episodes" || shelf === "shows" || shelf === "categories") && kind && kind !== "all" && kind !== shelf) return [];
  const band = mediaBandOf(person);
  const allowed = directoryAllowed({ band }, { enabled: getHouseholdSettingValue("podcasts.directory.enabled") === true, teens: getHouseholdSettingValue("podcasts.directory.teens") === true });
  const words = q.trim();
  const admin = (isOwnerOrAdmin(person)) && band === "adult";
  const local = words.length >= 2 ? dedupePodcastShowRows(queryItems(person, "podcasts", { followedOnly: true, limit: 500 }).filter((item) => `${item.artist ?? ""} ${item.subtitle ?? ""}`.toLocaleLowerCase().includes(words.toLocaleLowerCase())).map((item) => ({ id: item.source_id ?? item.id, title: item.artist ?? item.subtitle ?? item.title, author: item.artist ?? "", summary: "In your library", thumbnail: item.artwork ? `/api/media/items/${encodeURIComponent(item.id)}/artwork` : null, feed_url: "", ...(admin ? { action_label: "Listen" } : {}) }))).slice(0, 12) : [];
  if (scope === "search" && words === "") return [];
  // SEARCH-TABS-01: the Categories tab lists the categories whose name holds the typed words; a tap opens that category's top shows.
  if (shelf === "categories") {
    const tokens = searchTokens(words);
    if (tokens.length === 0) return [];
    return PODCAST_GENRES.filter(({ name }) => { const hay = searchTokens(name).join(" "); return tokens.every((token) => hay.includes(token)); })
      .map(({ id, name }) => ({ id, title: name, author: "", summary: "", thumbnail: podcastGenreArt[id] ?? null, feed_url: "" }));
  }
  if (shelf === "episodes") {
    // Episodes of followed shows whose title, notes or show name contain the words, newest first.
    if (words.length < 2) return [];
    // MEDIA-SCALE-01: the full-text index finds the ranked ids (any depth of back catalogue, no scan); the person's own gated query decides which they may read.
    const rankedIds = searchItemIds(words, { kinds: ["podcast_episode"], limit: 200 });
    const readable = rankedIds.length ? queryItems(person, "podcasts", { followedOnly: true, where: inArray(mediaItems.id, rankedIds), limit: rankedIds.length }) : [];
    const rank = new Map(rankedIds.map((id, index) => [id, index]));
    const found = readable.sort((x, y) => (rank.get(x.id) ?? 0) - (rank.get(y.id) ?? 0)).slice(0, 60);
    const stored = found.map((item) => ({ id: item.id, title: item.title, author: item.artist ?? item.subtitle ?? "", summary: [podcastDate(item.external?.published_at ?? item.added_at), item.subtitle ?? item.artist ?? ""].filter(Boolean).join(" · "), thumbnail: item.artwork ? `/api/media/items/${encodeURIComponent(item.id)}/artwork` : null, feed_url: "" })) as unknown as DirectoryRow[];
    // SEARCH-CACHED-01: episodes of shows opened as a preview lately (not followed) are searched too, with the ids their preview pages use.
    const cachedHits = isChildBand(band) ? [] : searchStoredEpisodes(previewedEpisodes().map((entry) => ({ title: entry.episode.title, description: entry.episode.description, artist: entry.show, subtitle: null, external: { published_at: entry.episode.publishedAt }, added_at: entry.episode.publishedAt ?? "", entry })), words).slice(0, 30);
    const cached = cachedHits.map(({ entry }) => ({ id: `${encodeURIComponent(entry.address)}#${entry.index}`, title: entry.episode.title, author: entry.show, summary: [podcastDate(entry.episode.publishedAt), entry.show].filter(Boolean).join(" · "), thumbnail: (() => { const art = directoryShowForFeed(entry.address)?.art; return art ? artProxyAddress(art) : null; })(), feed_url: "" })) as unknown as DirectoryRow[];
    // SEARCH-REMOTE-01: Apple's episode search finds episodes of shows we have never opened; a tap opens that show, whose page lists every episode. Off when the directory is off or the words are unsafe for the person's age.
    const seen = new Set([...stored, ...cached].map((row) => `${searchTokens(row.title).join(" ")}|${searchTokens(row.author).join(" ")}`));
    const remote: DirectoryRow[] = [];
    if (allowed && !minorQueryHit(words, band)) {
      const result = await searchEpisodesDirectory(words);
      if (result.ok) for (const hit of result.episodes) {
        const key = `${searchTokens(hit.title).join(" ")}|${searchTokens(hit.show).join(" ")}`;
        if (seen.has(key)) continue;
        seen.add(key);
        const existing = sourceForFeedAddress(hit.feed_url);
        const art = directoryShowForFeed(hit.feed_url)?.art ?? hit.art;
        remote.push({ id: `remote:${hit.feed_url}`, title: hit.title, author: hit.show, summary: [podcastDate(hit.published), hit.show].filter(Boolean).join(" · "), thumbnail: art ? artProxyAddress(art) : null, feed_url: hit.feed_url, ...(existing ? { followed: true } : {}), remote: true } as DirectoryRow);
      }
    }
    return [...stored, ...cached, ...remote];
  }
  const deniedSearch = words !== "" && !allowed;
  const unsafeSearch = words !== "" && minorQueryHit(words, band);
  if (scope === "search" && shelf === "shows" && (deniedSearch || unsafeSearch)) return [];
  if (deniedSearch || unsafeSearch) return local;
  if ((scope === "top" || scope === "genre" || scope === "trending") && !allowed) return [];
  const result = scope === "top" || scope === "trending" ? await topShows() : scope === "genre" && PODCAST_GENRES.some((genre) => genre.id === genreId) ? await topShowsForGenre(genreId) : words !== "" ? await searchDirectory(words) : { ok: true as const, shows: [] };
  if (!result.ok) return local;
  const directory = result.shows.map((show) => {
    const existing = sourceForFeedAddress(show.feed_url);
    const followed = existing ? isFollowed(existing as never) : false;
    return { id: existing?.id ?? show.id, title: show.title, author: show.author, summary: show.genre ?? "", thumbnail: artProxyAddress(show.art), feed_url: show.feed_url, followed, ...(admin ? { action_label: followed ? "Following" : "Follow" } : {}) };
  });
  return shelf === "shows" ? directory : [...local, ...directory];
}

/** The genre id of each followed show (one entry per show), read from its newest stored episode. */
function followedGenreIds(person: PersonRow): string[] {
  const sources = allowedSources(person).filter((row) => row.kind === "feed" && isFollowed(row));
  const items = sources.flatMap((source) => queryItems(person, "podcasts", { where: eq(mediaItems.sourceId, source.id), limit: 1 }));
  return items.map((item) => {
    const externalGenre = (item.external as (typeof item.external & { genre_id?: string }) | null)?.genre_id;
    const match = typeof externalGenre === "string" ? externalGenre : null;
    if (match && PODCAST_GENRES.some((genre) => genre.id === match)) return match;
    return PODCAST_GENRES.find((genre) => genre.name.toLocaleLowerCase() === (item.genre ?? "").toLocaleLowerCase())?.id;
  }).filter((id): id is string => !!id);
}

/** Purpose-built rows for the discovery shelves and genre picker, sharing the existing directory data id. */
export async function podcastDiscoveryRows(person: PersonRow, scope: string, genreId?: string): Promise<unknown[]> {
  if (scope === "status") {
    const status = podcastDirectoryStatus({ band: mediaBandOf(person) }, { enabled: getHouseholdSettingValue("podcasts.directory.enabled") === true, teens: getHouseholdSettingValue("podcasts.directory.teens") === true });
    return [{ ...status, available: true, admin: isOwnerOrAdmin(person) && mediaBandOf(person) === "adult" }];
  }
  const band = mediaBandOf(person);
  const enabled = directoryAllowed({ band }, { enabled: getHouseholdSettingValue("podcasts.directory.enabled") === true, teens: getHouseholdSettingValue("podcasts.directory.teens") === true });
  if (!enabled) return [];
  if (scope === "categories") {
    const palette = ["#B02A4C", "#BF4E12", "#8F6A06", "#26754E", "#185F90", "#4B3D98", "#7E2A76", "#3E5766"];
    const counts = new Map<string, number>();
    for (const id of followedGenreIds(person)) counts.set(id, (counts.get(id) ?? 0) + 1);
    return PODCAST_GENRES.map(({ id, name }, index) => ({ id, title: name, name, color: palette[index % palette.length], thumbnail: podcastGenreArt[id], summary: String(counts.get(id) ?? 0), feed_url: "" }));
  }
  if (scope === "trending") {
    const [top, local] = await Promise.all([podcastDirectoryRows(person, "", "top", "shows"), Promise.resolve(podcastMostPlayedRows(person))]);
    return [...local, ...dedupeDirectoryRows(top)];
  }
  if (scope === "genre") return podcastDirectoryRows(person, "", "genre", "shows", undefined, genreId);
  if (scope === "recommended") {
    const sources = allowedSources(person).filter((row) => row.kind === "feed" && isFollowed(row));
    const genreIds = new Set(followedGenreIds(person));
    const recommendations = genreIds.size ? (await Promise.all([...genreIds].map((genreId) => podcastDirectoryRows(person, "", "genre", "shows", undefined, genreId)))).flat() : await podcastDirectoryRows(person, "", "top", "shows");
    const followed = new Set(sources.map((source) => source.url));
    return dedupeDirectoryRows(recommendations).filter((row) => !followed.has(row.feed_url));
  }
  return [];
}

/** Dedupe library rows by their feed/source identity, not by episode title. */
export function dedupePodcastShowRows<T extends { id?: string; feed_url?: string; title?: string; channel?: string | null }>(rows: readonly T[]): T[] {
  const seen = new Set<string>();
  // A feed is one show by its address. A show made here has none: the same title and label is one show to a person, however many were made.
  return rows.filter((row) => { const key = row.feed_url || (row.title ? `made:${row.title.trim().toLocaleLowerCase()}|${row.channel ?? ""}` : row.id) || ""; if (!key || seen.has(key)) return false; seen.add(key); return true; });
}

function dedupeDirectoryRows(rows: DirectoryRow[]): DirectoryRow[] {
  const seen = new Set<string>();
  return rows.filter((row) => { const key = row.feed_url || row.id; if (seen.has(key)) return false; seen.add(key); return true; });
}

/** Most-played follows the signed-in person's progress only. */
function podcastMostPlayedRows(person: PersonRow): DirectoryRow[] {
  const sources = allowedSources(person).filter((row) => row.kind === "feed");
  const counts = new Map<string, number>();
  for (const source of sources) for (const item of queryItems(person, "podcasts", { where: eq(mediaItems.sourceId, source.id), limit: 500 })) {
    const progress = getProgress(person.id, item.id);
    if (progress && (progress.plays > 0 || progress.finishes > 0 || ("seconds" in progress.position && progress.position.seconds > 0))) counts.set(source.id, (counts.get(source.id) ?? 0) + Math.max(1, progress.plays, progress.finishes));
  }
  return sources.filter((source) => counts.has(source.id)).sort((a, b) => (counts.get(b.id) ?? 0) - (counts.get(a.id) ?? 0)).map((source) => {
    const item = queryItems(person, "podcasts", { where: eq(mediaItems.sourceId, source.id), limit: 1 })[0];
    return { id: source.id, title: source.label, author: item?.artist ?? "", summary: "Most played in your library", thumbnail: item?.artwork ? `/api/media/items/${encodeURIComponent(item.id)}/artwork` : null, feed_url: source.url ?? "" };
  });
}

/** The transcript reader's rows, {start_s, text}: what is stored or published for an episode this person can read; a child, a missing episode or no transcript gives none. */
export async function podcastTranscriptRows(person: PersonRow, id: string): Promise<Array<{ start_s: number; text: string }>> {
  const result = await getPodcastTranscript(person, id, undefined, false);
  return result.ok && result.value.transcript ? result.value.transcript.segments.map((segment) => ({ start_s: segment.start_s, text: segment.text })) : [];
}

/** One existing directory data id serves both directory previews and followed show details. */
export async function podcastShowRows(person: PersonRow, given: string, scope: string): Promise<unknown[]> {
  const id = followedIdFor(person, given);
  const adult = mediaBandOf(person) === "adult";
  const canFollow = adult && isOwnerOrAdmin(person);
  const source = allowedSources(person).find((row) => row.id === id && (row.kind === "feed" || row.kind === "production"));
  if (source) {
    const items = queryItems(person, "podcasts", { where: eq(mediaItems.sourceId, source.id), limit: 3000 }).sort((a, b) => (b.external?.published_at ?? "").localeCompare(a.external?.published_at ?? ""));
    const first = items[0];
    const production = source.kind === "production" && source.production_id ? db.select().from(mediaProductions).where(eq(mediaProductions.id, source.production_id)).get() : null;
    const show = production?.show ? JSON.parse(production.show) as { schedule?: { every: string; at: string } | null; state?: { stage?: string } | null } : null;
    const scheduleLabel = show?.schedule ? ` · ${show.schedule.every === "1d" ? "Daily" : "Weekly"} at ${show.schedule.at}` : "";
    return [{ id: source.id, title: source.label, author: source.kind === "production" ? "Made here" : first?.artist ?? "", genre: first?.genre ?? "", description: `${source.kind === "production" ? `Made here${scheduleLabel}` : first?.description ?? ""}`, thumbnail: first ? `/api/media/items/${encodeURIComponent(first.id)}/artwork` : null, followed: isFollowed(source), can_follow: source.kind === "feed" && canFollow, feed_url: source.url ?? "", ...(source.kind === "feed" && canFollow ? { playback: { speed: source.speed ?? null, skip_intro_s: source.skip_intro_s ?? 0, skip_outro_s: source.skip_outro_s ?? 0, keep_latest: source.auto.save === "audio" ? source.auto.keep_latest ?? null : null } } : {}), ...(source.kind === "production" ? { production_id: source.production_id, stage: show?.state?.stage ?? null, action_label: production?.ownerPersonId === person.id ? show?.state?.stage && show.state.stage !== "done" ? "Making today's episode" : "Make today's episode" : undefined } : {}) }];
  }
  if (mediaBandOf(person) === "child") return [];
  const address = id;
  if (!directoryShowForFeed(address)) return [];
  const result = await previewPodcastFeed(person, address);
  if (!result.ok) return [];
  const show = result.value.show;
  const directory = directoryShowForFeed(address);
  const existing = sourceForFeedAddress(address);
  const followed = existing ? isFollowed(existing as never) : false;
  return [{ id: existing?.id ?? address, title: show.title || directory?.title, author: show.author || directory?.author, genre: directory?.genre ?? "", description: show.description, thumbnail: directory?.art ? artProxyAddress(directory.art) : null, followed, can_follow: canFollow && !followed, feed_url: address }];
}

function podcastDate(value: string | null | undefined): string {
  if (!value) return "";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "" : new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" }).format(date);
}

export interface ShowEpisodeOptions { sort?: unknown; season?: unknown; /** MEDIA-SCALE-01: rows to return and the position to start after (a cursor from the last row of the page before). */ limit?: unknown; after?: unknown; filter?: unknown }

type Shown = SortableEpisode & { row: Record<string, unknown> };

/** The rows a followed show's stored episodes draw, with the queue, played and skip fields each carries (one pass for the whole set). */
function shownFromItems(person: PersonRow, source: ReturnType<typeof allowedSources>[number], items: MediaItem[]): Shown[] {
  const newest = items.slice().sort((x, y) => (y.external?.published_at ?? "").localeCompare(x.external?.published_at ?? ""))[0];
  const showArt = newest ? artworkUrl(newest) : null;
  const fields = episodeFields(person, items);
  return items.map((item) => ({
    id: item.id, published: item.external?.published_at ?? item.added_at, season: item.season, episode: item.episode,
    row: { ...fields.get(item.id), id: item.id, title: item.title, meta: [podcastDate(item.external?.published_at ?? item.added_at), source.label].filter(Boolean).join(" · "), summary: item.description ?? "", description: item.description?.slice(0, 140) ?? "", date: source.kind === "production" ? item.added_at.slice(0, 10) : podcastDate(item.external?.published_at), duration_s: item.duration_s ?? 0, thumbnail: artworkUrl(item) ?? showArt, progress: 0, followed: true, can_act: true, ...(source.kind === "production" ? { action_label: "Made here" } : {}) },
  }));

}

/** The show's episodes for the page, ordered by Latest, Top or Seasons (PODCAST-PARITY-01). A followed show's rows carry the queue and played fields; a preview's do not. */
async function showEpisodes(person: PersonRow, given: string): Promise<Shown[]> {
  const id = followedIdFor(person, given);
  const source = allowedSources(person).find((row) => row.id === id && (row.kind === "feed" || row.kind === "production"));
  if (source) return shownFromItems(person, source, queryItems(person, "podcasts", { where: eq(mediaItems.sourceId, source.id), limit: 3000 }));
  if (mediaBandOf(person) === "child" || !directoryShowForFeed(id)) return [];
  const result = await previewPodcastFeed(person, id);
  if (!result.ok) return [];
  const directory = directoryShowForFeed(id);
  const artwork = directory?.art ? artProxyAddress(directory.art) : null;
  return result.value.show.episodes.map((episode, index) => ({
    id: `${encodeURIComponent(id)}#${index}`, published: episode.publishedAt ?? "", season: episode.season, episode: episode.episode,
    row: { id: `${encodeURIComponent(id)}#${index}`, title: episode.title, meta: [podcastDate(episode.publishedAt), result.value.show.title].filter(Boolean).join(" · "), summary: episode.description ?? "", description: episode.description.slice(0, 140), date: podcastDate(episode.publishedAt), duration_s: episode.durationS ?? 0, thumbnail: artwork, progress: 0, followed: false, can_act: false, kind: "podcast_episode" },
  }));
}

/** One page of a show's episodes in Latest or Oldest order, each row carrying `cursor` (its position) and `year`; null when this show cannot be paged here. */
async function pagedShowEpisodes(person: PersonRow, given: string, sort: "latest" | "oldest", limit: number, after: string | null): Promise<unknown[] | null> {
  const id = followedIdFor(person, given);
  const source = allowedSources(person).find((row) => row.id === id && (row.kind === "feed" || row.kind === "production"));
  if (source) {
    const page = pageItems(person, "podcasts", { where: eq(mediaItems.sourceId, source.id), sort: sort === "latest" ? "newest" : "oldest", after, limit });
    return shownFromItems(person, source, page.items).map((entry, index) => ({ ...entry.row, year: String(entry.published ?? "").slice(0, 4), cursor: cursorOf(page.items[index]!) }));
  }
  // A show that is not followed lives in the preview held in memory: its pages are places in that list, so the cursor is a place.
  const shown = await showEpisodes(person, id);
  if (shown.length === 0) return null;
  const ordered = orderEpisodes(person.id, shown, sort, undefined);
  const start = after?.startsWith("o:") ? Math.max(0, Number(after.slice(2)) || 0) : 0;
  return ordered.slice(start, start + limit).map((entry, index) => ({ ...entry.row, year: String(entry.published ?? "").slice(0, 4), cursor: `o:${start + index + 1}` }));
}

export async function podcastShowEpisodeRows(person: PersonRow, id: string, options: ShowEpisodeOptions = {}): Promise<unknown[]> {
  const sort = episodeSortOf(options.sort);
  // MEDIA-SCALE-01: a list asking for pages of a date order (Latest or Oldest) gets just that page, found by position in the database (a followed show) or by place in
  // the preview (a show not followed). Other orders (Top, Seasons) and the unplayed filter need the whole set, so they answer whole, with no cursors, and the list stops asking.
  const limit = typeof options.limit === "number" && Number.isFinite(options.limit) ? Math.max(1, Math.min(Math.floor(options.limit), 200)) : 0;
  if (limit > 0 && (sort === "latest" || sort === "oldest") && !options.season && options.filter !== "unplayed") {
    const page = await pagedShowEpisodes(person, id, sort, limit, typeof options.after === "string" ? options.after : null);
    if (page) return page;
  }
  const shown = await showEpisodes(person, id);
  const ordered = orderEpisodes(person.id, shown, sort, options.season);
  // Newest and oldest order read as one timeline, so each row names its year (the list draws a heading where it changes); other orders have no year headings.
  const timeline = sort === "latest" || sort === "oldest";
  return ordered.map((entry) => ({ ...entry.row, year: timeline ? String(entry.published ?? "").slice(0, 4) : "" }));
}

/** The one "make an episode" action of a show made here; a followed feed has none. */
export async function podcastShowMakeRows(person: PersonRow, id: string): Promise<unknown[]> {
  const rows = (await podcastShowRows(person, id, "show")) as Array<Record<string, unknown>>;
  return rows.filter((row) => typeof row.production_id === "string" && row.production_id !== "").map((row) => ({ id: row.id, title: row.title, action_label: row.action_label ?? "Make an episode", production_id: row.production_id }));
}

/** The seasons a show names, newest first, for the Seasons picker. A show with none gives none. */
export async function podcastShowSeasonRows(person: PersonRow, id: string): Promise<Array<{ id: string; label: string }>> {
  return seasonsOf(await showEpisodes(person, id));
}

export function podcastRoutes() {
  const routes = apiRouter();
  gateMediaApp(routes, "podcasts", ["/data/directory", "/preview/*", "/stream/*", "/transcript/*", "/save", "/bookmark", "/snips", "/subscribe", "/source", "/filters", "/filters/*", "/directory/*", "/played", "/played-all", "/skip-episode", "/skip-action", "/show-auto", "/shows", "/shows/*", "/segments/*", "/segments-summary", "/skip-played", "/processing/*", "/opml/*"]);

  routes.get("/processing", requireAuth, async (c) => {
    const person = c.get("person");
    if (mediaBandOf(person) !== "adult") return c.json({ error: NOT_AVAILABLE_HERE }, 403);
    const shows = allowedSources(person).filter((row) => row.kind === "feed" && !row.paused);
    return c.json({ episodes: shows.flatMap((source) => queuePodcastRows(source.id).map((episode) => ({ ...episode, show_id: source.id, show: source.label }))) }, 200);
  });
  routes.get("/segments-summary", requireAuth, async (c) => c.json(podcastSkipSummary(c.get("person")), 200));
  routes.get("/processing/:source_id", requireAuth, async (c) => {
    const person = c.get("person"), sourceId = c.req.param("source_id");
    if (mediaBandOf(person) === "child") return c.json({ error: NOT_AVAILABLE_HERE }, 403);
    if (!allowedSources(person).some((row) => row.id === sourceId && row.kind === "feed" && !row.paused)) return c.json({ error: "That followed show is not available." }, 404);
    return c.json({ episodes: queuePodcastRows(sourceId) }, 200);
  });
  // AD-SKIP-WATCH-01: the show's ad-skip preparation in one line (On or Off, its own choice, a calm note when the Stack could not be told yet).
  routes.get("/processing/:source_id/state", requireAuth, async (c) => {
    const person = c.get("person"), sourceId = c.req.param("source_id");
    if (mediaBandOf(person) !== "adult") return c.json({ error: NOT_AVAILABLE_HERE }, 403);
    if (!allowedSources(person).some((row) => row.id === sourceId && row.kind === "feed")) return c.json({ error: "That show is not available." }, 404);
    return c.json(showWatchState(sourceId), 200);
  });
  // "Try again" for an episode the Stack could not finish. Any adult in the household may ask; the Stack requeues it.
  routes.post("/processing/:media_id/retry", requireAuth, async (c) => {
    const person = c.get("person"), item = readableIn(person, "podcasts", c.req.param("media_id"));
    if (mediaBandOf(person) !== "adult") return c.json({ error: NOT_AVAILABLE_HERE }, 403);
    if (!item || !allowedSources(person).some((row) => row.id === item.source_id && row.kind === "feed")) return c.json({ error: "That episode is not in a followed show." }, 404);
    const result = await retryWatchEpisode(item.id);
    return result.ok ? c.json({ ok: true }, 202) : c.json({ error: result.error }, 409);
  });
  // AD-STATS-01: "Analyse and skip ads" for one episode, whatever its show's ad skipping is set to. Any adult in the household may ask; the Stack does the work.
  routes.post("/processing/:media_id/analyse", requireAuth, async (c) => {
    const person = c.get("person"), item = readableIn(person, "podcasts", c.req.param("media_id"));
    if (mediaBandOf(person) !== "adult") return c.json({ error: NOT_AVAILABLE_HERE }, 403);
    if (!item || !allowedSources(person).some((row) => row.id === item.source_id && row.kind === "feed")) return c.json({ error: "That episode is not in a followed show." }, 404);
    const result = await requestEpisodeAnalysis(item.id);
    return result.ok ? c.json({ ok: true, waiting: result.waiting }, 202) : c.json({ error: result.error }, 409);
  });
  routes.post("/processing/:source_id/backfill", requireAuth, async (c) => {
    try { return c.json(await backfillPodcastShow(c.get("person"), c.req.param("source_id")), 202); }
    catch (error) { return c.json({ error: error instanceof Error ? error.message : "Could not queue episode analysis." }, 403); }
  });
  routes.delete("/processing/:media_id", requireAuth, async (c) => {
    const person = c.get("person"), item = readableIn(person, "podcasts", c.req.param("media_id"));
    if (!isOwnerOrAdmin(person) || mediaBandOf(person) !== "adult") return c.json({ error: "Only an adult admin can cancel podcast processing." }, 403);
    if (!item || !allowedSources(person).some((row) => row.id === item.source_id && row.kind === "feed")) return c.json({ error: "That episode is not in a followed show." }, 404);
    return cancelPodcastProcessing(item.id) ? c.json({ ok: true, state: "not_processed" }, 200) : c.json({ error: "That episode has no queued analysis to cancel." }, 409);
  });

  routes.get("/segments/:media_id", requireAuth, async (c) => {
    const person = c.get("person");
    const item = readableIn(person, "podcasts", c.req.param("media_id"));
    if (!item) return c.json({ error: "That episode is not in your Podcasts list." }, 404);
    if (mediaBandOf(person) === "adult") autoPrepareEpisode(item.id);
    await pollPodcastSegments(item.id);
    // AD-SKIP-WATCH-01: `watch` is where the Stack's preparation of this episode stands (null for a show with ad skipping Off).
    const plan = mediaBandOf(person) === "adult" ? segmentReviewFor(item.id, person) ?? skipPlanFor(item.id, person) : playbackSkipPlanFor(item.id, person);
    // AD-STATS-01: `ad` is how much ad time the episode holds and how much this person's player has skipped; the episode page and the mini player say it in words.
    const watch = episodeWatchStatus(item.id), full = skipPlanFor(item.id, person);
    const source = allowedSources(person).find((row) => row.id === item.source_id && row.kind === "feed");
    const canAnalyse = !!source && canAnalyseEpisode(person, { paused: !!source.paused, externalId: db.select({ id: mediaItems.externalId }).from(mediaItems).where(eq(mediaItems.id, item.id)).get()?.id ?? null }, full.state, !!watch && watch.phase !== "ready");
    return c.json({ ...plan, watch, ad: { ...episodeAdInfo(full, person.id, item.id), can_analyse: canAnalyse, duration_s: item.duration_s ?? null } }, 200);
  });
  // AD-STATS-01: the player says it skipped (or gave back, with `undone`) the ad break that starts at `start_sec`. The length counted is the plan's.
  routes.post("/skip-played", requireAuth, async (c) => {
    const person = c.get("person"), body = await jsonBody(c);
    const item = typeof body.media_id === "string" ? readableIn(person, "podcasts", body.media_id) : null;
    if (!item) return c.json({ error: "That episode is not in your Podcasts list." }, 404);
    if (typeof body.start_sec !== "number") return c.json({ error: "Say where the skipped break starts." }, 400);
    return c.json(recordAdSkip(skipPlanFor(item.id, person), person, item.id, { startSec: body.start_sec, ...(typeof body.end_sec === "number" ? { endSec: body.end_sec } : {}), undo: body.undone === true }), 200);
  });
  routes.post("/segments/:media_id/correction", requireAuth, async (c) => {
    const person = c.get("person");
    if (mediaBandOf(person) !== "adult") return c.json({ error: NOT_AVAILABLE_HERE }, 403);
    const item = readableIn(person, "podcasts", c.req.param("media_id"));
    if (!item) return c.json({ error: "That episode is not in your Podcasts list." }, 404);
    const body = await jsonBody(c);
    if (typeof body.start === "number" && typeof body.end === "number" && body.start >= 0 && body.end > body.start) {
      try { await reportMissingPodcastAd(body.start, body.end); return c.json({ ok: true }, 200); }
      catch { return c.json({ error: "The Stack could not save this missed-ad report. Check that it is online, then try again." }, 503); }
    }
    if (typeof body.record_id !== "string" || typeof body.segment_id !== "string" || typeof body.rejected !== "boolean") return c.json({ error: "Choose a detected segment to report as wrong." }, 400);
    try { await correctPodcastSegment(item.id, body.record_id, body.segment_id, body.rejected); return c.json({ ok: true }, 200); }
    catch { return c.json({ error: "The Stack could not save this correction. Check that it is online, then try again." }, 503); }
  });
  // SKIP-LOCAL-01: this person's own choice for one episode: ads not skipped in it, or one break marked "not an ad".
  routes.post("/skip-episode", requireAuth, async (c) => {
    const person = c.get("person");
    if (mediaBandOf(person) !== "adult") return c.json({ error: NOT_AVAILABLE_HERE }, 403);
    const body = await jsonBody(c);
    const item = typeof body.media_id === "string" ? readableIn(person, "podcasts", body.media_id) : null;
    if (!item) return c.json({ error: "That episode is not in your Podcasts list." }, 404);
    if (typeof body.segment_id === "string" && typeof body.rejected === "boolean") { if (!setLocalSkip(person, item.id, { segmentId: body.segment_id, rejected: body.rejected })) return c.json({ error: "This choice could not be saved. Try again." }, 422); }
    else if (typeof body.off === "boolean") { if (!setLocalSkip(person, item.id, { off: body.off })) return c.json({ error: "This choice could not be saved. Try again." }, 422); }
    else return c.json({ error: "Choose whether ads are skipped in this episode." }, 400);
    return c.json({ ok: true as const, local: localSkipChoice(person, item.id) }, 200);
  });
  routes.post("/skip-action", requireAuth, async (c) => {
    const person = c.get("person"), body = await jsonBody(c);
    const mediaId = typeof body.media_id === "string" ? body.media_id : typeof body.id === "string" ? body.id : "";
    const item = mediaId ? readableIn(person, "podcasts", mediaId) : null;
    if (!item) return c.json({ error: "That episode is not in your Podcasts list." }, 404);
    try {
      const result = await podcastSkipAction(person, { mediaId, actionId: String(body.action_id ?? ""), id: typeof body.id === "string" ? body.id : undefined, startSec: typeof body.start_sec === "number" ? body.start_sec : undefined, endSec: typeof body.end_sec === "number" ? body.end_sec : undefined });
      return c.json(result, 200);
    } catch (error) { return c.json({ error: error instanceof Error ? error.message : "Could not apply this skip action." }, 400); }
  });

  // TALENT-04: the package's own doors to the show maker (a package page may only call routes under /api/plugins/podcasts/).
  routes.post("/shows", requireAuth, async (c) => {
    const person = c.get("person");
    const body = await jsonBody(c);
    try {
      const { createShow } = await import("@/lib/talent/shows");
      const { createShowSchema } = await import("@/routes/talent");
      const input = createShowSchema.parse(body) as import("@/lib/talent/shows").CreateShowInput;
      return c.json(await createShow(person, input), 201);
    } catch (error) { return c.json({ error: error instanceof Error ? error.message : "The show could not be created. Check its fields and try again." }, 400); }
  });
  routes.post("/shows/:id/episodes", requireAuth, async (c) => {
    const person = c.get("person");
    const { getShow, makeEpisode } = await import("@/lib/talent/shows");
    const production = getShow(person, c.req.param("id"));
    if (!production || production.owner_person_id !== person.id) return c.json({ error: "That show is not available to you. Open one of your shows and try again." }, 404);
    if (production.show?.state?.started_at && Date.now() - Date.parse(production.show.state.started_at) < 7_200_000 && production.show.state.stage !== "done" && !production.show.state.reason) return c.json({ error: "An episode is being made right now. Wait for it to finish." }, 409);
    void makeEpisode(person, production.id).catch(() => {});
    return c.json({ production_id: production.id, stage: production.show?.state?.stage ?? "brief" }, 202);
  });

  // Bring a show list in from another app, or take the household's away. Both are the whole household's list, so both are an adult admin's.
  const SHARED_LINE = "Open Podcasts on your own phone or computer to bring in or export the show list.";
  const managesShows = (person: PersonRow) => isOwnerOrAdmin(person) && mediaBandOf(person) === "adult";
  routes.post("/opml/import", requireAuth, async (c) => {
    if (onSharedScreen(c.get("deviceId"))) return c.json({ error: SHARED_LINE }, 403);
    const person = c.get("person");
    if (!managesShows(person)) return c.json({ error: "Only an adult admin can bring in a show list. Ask the person who runs this home." }, 403);
    const body = await jsonBody(c);
    if (typeof body.text !== "string" || body.text.trim() === "") return c.json({ error: "Paste the text of the OPML file your other podcast app exported." }, 400);
    if (body.text.length > 2_000_000) return c.json({ error: "That file is too large for a show list. Export only your subscriptions and try again." }, 400);
    const result = importOpml(person, body.text);
    if (!result.ok) return refuseWith(c, result);
    const { added, already, skipped } = result.value;
    const label = [`${added} ${added === 1 ? "show" : "shows"} added`, already ? `${already} already here` : "", skipped.length ? `${skipped.length} could not be added` : ""].filter(Boolean).join(", ");
    return c.json({ ok: true as const, added, already, skipped, label }, 200);
  });
  routes.get("/opml/export.opml", requireAuth, (c) => {
    if (onSharedScreen(c.get("deviceId"))) return c.json({ error: SHARED_LINE }, 403);
    if (!managesShows(c.get("person"))) return c.json({ error: "Only an adult admin can export the show list. Ask the person who runs this home." }, 403);
    return c.body(exportOpml(), 200, { "content-type": "text/x-opml; charset=utf-8", "content-disposition": "attachment; filename=\"podcasts.opml\"" });
  });

  routes.post("/data/directory", requireAuth, async (c, next) => {
    const person = c.get("person");
    const body = await jsonBody(c);
    if (body.scope === "status") {
      const status = podcastDirectoryStatus({ band: mediaBandOf(person) }, { enabled: getHouseholdSettingValue("podcasts.directory.enabled") === true, teens: getHouseholdSettingValue("podcasts.directory.teens") === true });
      return c.json({ ...status, available: true, admin: isOwnerOrAdmin(person) && mediaBandOf(person) === "adult" }, 200);
    }
    const rows = body.scope === "categories" || body.scope === "trending" || body.scope === "recommended" || body.scope === "genre"
      ? await podcastDiscoveryRows(person, String(body.scope), typeof body.genre === "string" ? body.genre : undefined)
      : await podcastDirectoryRows(person, typeof body.q === "string" ? body.q : "", typeof body.scope === "string" ? body.scope : "search", typeof body.shelf === "string" ? body.shelf : undefined, typeof body.kind === "string" ? body.kind : undefined, typeof body.genre === "string" ? body.genre : undefined);
    return c.json(rows, 200);
  });

  /** A host that answers on both address families is reached over IPv4 first: a home network with no working IPv6 route would otherwise fail on the first (IPv6) address. */
const lookupPreferringV4: DnsLookup = async (hostname) => {
  try { const found = await lookup(hostname, { family: 4 }); return { address: found.address, family: 4 }; } catch { const found = await lookup(hostname); return { address: found.address, family: found.family as 4 | 6 }; }
};

// Playing an episode of a show the person has not followed: the bytes pass through here (every redirect hop checked), so the player
  // keeps to same-origin addresses. Range requests pass on, so seeking works. Nothing is stored.
  /** Passes an episode's bytes through the hub (every redirect hop checked, Range requests forwarded so seeking works, nothing stored). */
  const relayEpisode = async (c: Context, address: string) => {
    const abort = new AbortController();
    const timer = setTimeout(() => abort.abort(), 10000);
    c.req.raw.signal.addEventListener("abort", () => abort.abort(), { once: true });
    try {
      const range = c.req.header("range");
      const upstream = await guardedFetch(address, { method: "GET", headers: { "User-Agent": "MaiPai-Home", Accept: "audio/*", ...(range ? { Range: range } : {}) }, signal: abort.signal, maxRedirects: 5 }, lookupPreferringV4);
      clearTimeout(timer);
      const type = (upstream.headers.get("content-type") ?? "").split(";")[0]!.trim().toLowerCase();
      if ((upstream.status !== 200 && upstream.status !== 206) || !(type.startsWith("audio/") || type === "application/octet-stream" || type === "video/mp4")) { upstream.body?.cancel().catch(() => {}); return c.json({ error: "The show did not give this episode. Try again later." }, 502); }
      const headers = new Headers({ "content-type": type === "application/octet-stream" ? "audio/mpeg" : type, "accept-ranges": "bytes", "cache-control": "private, no-store", "x-content-type-options": "nosniff", "cross-origin-resource-policy": "same-origin" });
      for (const name of ["content-length", "content-range"]) { const value = upstream.headers.get(name); if (value) headers.set(name, value); }
      return new Response(upstream.body, { status: upstream.status, headers });
    } catch {
      clearTimeout(timer);
      return c.json({ error: "The show did not answer. Try again later." }, 502);
    }
  };

  routes.get("/preview/:id", requireAuth, async (c, next) => {
    const person = c.get("person");
    const address = previewEpisodeAddress(person, c.req.param("id"));
    if (!address) return c.json({ error: "That episode is no longer available. Open the show again." }, 404);
    return relayEpisode(c, address);
  });

  // A followed show's episode that is not saved yet plays from its own address, but the page may only load same-origin media: the bytes pass through here.
  routes.get("/stream/:id", requireAuth, async (c, next) => {
    const person = c.get("person");
    const item = readableIn(person, "podcasts", c.req.param("id"));
    const raw = item ? (item.location as { url?: string }).url : undefined;
    if (!item || item.kind !== "podcast_episode" || !raw || !/^https?:\/\//i.test(raw)) return c.json({ error: "That episode is not available to play. Open the show again." }, 404);
    const relayed = await relayEpisode(c, raw.replace(/^http:\/\//i, "https://"));
    // DOWNLOAD-01: with ?download=1 the same bytes come back as a file the browser saves, named after the episode.
    if (c.req.query("download") && relayed instanceof Response && relayed.ok) {
      const name = `${item.title.replace(/[\\/:*?"<>|\n\r]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 120) || "episode"}`;
      const type = relayed.headers.get("content-type") ?? "audio/mpeg";
      const extension = /mp4|m4a|aac/i.test(type) ? "m4a" : /ogg|opus/i.test(type) ? "ogg" : "mp3";
      const headers = new Headers(relayed.headers);
      headers.set("content-disposition", `attachment; filename="episode.${extension}"; filename*=UTF-8''${encodeURIComponent(`${name}.${extension}`)}`);
      return new Response(relayed.body, { status: relayed.status, headers });
    }
    return relayed;
  });

  routes.get("/transcript/:media_id", requireAuth, async (c, next) => {
    const person = c.get("person");
    const result = await getPodcastTranscript(person, c.req.param("media_id"));
    return result.ok ? c.json({ ok: true as const, ...result.value }, 200) : refuseWith(c, result);
  });

  routes.post("/save", requireAuth, async (c, next) => {
    const person = c.get("person");
    const body = await jsonBody(c);
    const id = typeof body.media_id === "string" ? body.media_id : "";
    if (!readableIn(person, "podcasts", id)) return c.json({ error: "That episode is not in your podcasts." }, 404);
    const off = body.on === false || body.on === "false";
    const result = off ? unsaveEpisode(person, id) : await saveEpisode(person, id);
    return result.ok ? c.json({ ok: true as const, on: !off, label: off ? "Not saved" : "Saved" }, 200) : refuseWith(c, result);
  });

  routes.post("/bookmark", requireAuth, async (c, next) => {
    const person = c.get("person");
    const body = await jsonBody(c);
    const item = typeof body.media_id === "string" ? readableIn(person, "podcasts", body.media_id) : null;
    if (!item) return c.json({ error: "That episode is not in your podcasts." }, 404);
    const current = getProgress(person.id, item.id);
    const here = current && "seconds" in current.position ? current.position.seconds : 0;
    const at = coerceNumber(body.at_s) ?? here;
    const label = typeof body.label === "string" && body.label.trim() !== "" ? body.label.trim().slice(0, 120) : null;
    const now = new Date();
    const outcome = writeProgress(person, item, { position: current?.position ?? { seconds: at }, marks: [{ at_s: Math.max(0, Math.round(at)), label }], stamp: correctedStamp({ serverNow: now }) }, { now, immediate: true });
    return outcome.ok ? c.json({ ok: true as const, at_s: Math.max(0, Math.round(at)), label: "Bookmarked" }, 200) : c.json({ error: "That place could not be saved." }, 422);
  });

  routes.post("/snips", requireAuth, async (c, next) => {
    const person = c.get("person");
    if (mediaBandOf(person) === "child") return c.json({ error: NOT_AVAILABLE_HERE }, 403);
    const body = await jsonBody(c);
    const item = typeof body.media_id === "string" ? readableIn(person, "podcasts", body.media_id) : null;
    if (!item) return c.json({ error: "That episode is not in your podcasts." }, 404);
    const at = coerceNumber(body.start_s);
    const length = coerceNumber(body.length_s);
    if (at === null || at === undefined || at < 0 || length === null || length === undefined || !Number.isInteger(length) || length < 5 || length > 60) return c.json({ error: "Choose a start time and a clip length from 5 to 60 seconds." }, 400);
    const note = typeof body.note === "string" ? body.note.trim() : "";
    if (note.length > 280) return c.json({ error: "A snip note can be up to 280 characters." }, 400);
    const current = getProgress(person.id, item.id);
    const mark = { at_s: Math.round(at), label: podcastSnipLabel(length, note) };
    const outcome = writeProgress(person, item, { position: current?.position ?? { seconds: at }, marks: [mark], stamp: correctedStamp({ serverNow: new Date() }) }, { immediate: true });
    return outcome.ok ? c.json({ ok: true, start_s: mark.at_s, length_s: length, note }, 201) : c.json({ error: "That snip could not be saved." }, 422);
  });

  routes.get("/snips", requireAuth, async (c, next) => {
    const person = c.get("person");
    if (mediaBandOf(person) === "child") return c.json({ error: NOT_AVAILABLE_HERE }, 403);
    return c.json({ ok: true, rows: podcastSnipRowsForRoute(person) }, 200);
  });

  routes.delete("/snips", requireAuth, async (c, next) => {
    const person = c.get("person");
    if (mediaBandOf(person) === "child") return c.json({ error: NOT_AVAILABLE_HERE }, 403);
    const body = await jsonBody(c);
    const mediaId = typeof body.media_id === "string" ? body.media_id : "";
    const at = coerceNumber(body.start_s);
    const label = typeof body.snip_label === "string" ? body.snip_label : "";
    const item = readableIn(person, "podcasts", mediaId);
    if (!item || at === null || at === undefined) return c.json({ error: "That snip is not yours or no longer exists." }, 404);
    const current = getProgress(person.id, item.id);
    const mark = current?.marks.find((candidate) => candidate.at_s === at && candidate.label?.startsWith("podcast-snip:") && (!label || candidate.label === label));
    if (!current || !mark) return c.json({ error: "That snip is not yours or no longer exists." }, 404);
    const outcome = writeProgress(person, item, { position: current.position, marks: [{ at_s: mark.at_s, label: `podcast-snip:deleted:${encodeURIComponent(mark.label ?? "")}` }], stamp: correctedStamp({ serverNow: new Date() }) }, { immediate: true });
    return outcome.ok ? c.json({ ok: true }, 200) : c.json({ error: "That snip could not be deleted." }, 422);
  });

  routes.post("/subscribe", requireAuth, async (c, next) => {
    const person = c.get("person");
    const body = await jsonBody(c);
    const result = subscribePodcast(person, { url: typeof body.url === "string" ? body.url : "", visibleTo: Array.isArray(body.visible_to) ? (body.visible_to as string[]) : "household" });
    if (!result.ok) return refuseWith(c, result);
    void pollPodcastNow(result.value.feed.id);
    return c.json({ ok: true as const, source_id: result.value.source.id, label: "Added to Shows" }, 200);
  });

  routes.post("/source", requireAuth, async (c, next) => {
    const person = c.get("person");
    const body = await jsonBody(c);
    const auto = body.auto && typeof body.auto === "object" ? (body.auto as Record<string, unknown>) : undefined;
    const result = updatePodcastSource(person, typeof body.source_id === "string" ? body.source_id : "", {
      ...(body.speed !== undefined ? { speed: body.speed === null ? null : coerceNumber(body.speed) ?? NaN } : {}),
      ...(body.skip_intro_s !== undefined ? { skip_intro_s: coerceNumber(body.skip_intro_s) ?? NaN } : {}),
      ...(body.skip_outro_s !== undefined ? { skip_outro_s: coerceNumber(body.skip_outro_s) ?? NaN } : {}),
      ...(typeof body.paused === "boolean" ? { paused: body.paused } : {}),
      ...(body.visible_to === "household" || Array.isArray(body.visible_to) ? { visible_to: body.visible_to as "household" | string[] } : {}),
      ...(auto ? { auto: { ...(auto.save === "none" || auto.save === "audio" ? { save: auto.save } : {}), ...(auto.keep_latest !== undefined ? { keep_latest: auto.keep_latest === null ? null : coerceNumber(auto.keep_latest) ?? NaN } : {}), ...(typeof auto.remove_watched === "boolean" ? { remove_watched: auto.remove_watched } : {}) } } : {}),
    });
    if (!result.ok) return refuseWith(c, result);
    // A changed keep rule takes effect now, not at the next poll.
    if (auto) queuePodcastAutoRules(result.value.id);
    return c.json({ ok: true as const }, 200);
  });

  // PODCAST-PORT-03: saved episode filters, each the person's own private media-collection of kind filter. A filter only narrows the
  // episodes the person can already read, so the child and band gates are the Episodes page's own.
  routes.get("/filters", requireAuth, async (c, next) => {
    const person = c.get("person");
    return c.json({ ok: true as const, filters: personFilters(person).map((collection) => viewOf(person, collection)) }, 200);
  });

  routes.post("/filters", requireAuth, async (c, next) => {
    const person = c.get("person");
    const result = saveFilter(person, await jsonBody(c));
    return result.ok ? c.json({ ok: true as const, filter: result.filter, label: "Filter saved" }, 200) : refuseWith(c, result);
  });

  routes.delete("/filters/:id", requireAuth, async (c, next) => {
    const person = c.get("person");
    const own = resolveCollection(person.id, c.req.param("id"));
    if (!own || own.kind !== "filter") return c.json({ error: "That filter is not yours or no longer exists. Reload the page." }, 404);
    deleteCollection(own);
    return c.json({ ok: true as const, label: "Filter deleted" }, 200);
  });

  // PODCAST-PORT-01: finding new shows. Adults, teens only with their own switch, never a child; the search itself runs through the
  // Find shows rows (`/data/directory`), which apply the same gate and the minor's household-name check (PRIVACY.md).
  const directoryOn = (c: Context): boolean => directoryAllowed({ band: mediaBandOf(c.get("person")) }, { enabled: getHouseholdSettingValue("podcasts.directory.enabled") === true, teens: getHouseholdSettingValue("podcasts.directory.teens") === true });

  routes.post("/directory/add", requireAuth, async (c, next) => {
    const body = await jsonBody(c);
    const result = followPodcast(c.get("person"), typeof body.url === "string" ? body.url : "");
    if (!result.ok) return refuseWith(c, result);
    return c.json({ ok: true as const, source_id: result.value.source_id, label: "Following" }, 200);
  });

  // PODCAST-PARITY-01: Following > Stop following. The show moves to Unfollowed; saved copies and history stay, and Follow brings it back.
  routes.post("/directory/remove", requireAuth, async (c, next) => {
    const body = await jsonBody(c);
    const result = unfollowPodcast(c.get("person"), typeof body.source_id === "string" ? body.source_id : "");
    return result.ok ? c.json({ ok: true as const, source_id: result.value.source_id, label: "Stopped following" }, 200) : refuseWith(c, result);
  });

  // PODCAST-RATE-01: the person's own listening speed for one show (0.5 to 2). A show they cannot see is a 404.
  routes.patch("/shows/:id/rate", requireAuth, async (c) => {
    const body = await jsonBody(c);
    const result = setShowRate(c.get("person"), c.req.param("id"), body.rate);
    return result.ok ? c.json({ ok: true as const, ...result.value }, 200) : refuseWith(c, result);
  });

  routes.get("/shows/:id/rate", requireAuth, async (c) => {
    const person = c.get("person");
    const id = c.req.param("id");
    if (!allowedSources(person).some((source) => source.id === id)) return c.json({ error: "That show is not in your podcasts. Open Shows and pick it again.", code: "no_such_show" }, 404);
    return c.json({ ok: true as const, show_id: id, rate: showRateOf(person, id) }, 200);
  });

  routes.post("/played-all", requireAuth, async (c, next) => {
    const body = await jsonBody(c);
    const result = setShowPlayed(c.get("person"), body.source_id, body.on);
    return result.ok ? c.json({ ok: true as const, ...result.value }, 200) : refuseWith(c, result);
  });

  routes.post("/show-auto", requireAuth, async (c, next) => {
    const body = await jsonBody(c);
    const result = setShowAutoSave(c.get("person"), body.source_id, body.on);
    return result.ok ? c.json({ ok: true as const, ...result.value }, 200) : refuseWith(c, result);
  });

  routes.post("/played", requireAuth, async (c, next) => {
    const body = await jsonBody(c);
    const result = setPlayed(c.get("person"), body.media_id, body.on);
    return result.ok ? c.json({ ok: true as const, ...result.value }, 200) : refuseWith(c, result);
  });

  routes.get("/directory/art", requireAuth, async (c, next) => {
    if (!directoryOn(c)) return c.body(null, 403);
    const art = await fetchDirectoryArt(c.req.query("u") ?? "");
    if (!art) return c.body(null, 404);
    return new Response(art.bytes, { status: 200, headers: { "content-type": art.type, "cache-control": "private, max-age=86400", "x-content-type-options": "nosniff", "content-security-policy": "default-src 'none'", "cross-origin-resource-policy": "same-origin" } });
  });

  return routes;
}
