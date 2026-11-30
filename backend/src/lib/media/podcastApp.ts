// MEDIA-PODCASTS-01: the Podcasts app's half of the shared media-app host (appHost.ts). It adds the data ids the shared ones do not have
// (`shows`, `episodes`, `saved`, `bookmarks`) and the fields a podcast item view carries (saved, queued, the show's skip-intro start).
// Rows go through the same `queryItems` (band, source `visible_to`, allowlist for a child), so a child sees only child-cleared shows and
// never an explicit episode, exactly as in Videos. Registered by importing this file (routes/mediaApps.ts does).
import { mediaBandOf } from "./band";
import { db } from "@/db";
import { eq } from "drizzle-orm";
import { mediaItems, podcastTranscripts } from "@/db/schema";
import { storedTranscriptForItem } from "@/lib/transcripts/store";
import type { PersonRow } from "@/types";
import { liveSourceById } from "./access";
import { episodeNumberOf, splitEpisodeDescription } from "@/lib/media/podcastDescription";
import { allowedSources, readableIn, artworkUrl, collectionIds, contextFor, copyLabelOf, queryItems, registerItemView, registerMediaAppData, rowOf, rowsOf, whenLabel, type DataParams, type MediaItemView, type MediaRow } from "./appHost";
import { getProgress, getProgressMany, percentOf, recentProgress } from "./progress";
import { showRateOf } from "./podcastRates";
import { getPersonSettingValue } from "@/lib/settings";
import type { MediaItem, MediaSource } from "./model";
import { draftEpisodes, draftRows, filterEpisodes, personFilters, viewOf } from "./podcastFilters";
import { podcastStatsRows } from "./podcastStats";
import { episodeFields, isFollowed, showFilterOf, showMatches, withEpisodeFields, type ShowFilter } from "./podcastParity";
import { podcastSummaryFor, searchPodcastTranscripts } from "./podcasts";
import { podcastDirectoryRows, podcastDiscoveryRows, dedupePodcastShowRows } from "@/routes/podcastApp";
import { loadFormats } from "@/lib/talent/formats";
import { podcastPlayerSkipBindings, podcastSkipRowFields, skipPlanFor } from "./podcastSegments";
import { episodeMarks, type AdState } from "./podcastAdStats";
import { episodesInProgress } from "./podcastWatch";
import { podcastShowEpisodeRows, podcastShowMakeRows, podcastShowSeasonRows, podcastTranscriptRows } from "@/routes/podcastApp";

const APP = "podcasts" as const;
const publishedOf = (item: MediaItem): string => item.external?.published_at ?? item.added_at;

/** "Keeps the newest 3 · Speed 1.2x" or "Streams only": what a show does, in the person's words. */
export function showRulesLine(source: MediaSource): string {
  const parts: string[] = [];
  if (source.auto.save === "audio") parts.push(`Keeps the newest ${source.auto.keep_latest ?? 1}`);
  else parts.push("Streams only");
  if (source.speed) parts.push(`Speed ${source.speed}x`);
  if (source.skip_intro_s > 0) parts.push(`Skips first ${source.skip_intro_s} s`);
  if (source.skip_outro_s > 0) parts.push(`Skips last ${source.skip_outro_s} s`);
  return parts.join(" · ");
}

function showRows(person: PersonRow, filter: ShowFilter = "all"): MediaRow[] {
  const rows: MediaRow[] = [];
  for (const source of allowedSources(person).filter((candidate) => candidate.kind === "feed" || candidate.kind === "production")) {
    const items = queryItems(person, APP, { where: eq(mediaItems.sourceId, source.id), limit: 3000 });
    // A child's list has no show with nothing child-cleared in it; an adult sees a show they just followed while its first episodes load.
    if (items.length === 0 && source.kind !== "production" && mediaBandOf(person) !== "adult") continue;
    const saved = items.filter((item) => !(item.location as { url?: string }).url).length;
    if (!showMatches(filter, source, saved)) continue;
    const art = items.find((item) => item.artwork);
    const made = source.kind === "production";
    rows.push({
      id: source.id, title: source.label, channel: made ? source.label : items[0]?.artist ?? `${items.length} episodes`, summary: made ? "Made here" : isFollowed(source) ? showRulesLine(source) : saved > 0 ? `Not following · ${saved} saved` : "Not following", kind: "podcast_episode",
      thumbnail: art ? artworkUrl(art) : null, backdrop: art ? artworkUrl(art) : null, duration_s: null, copy_label: made ? "Made here" : "",
    });
  }
  return rows.sort((a, b) => a.title.localeCompare(b.title));
}

function episodesOf(person: PersonRow, params: DataParams, limit: number, savedOnly = false): MediaItem[] {
  const show = params.channel;
  const query = params.query?.trim().toLocaleLowerCase();
  if (query && query.length >= 2) {
    return searchPodcastTranscripts(person, query).flatMap((hit) => {
      const item = readableIn(person, APP, hit.episode_id);
      if (!item) return [];
      return [{ ...item, description: `${Math.floor(hit.start_s / 60)}:${String(hit.start_s % 60).padStart(2, "0")} · ${hit.text}` }];
    }).slice(0, limit);
  }
  const items = queryItems(person, APP, { where: show ? eq(mediaItems.subtitle, show) : undefined, limit: Math.max(limit, 200) });
  return items.filter((item) => !savedOnly || !(item.location as { url?: string }).url).sort((a, b) => publishedOf(b).localeCompare(publishedOf(a))).slice(0, limit);
}

type PodcastEpisodeRow = MediaRow & { meta: string; duration_s: number; remaining: string; progress: number; thumbnail: string | null; summary: string };
const episodeRows = (person: PersonRow, items: readonly MediaItem[]): PodcastEpisodeRow[] => rowsOf(person, items).map((row, index) => {
  const item = items[index]!;
  const published = publishedOf(item);
  const date = whenLabel(published);
  const show = item.artist ?? item.subtitle ?? "";
  const seen = getProgress(person.id, item.id);
  const progress = seen ? percentOf(seen.position, seen.duration_s ?? item.duration_s) : null;
  const duration = item.duration_s ?? 0;
  const position = seen && "seconds" in seen.position ? seen.position.seconds : 0;
  const left = Math.max(0, duration - position);
  return { ...row, meta: [date, show].filter(Boolean).join(" · "), summary: item.description ?? "", thumbnail: row.thumbnail ?? null, duration_s: duration, remaining: `${clock(left)} left`, progress: progress === null ? 0 : Math.max(0, Math.min(1, progress / 100)) };
});

function bookmarkRows(person: PersonRow, limit: number): PodcastEpisodeRow[] {
  const rows: PodcastEpisodeRow[] = [];
  const ids = recentProgress(person.id, 200).filter((progress) => progress.marks.length > 0).map((progress) => progress.media_id);
  for (const progress of getProgressMany(person.id, ids)) {
    const item = readableIn(person, APP, progress.media_id);
    if (!item) continue;
    const context = contextFor(person, [item]);
    for (const mark of progress.marks) {
      const base = rowOf(item, context);
      const actionFields = episodeFields(person, [item]).get(item.id) ?? {};
      const duration = item.duration_s ?? 0;
      const position = "seconds" in progress.position ? progress.position.seconds : 0;
      rows.push({ ...base, ...actionFields, id: item.id, meta: [whenLabel(publishedOf(item)), item.artist ?? item.subtitle].filter(Boolean).join(" · "), summary: `Bookmark at ${clock(mark.at_s)}${mark.label ? `: ${mark.label}` : ""}`, thumbnail: base.thumbnail ?? null, duration_s: duration, remaining: `${clock(Math.max(0, duration - position))} left`, progress: typeof base.progress === "number" ? base.progress : 0 });
    }
    if (rows.length >= limit) break;
  }
  return rows.slice(0, limit);
}

// Snips share the existing person-owned progress marks. A reserved label prefix
// carries the clip length and optional note without changing the media schema.
const SNIP_PREFIX = "podcast-snip:";
export function podcastSnipLabel(lengthS: number, note: string): string {
  return `${SNIP_PREFIX}${lengthS}:${encodeURIComponent(note)}`;
}
function parsePodcastSnip(label: string | null): { length_s: number; note: string } | null {
  if (!label?.startsWith(SNIP_PREFIX)) return null;
  const match = label.slice(SNIP_PREFIX.length).match(/^(\d+):(.*)$/);
  if (!match) return null;
  try { return { length_s: Number(match[1]), note: decodeURIComponent(match[2]!) }; } catch { return null; }
}
type SnipRow = MediaRow & { start_s: number; length_s: number; note: string; snip_label: string; snip_id: string };
export function podcastSnipRowsForRoute(person: PersonRow, limit = 200): SnipRow[] {
  const rows: SnipRow[] = [];
  const ids = recentProgress(person.id, 200).map((progress) => progress.media_id);
  for (const progress of getProgressMany(person.id, ids)) {
    const item = readableIn(person, APP, progress.media_id);
    if (!item) continue;
    for (const mark of progress.marks) {
      const snip = parsePodcastSnip(mark.label);
      if (!snip) continue;
      rows.push({ ...rowOf(item, contextFor(person, [item])), id: item.id, title: item.title, summary: snip.note, duration_s: snip.length_s, start_s: mark.at_s, length_s: snip.length_s, note: snip.note, snip_label: mark.label!, snip_id: `${encodeURIComponent(item.id)}:${mark.at_s}:${encodeURIComponent(mark.label!)}` });
    }
    if (rows.length >= limit) break;
  }
  return rows.slice(0, limit);
}

const clock = (seconds: number): string => {
  const whole = Math.max(0, Math.floor(seconds));
  const h = Math.floor(whole / 3600);
  const m = Math.floor((whole % 3600) / 60);
  const s = whole % 60;
  return h > 0 ? `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}` : `${m}:${String(s).padStart(2, "0")}`;
};

registerMediaAppData(APP, (person, dataId, params) => {
  const limit = Math.min(Math.max(params.limit ?? 40, 1), 200);
  switch (dataId) {
    case "skip-plan": return params.id ? skipPlanFor(params.id, person) : { state: "not_processed", ranges: [] };
    case "shows": return params.scope === "new" ? [{ id: "new-show", title: "New show" }] : dedupePodcastShowRows(showRows(person, showFilterOf(params.scope)));
    // PODCAST-PARITY-01: Listen Now's Latest episodes, newest first, not yet played; each row carries the date, queue and played fields its actions read.
    case "latest": {
      const items = queryItems(person, APP, { followedOnly: true, limit: 200 }).sort((a, b) => publishedOf(b).localeCompare(publishedOf(a)));
      const unplayed = items.filter((item) => !getProgress(person.id, item.id)?.completed).slice(0, limit);
      return withEpisodeFields(person, unplayed, episodeRows(person, unplayed));
    }
    // CONTINUE-01: what the person was listening to, most recent first: episodes with a saved place that are not finished, each row carrying how far along it is.
    case "continue": {
      const started = recentProgress(person.id, 60).filter((entry) => !entry.completed && "seconds" in entry.position && entry.position.seconds > 5);
      const items = started.flatMap((entry) => { const item = readableIn(person, APP, entry.media_id); return item ? [item] : []; }).slice(0, limit);
      return withEpisodeFields(person, items, episodeRows(person, items));
    }
    case "directory": {
      if (params.scope === "show-episodes") return null;
      if (params.scope === "show-seasons") return podcastShowSeasonRows(person, params.id ?? "");
      if (params.scope === "show-make") return podcastShowMakeRows(person, params.id ?? "");
      if (params.scope === "transcript") return podcastTranscriptRows(person, params.id ?? "");
      return params.scope === "talent-formats" ? [...loadFormats().values()].filter((format) => ["news_briefing", "kids_news", "round_table"].includes(format.id)).map((format) => ({ id: format.id, label: format.label })) : params.scope === "categories" || params.scope === "trending" || params.scope === "recommended" || params.scope === "genre" ? podcastDiscoveryRows(person, params.scope, params.genre) : podcastDirectoryRows(person, params.query ?? "", params.scope ?? "search", params.shelf, params.kind, params.genre);
    }
    case "queue": {
      const ids = collectionIds(person, "queue");
      const items = ids.map((id) => readableIn(person, APP, id)).filter((item): item is MediaItem => !!item).slice(0, limit);
      return withEpisodeFields(person, items, episodeRows(person, items));
    }
    case "episodes": {
      if (params.scope === "history") {
        const found = new Set<string>();
        const items: MediaItem[] = [];
        for (const progress of getProgressMany(person.id, queryItems(person, APP, { all: true, limit: 500 }).map((item) => item.id))) {
          const item = readableIn(person, APP, progress.media_id);
          if (!item || found.has(item.id) || (!progress.completed && !("seconds" in progress.position && progress.position.seconds > 0))) continue;
          found.add(item.id);
          items.push(item);
          if (items.length >= limit) break;
        }
        return episodeRows(person, items);
      }
      const items = episodesOf(person, params, limit);
      const rows = withEpisodeFields(person, items, episodeRows(person, items));
      const q = params.query?.trim();
      if (!q || q.length < 2) return rows;
      // A transcript search row carries the second its phrase starts, so selecting it seeks there.
      const starts = new Map(searchPodcastTranscripts(person, q).map((hit) => [hit.episode_id, hit.start_s]));
      return rows.map((row) => ({ ...row, start_s: starts.get(String((row as { id?: string }).id)) ?? 0 }));
    }
    case "saved": {
      const items = episodesOf(person, params, limit, params.scope !== "skip-progress");
      // AD-SKIP-WATCH-01: episodes of followed shows with ad skipping On that are still getting ready (or could not finish), under their own heading on Downloads.
      if (params.scope === "skip-progress") {
        const waiting = new Set(episodesInProgress([...new Set(items.map((item) => item.source_id))]));
        const rows = items.filter((item) => waiting.has(item.id));
        return withEpisodeFields(person, rows, episodeRows(person, rows)).map((row) => ({ ...row, skip_group: "Getting ready for ad skipping" }));
      }
      return params.scope === "downloads" ? (() => { const downloaded = items.filter((item) => !(item.location as { url?: string }).url); return withEpisodeFields(person, downloaded, episodeRows(person, downloaded)); })() : params.scope === "snips" ? podcastSnipRowsForRoute(person, limit).map(({ start_s, snip_id, ...row }) => ({ ...row, id: snip_id, media_id: row.id, start_s })) : withEpisodeFields(person, items, episodeRows(person, items));
    }
    case "bookmarks": return bookmarkRows(person, limit);
    // PODCAST-PORT-03: the person's own saved filters, and the episodes one of them shows now.
    case "filters": return personFilters(person).map((collection) => { const view = viewOf(person, collection); return { id: view.id, title: view.title, summary: view.summary }; });
    case "filter-options": return params.scope === "shows"
      ? { as_of: new Date().toISOString(), rows: showRows(person, "all").map((row) => ({ id: row.id, label: row.title })) }
      : { as_of: new Date().toISOString(), rows: personFilters(person).map((collection) => ({ id: collection.id, label: collection.title })) };
    case "filter-draft": return draftRows(person, params);
    // The Filters page previews the options chosen so far; a saved filter id still shows what that filter keeps.
    case "filter-episodes": return episodeRows(person, params.filter ? filterEpisodes(person, params.filter, limit) : draftEpisodes(person, params, limit));
    case "stats": return podcastStatsRows(person, params.year ?? new Date().getFullYear());
    default: return null;
  }
});

registerItemView(APP, (person, item, view) => {
  const source = liveSourceById(item.source_id);
  const saved = !(item.location as { url?: string }).url;
  const out = { ...view, saved, queued: collectionIds(person, "queue").includes(item.id), copy_label: copyLabelOf(item) };
  // AD-MARK-01: the same status marks the episode rows draw (played, saved, ads), for the player's tool row.
  // EPISODE-DESC-01: the notes show what the episode is about; the show's links and promotions after it sit behind More. The line under the title is the episode number, date and length.
  if (item.kind === "podcast_episode") {
    const facts = (view as { facts?: unknown }).facts;
    const notes = splitEpisodeDescription(typeof view.description === "string" ? view.description : item.description);
    Object.assign(out, { description: notes.main, ...(notes.more ? { description_more: notes.more } : {}), ...(typeof facts === "string" && facts ? { meta_line: facts } : {}), ...(episodeNumberOf(item, notes.main) ? { meta_end: `Episode ${episodeNumberOf(item, notes.main)}` } : {}) });
  }
  const markFields = item.kind === "podcast_episode" ? podcastSkipRowFields(item.id, person, item.duration_s ?? null) : {};
  const adMarkState = typeof markFields.ad_state === "string" ? markFields.ad_state as AdState : null;
  Object.assign(out, { marks: episodeMarks(person, { played: false, saved }, adMarkState ? { state: adMarkState, count: typeof markFields.ad_count === "number" ? markFields.ad_count : 0, stage: typeof markFields.ad_stage === "string" ? markFields.ad_stage : undefined, progress: typeof markFields.ad_progress === "number" ? markFields.ad_progress : null } : null) });
  // TRANSCRIPT-EMPTY-01: with no transcript stored or published, and the ad scan not yet run, the Transcript tab says how to get one: the scan reads the episode and keeps the text.
  if (item.kind === "podcast_episode" && markFields.can_analyse === true && !storedTranscriptForItem(item.id) && !db.select().from(podcastTranscripts).where(eq(podcastTranscripts.itemId, item.id)).get()?.transcriptUrl) {
    Object.assign(out, { transcript_empty: "No transcript yet. Clean ads reads this episode and makes one.", transcript_empty_action: "Clean ads", transcript_empty_mark: "ads" });
  }
  const skipBindings = item.kind === "podcast_episode" ? podcastPlayerSkipBindings(skipPlanFor(item.id, person)) : null;
  let summaryFacts: string | undefined;
  if (item.kind === "podcast_episode") {
    const generated = podcastSummaryFor(person, item.id);
    if (generated) summaryFacts = `Summary\n${generated.summary}\n\nTakeaways\n${generated.takeaways.map((line, index) => `${index + 1}. ${line}`).join("\n")}`;
  }
  if (!source) return { ...out, ...(skipBindings ? { skip_ranges: skipBindings.ranges, skip_bar: skipBindings.bar, media_id: out.id } : {}), ...(summaryFacts ? { facts: summaryFacts } : {}) } as MediaItemView;
  // The show's "skip the first N seconds": a first listen starts there. (A resume keeps the person's own place.)
  const progress = getProgress(person.id, item.id);
  if (out.position_s === undefined && !progress && source.skip_intro_s > 0) out.position_s = source.skip_intro_s;
  // PODCAST-RATE-01: the speed this person last picked for the show, else the show's own speed; the play page's `player.rate` reads `show_rate`, and calls the route with `show_id`.
  // The Podcast speed setting is the start for a show with neither (the player no longer writes the setting: each show keeps its own).
  const kindSpeed = getPersonSettingValue(person, "audio.speed.podcast");
  const rate = showRateOf(person, source.id) ?? (source.speed || null) ?? (typeof kindSpeed === "number" && kindSpeed > 0 && kindSpeed !== 1 ? kindSpeed : null);
  return { ...out, ...(skipBindings ? { skip_ranges: skipBindings.ranges, skip_bar: skipBindings.bar, media_id: out.id } : {}), show_id: source.id, subtitle_href: `/apps/podcasts/show?id=${encodeURIComponent(source.id)}`, ...(rate ? { show_rate: rate } : {}), ...(source.speed ? { speed: source.speed } : {}), skip_intro_s: source.skip_intro_s, skip_outro_s: source.skip_outro_s, ...(summaryFacts ? { facts: summaryFacts } : {}) } as MediaItemView;
});
