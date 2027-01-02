// MEDIA-VIDEOS-01: the shared host every media app (Videos, Shows, Audio, Podcasts, Books) mounts under /api/plugins/<appId>. A media app
// is a catalog package whose pages bind to `contributes.data[]` ids; this file answers those ids from the one media record layer
// (access.ts, progress.ts, collections.ts) so no app keeps a store of its own. Rows are shaped for the kit's `media_shelf`, `billboard`
// and `player` nodes (docs/dev/media-library.md, "Media apps"). Every read goes through the person's band and each source's `visible_to`;
// a child is allowlist-only (design section 11): the household's library plus channels an adult followed for them, and no discovery rows.
import { savedItemText } from "./insights/textCleanup";
import { isGuestRole } from "@/lib/audience";
import { feedNarrowed, narrowToFeed } from "@/lib/videos/sources";
import { isGrantActive, listGrants } from "@/lib/grants";
import { registerMediaAppGate, titleAppAllowed } from "./appGate";
import { chaptersForMadeClip } from "@/lib/videos/chapters";
import { videoScopedData, withChannelAvatars } from "@/lib/videos/playlistData";
import { librarySortFor } from "@/lib/videos/librarySort";
import { withVideoByline } from "./videoByline";
import { listPicks } from "./familyPicks";
import { videoRules, wantsVideoRules } from "./videoFilters";
import { and, desc, eq, inArray, isNull, like, sql, type SQL } from "drizzle-orm";
import { db } from "@/db";
import { attachments, mediaItems, mediaSources, musicJobs, people, videoJobs } from "@/db/schema";
import { fileIsAdultOnly, fileLockState, mediaItemLocked } from "@/lib/adultLock";
import { musicJobLockState, musicRowIsLocked } from "@/lib/music/lock";
import type { MusicJob } from "@/lib/music/types";
import { loadManifestOnly } from "@/lib/plugins";
import { appIndexFloorOk, appVisibleTo } from "@/lib/apps";
import type { PersonRow } from "@/types";
import { MediaProgress as MediaProgressSchema } from "@maipai/spec/gen/ts/media-progress.js";
import { z } from "zod";
import { itemDetail } from "./items";
import { titleMatch } from "./textMatch";
import type { MediaBudget } from "./watchTime";
import { listLibrary } from "@/lib/library";
import { freshMediaPresence } from "@/lib/handoff";
import { stationItemView, previewStationItemView } from "./radio";
import { previewStationFor } from "./radioDirectory";
import { previewEpisodeView } from "./podcasts";
import { nowPlayingOf } from "./radioStream";
import { ownAutoplayOff } from "./youtubeBrowse";
import { watchFlags } from "./webWatch";
import { liveSourceById, noDiscovery, readableItem, sourceVisibleTo, stampsForPage } from "./access";
import { allowedBandsFor, bandAllows, mediaBandOf, trips } from "./band";
import { addItem, createCollection, removeItemFrom, resolveCollection, listCollections, setItems, setPointer } from "./collections";
import { itemFromRow, madeSourceId, sourcesFromRows, type MediaCollection, type MediaItem, type MediaSource } from "./model";
import { correctedStamp, getProgress, getProgressMany, percentOf, recentProgress, writeProgress } from "./progress";
import { nextHlc } from "@/lib/hlc";
import { createShare, deleteShare, listSharesForFile } from "@/lib/shares";
import { publicationFor, publishedFileIds } from "./publications";
import { playedFromUpNext, upNextIds } from "./upNextQueue";
import { canReadFileAudience, fileAudience, getPersonRole, isOwnerOrAdmin, listActivePeople } from "@/lib/access";
import { libraryProvenance } from "@/lib/libraryProvenance";
import { speakerAgeBand } from "@/lib/ageBand";
import { TranscriptError, transcriptRowForItem } from "@/lib/transcripts/store";

import { artistProfileFor, creditLines, mostCommon } from "./artistProfiles";
import { songFactFor } from "./songFacts";
import { getMade } from "@/lib/music/madeRecords";
import { maybeBackfillCovers } from "@/lib/music/coverBackfill";
import { MIX_SCOPES, musicMixData } from "./musicMixes";
import { musicLibraryData } from "./musicLibrary";
import { memberCandidates, memberPlaylists, ownPlaylists, playlistFor, playlistVisibility } from "./musicPlaylists";
import { albumKey, artistKey, albumOrder, groupTracks, radioTracks, shuffled } from "./music";
import type { Result } from "@/lib/result";
import { stampMediaById } from "@/lib/filter/ratingsSweep";
import { storedRatingFilter, type StoredStamp } from "@/lib/filter/stamps";
import { NOT_AVAILABLE_HERE } from "@/lib/notAvailable";
import { filterWebVideos } from "./webWatch";
import { webVideoOfItem, webItemGate } from "./webVideos";

export type MediaKind = MediaItem["kind"];
type ProductionSourceGate = (person: PersonRow, productionId: string) => boolean;
let productionSourceGate: ProductionSourceGate = () => true;
export function registerProductionSourceGate(gate: ProductionSourceGate): void { productionSourceGate = gate; }

/** The apps this host serves, and the item kinds each one is about. One definition: the route mount, the shell and the packages read it. */
export const MEDIA_APPS = {
  video: { kinds: ["video"] as MediaKind[], noun: "video" },
  shows: { kinds: ["episode", "film"] as MediaKind[], noun: "title" },
  audio: { kinds: ["track"] as MediaKind[], noun: "song" },
  podcasts: { kinds: ["podcast_episode"] as MediaKind[], noun: "episode" },
  books: { kinds: ["book", "audiobook", "chapter"] as MediaKind[], noun: "book" },
} as const;
export type MediaAppId = keyof typeof MEDIA_APPS;
export const MEDIA_APP_IDS = Object.keys(MEDIA_APPS) as MediaAppId[];
/** The shelf and billboard row every data id returns (the fields the page documents name). */
/** The standing collection an app's "later" list is: Watch later for the video apps, the queue for Podcasts (and the other audio apps). */
export const laterKindOf = (appId: MediaAppId): "watch_later" | "queue" => (appId === "podcasts" || appId === "audio" || appId === "books" ? "queue" : "watch_later");

export interface MediaRow {
  id: string;
  title: string;
  channel: string | null;
  summary: string;
  kind: MediaKind;
  thumbnail: string | null;
  backdrop: string | null;
  duration_s: number | null;
  /** The played share, 0 to 1; absent when nothing was played or the length is not known. */
  progress?: number;
  completed?: boolean;
  /** "Saved" (the copy is on this hub) or "Not saved" (stream only). */
  copy_label: string;
  action_label?: string;
}

export interface MediaItemView extends MediaRow {
  /** The day a file was made at home, for the watch page's maker line. */
  made_label?: string;
  song_fact?: { summary: string; url: string };
  /** MEDIA-DETAIL-04c: the Edit sheet shows only when true; the cover picker lists these (newest first, up to 24). */
  can_edit?: boolean;
  cover_choices?: Array<{ file_id: string; url: string; alt: string }>;
  lyrics?: string;
  timed_lyrics?: Array<{ t: number; line: string; section?: string | null }>;
  lyrics_lookup?: "available" | "none";
  /** Podcasts: the item is in this person's queue, and a copy is saved on the hub. */
  queued?: boolean;
  saved?: boolean;
  /** Podcasts: the show's own speed and skip seconds (media-source fields). */
  speed?: number;
  skip_intro_s?: number;
  skip_outro_s?: number;
  src: string;
  subtitle: string | null;
  description: string | null;
  poster: string | null;
  chapters: Array<{ start_s: number; title: string }>;
  captions: Array<{ src: string; srclang: string; label: string }>;
  position_s?: number;
  liked: boolean;
  watch_later: boolean;
  format?: "epub" | "pdf";
  locator?: unknown;
  parent_id?: string;
  linked?: MediaRow[];
  up_next?: { id: string; title: string; subtitle?: string; art?: string };
  /** ADULT-LOCK-05: plays only in its own page's player (no mini bar, no audio session, no resume). */
  adult_only?: boolean;
}

/** Whether `appId` is an installed, visible app for this person. A media app that is not installed falls through to the generic 404. */
export function mediaAppAllowed(person: PersonRow, appId: string): boolean {
  const loaded = loadManifestOnly(appId);
  if (!loaded.ok) return false;
  if (!loaded.value.contributes || !(loaded.value.contributes as { pages?: unknown[] }).pages?.length) return false;
  // NEWS-00 review: the person also clears the index page's floor, as on the plugin routes.
  return appVisibleTo(person, loaded.value) && appIndexFloorOk(person, appId) !== false;
}

/** A child (and a guest, read as a child) sees the household library plus channels an adult followed for them, and no discovery. */
export function allowlistOnly(person: PersonRow): boolean {
  return person.role === "guest" || mediaBandOf(person) === "child";
}

export { noDiscovery };

export function allowedSources(person: PersonRow): MediaSource[] {
  const live = sourcesFromRows(db.select().from(mediaSources).where(isNull(mediaSources.deletedAt)).all()).filter((source) => sourceVisibleTo(source, person) && (source.kind !== "production" || !source.production_id || productionSourceGate(person, source.production_id)));
  if (!allowlistOnly(person)) return live;
  // Allowlist: the household library roots, and any channel, feed or link an adult named this child for (an explicit `visible_to`).
  return live.filter((source) => source.kind === "root" || (Array.isArray(source.visible_to) && source.visible_to.includes(person.id)));
}

/** The person may read this item in this app (band, source, kind, allowlist). */
export function readableIn(person: PersonRow, appId: MediaAppId, id: string, stamps?: ReadonlyMap<string, StoredStamp>, sources?: readonly MediaSource[]): MediaItem | null {
  // `sources` is `allowedSources(person)` read once by a caller that checks many ids; without it, it is read at most once here.
  let allowed = sources;
  const allow = (): readonly MediaSource[] => (allowed ??= allowedSources(person));
  const item = readableItem(person, id, stamps);
  if (item && appId === "audio" && !allow().some((source) => source.id === item.source_id && source.kind === "root")) return null;
  if (!item || !(MEDIA_APPS[appId].kinds as readonly string[]).includes(item.kind) && !(appId === "audio" && item.kind === "sound")) return null;
  if (item.kind === "chapter") {
    const parent = item.parent_id ? readableItem(person, item.parent_id, stamps) : null;
    if (!parent || parent.kind !== "audiobook") return null;
  }
  if (allowlistOnly(person) && !allow().some((source) => source.id === item.source_id)) return null;
  return item;
}

export interface ItemFilter {
  where?: SQL;
  order?: SQL[];
  limit?: number;
  /** Only items from sources that are not a library folder (channels, feeds, links). */
  followedOnly?: boolean;
  all?: boolean;
  /** MEDIA-SCALE-01: filled in by the call: whether the database ran out of rows (no more to read), and the last row it read, for the next page. */
  report?: { exhausted: boolean; last?: { id: string; publishedAt: string | null } };
}

/** Items of the app's kinds this person may read, filtered by the stored stamp and the stored band (no word check runs here), in the given order. */
export function queryItems(person: PersonRow, appId: MediaAppId, filter: ItemFilter = {}): MediaItem[] {
  if (!titleAppAllowed(person, MEDIA_APPS[appId].kinds[0]!)) return [];
  let sources = allowedSources(person);
  // A song only played from YouTube Music is in history, not in the library.
  if (appId === "audio") sources = sources.filter((source) => source.kind === "root" && source.provenance !== "youtube-music-heard");
  if (filter.followedOnly) sources = sources.filter((source) => source.kind !== "root");
  if (sources.length === 0) return [];
  const conditions: SQL[] = [
    isNull(mediaItems.deletedAt), eq(mediaItems.hidden, false), inArray(mediaItems.kind, [...MEDIA_APPS[appId].kinds]),
    inArray(mediaItems.sourceId, sources.map((source) => source.id)), inArray(mediaItems.bandOk, allowedBandsFor(person)),
  ];
  if (filter.where) conditions.push(filter.where);
  if (appId === "books") conditions.push(sql`${mediaItems.kind} <> 'chapter'`);
  const limit = filter.limit ?? 50;
  const dbLimit = limit * 2 + 2;
  const rows = db.select().from(mediaItems).where(and(...conditions)).orderBy(...(filter.order ?? [desc(mediaItems.addedAt)])).limit(filter.all ? -1 : dbLimit).all();
  if (filter.report) {
    filter.report.exhausted = filter.all === true || rows.length < dbLimit;
    const lastRow = rows[rows.length - 1];
    if (lastRow) filter.report.last = { id: lastRow.id, publishedAt: lastRow.publishedAt ?? null };
  }
  const items: MediaItem[] = [];
  const stamped = storedRatingFilter("media_item", person, rows.map((row) => row.id)); // RATE-INGEST-01: the stored rating, beside today's checks
  const webAllows = webItemGate(person);
  for (const row of rows) {
    if (!stamped(row.id)) continue;
    // A stored row that no longer parses is left out and logged: one bad row never fails every shelf of every media app.
    let item: MediaItem;
    try {
      item = itemFromRow(row);
    } catch (error) {
      console.warn("[media] skipped a row that no longer parses:", row.id, error instanceof Error ? error.message.slice(0, 200) : String(error));
      continue;
    }
    if (bandAllows(person, item) && !mediaItemLocked(person, item) && webAllows(item)) items.push(item);
    if (!filter.all && items.length >= limit) break;
  }
  return items;
}

/** Generated Library files join the app shelves through the Library's own listing (and therefore its file sharing and audience gates).
 * A saved media-item wins when both records point at the same file. */
type MadeLibraryFile = ReturnType<typeof listLibrary>["items"][number];
export function madeFiles(person: PersonRow, appId: "audio" | "video"): MadeLibraryFile[] {
  const kind = appId === "audio" ? "audio" : "video";
  const savedFileIds = new Set(queryItems(person, appId, { all: true }).map((item) => (item.location as { file_id?: string }).file_id).filter((id): id is string => !!id));
  const files: MadeLibraryFile[] = [];
  let cursor: string | undefined;
  do {
    const page = listLibrary(person, { type: kind, origin: "made", sort: "newest", limit: 60, ...(cursor ? { cursor } : {}) });
    files.push(...page.items);
    cursor = page.next_cursor ?? undefined;
  } while (cursor);
  return files.filter((file) => {
    if (savedFileIds.has(file.id)) return false;
    const jobs = appId === "audio" ? db.select({ request: musicJobs.request }).from(musicJobs).where(eq(musicJobs.fileId, file.id)).all() : [];
    if (appId === "audio" && jobs.length && fileLockState(person, file.id) !== "open") return false;
    return !jobs.some((row) => { try { return !!(JSON.parse(row.request) as { sound?: unknown }).sound; } catch { return false; } });
  });
}

/** One made clip as a shelf row (Made at home, and the Create page's creations). */
export function madeVideoRow(viewer: PersonRow, file: MadeLibraryFile) {
  const words = publicationFor(viewer, file.id);
  return { id: file.id, title: words?.title || file.name, channel: file.owner.display_name || "Made at home", summary: words?.description ?? "", kind: "video" as const, thumbnail: file.thumb_url, backdrop: file.thumb_url, duration_s: file.duration_seconds, copy_label: "Saved", loop: `/api/files/${encodeURIComponent(file.id)}/content` };
}

export function madeFileFor(person: PersonRow, appId: "audio" | "video", id: string): MadeLibraryFile | null {
  return madeFiles(person, appId).find((file) => file.id === id) ?? null;
}

export function madeFileItemView(person: PersonRow, file: MadeLibraryFile, appId: "audio" | "video"): MediaItemView {
  const kind = appId === "audio" ? "track" : "video";
  const stored = appId === "video" ? db.select().from(attachments).where(eq(attachments.id, file.id)).get() : undefined;
  const words = stored ? madeVideoWords(person, stored) : null;
  const title = words?.title ?? (publicationFor(person, file.id)?.title || file.name);
  const poster = file.thumb_url;
  return {
    ...(words ? { made_label: `Made ${new Date(file.created_at).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" })}` } : {}),
    id: file.id, title, channel: file.owner.display_name || "Made at home", summary: "", kind, thumbnail: poster, backdrop: poster,
    duration_s: file.duration_seconds, copy_label: "Saved", src: `/api/files/${encodeURIComponent(file.id)}/content`,
    subtitle: null, description: words?.prompt || null, poster, chapters: [], captions: appId === "video" ? captionsForItem(person, file.id) : [], liked: appId === "video" && collectionIds(person, "liked").includes(file.id), watch_later: appId === "video" && collectionIds(person, "watch_later").includes(file.id),
    // ADULT-LOCK-05: an adult-only item plays only in its own page's player: the kit keeps it out of the host's element and the mini bar.
    ...(file.audience === "adult-only" ? { adult_only: true } : {}),
  };
}

/** Captions use the transcript route's own age and item visibility gate. */
function captionsForItem(person: PersonRow, itemId: string): MediaItemView["captions"] {
  try {
    const transcript = transcriptRowForItem(person, itemId);
    return transcript ? [{ src: `/api/transcripts/${encodeURIComponent(transcript.id)}/export?format=vtt`, srclang: transcript.language || "en", label: "Captions" }] : [];
  } catch (error) {
    if (error instanceof TranscriptError) return [];
    throw error;
  }
}

export function oneLine(text: string | null, max: number): string {
  const flat = (text ?? "").replace(/\s+/g, " ").trim();
  return flat.length <= max ? flat : `${flat.slice(0, max - 1).trimEnd()}…`;
}

// Every episode of a show carries the same cover (one stored file), but each has its own artwork address, so a list of them made the phone fetch the same picture
// once per row and the covers appeared one after another. Episodes with the same cover, show and rating share the address of the first of them seen, so the
// browser loads it once. The shared address is kept ten minutes and then looked up again.
const sharedCover = new Map<string, { id: string; until: number }>();
export const artworkUrl = (item: MediaItem): string | null => {
  if (!item.artwork) return null;
  let id = item.id;
  const fileId = item.kind === "podcast_episode" ? (item.artwork as { file_id?: unknown }).file_id : undefined;
  if (typeof fileId === "string" && fileId !== "") {
    const key = `${item.source_id}|${fileId}|${item.band_ok}|${item.advisory.explicit === true}`;
    const now = Date.now();
    const held = sharedCover.get(key);
    if (held && held.until > now) id = held.id;
    else { if (sharedCover.size > 2000) sharedCover.clear(); sharedCover.set(key, { id: item.id, until: now + 600_000 }); }
  }
  return `/api/media/items/${encodeURIComponent(id)}/artwork`;
};

/** A podcast's per-show "skip the last N seconds"; 0 for every other kind. */
function outroSecondsOf(item: MediaItem): number {
  if (item.kind !== "podcast_episode") return 0;
  return db.select({ outro: mediaSources.skipOutroS }).from(mediaSources).where(eq(mediaSources.id, item.source_id)).get()?.outro ?? 0;
}

/** The line under a title in a list: the channel for a video, "Today · The show" for a podcast episode (how Apple Podcasts says it). */
function eyebrowOf(item: MediaItem): string | null {
  if (item.kind !== "podcast_episode") return item.subtitle;
  return [whenLabel(item.external?.published_at ?? item.added_at), item.subtitle].filter(Boolean).join(" · ");
}

/** "Today", "Yesterday", "Tue", "Oct 10": how long ago, as Apple Podcasts says it. */
export function whenLabel(iso: string, now = new Date()): string {
  const day = (date: Date) => Date.UTC(date.getFullYear(), date.getMonth(), date.getDate());
  const then = new Date(iso);
  const days = Math.round((day(now) - day(then)) / 86_400_000);
  if (days <= 0) return "Today";
  if (days === 1) return "Yesterday";
  if (days < 7) return then.toLocaleDateString("en-US", { weekday: "short" });
  return then.toLocaleDateString("en-US", { month: "short", day: "numeric" });
}

export function copyLabelOf(item: MediaItem): string {
  return (item.location as { url?: string }).url ? "Not saved" : "Saved";
}

export interface RowContext {
  progressById: Map<string, { percent: number | null; completed: boolean }>;
}

export function contextFor(person: PersonRow, items: readonly MediaItem[]): RowContext {
  const progressById = new Map<string, { percent: number | null; completed: boolean }>();
  for (const progress of getProgressMany(person.id, items.map((item) => item.id))) {
    const item = items.find((candidate) => candidate.id === progress.media_id);
    progressById.set(progress.media_id, { percent: percentOf(progress.position, progress.duration_s ?? item?.duration_s ?? null), completed: progress.completed });
  }
  for (const item of items) {
    if (item.kind !== "audiobook") continue;
    const parts = itemDetail(person, item).parts;
    if (!parts.length) continue;
    const progress = getProgressMany(person.id, parts.map((part) => part.id));
    const duration = parts.reduce((sum, part) => sum + (part.duration_s ?? 0), 0);
    const played = parts.reduce((sum, part) => {
      const saved = progress.find((row) => row.media_id === part.id);
      return sum + (saved?.completed ? part.duration_s ?? 0 : saved && "seconds" in saved.position ? Math.min(saved.position.seconds, part.duration_s ?? saved.position.seconds) : 0);
    }, 0);
    progressById.set(item.id, { percent: duration > 0 ? played / duration * 100 : null, completed: progress.length === parts.length && progress.every((row) => row.completed) });
  }
  return { progressById };
}

export function rowOf(item: MediaItem, context: RowContext): MediaRow {
  const seen = context.progressById.get(item.id);
  const art = artworkUrl(item);
  const row: MediaRow = {
    id: item.id, title: item.title, channel: eyebrowOf(item), summary: oneLine(item.description, 140) || item.subtitle || "", kind: item.kind, thumbnail: art, backdrop: art,
    duration_s: item.duration_s, copy_label: copyLabelOf(item),
    ...(item.kind === "book" || item.kind === "audiobook" ? { action_label: item.kind === "book" ? "Read" : "Listen" } : {}),
  };
  if (seen?.completed) row.completed = true;
  else if (seen?.percent !== null && seen?.percent !== undefined && seen.percent > 0) row.progress = Math.min(1, Math.round(seen.percent) / 100);
  return row;
}

export function rowsOf(person: PersonRow, items: readonly MediaItem[]): MediaRow[] {
  const visible = items.filter((item) => {
    const web = webVideoOfItem(item);
    return !web || filterWebVideos({ person }, [web]).length > 0;
  });
  const context = contextFor(person, visible);
  return visible.map((item) => rowOf(item, context));
}

/** Items in the order of `ids`, the ones this person may read in this app. */
export function itemsInOrder(person: PersonRow, appId: MediaAppId, ids: readonly string[], limit: number): MediaItem[] {
  const items: MediaItem[] = [];
  const stamps = stampsForPage(person, ids);
  const sources = allowedSources(person);
  for (const id of ids) {
    const item = readableIn(person, appId, id, stamps, sources);
    if (item) items.push(item);
    if (items.length >= limit) break;
  }
  return items;
}

/** Standing video lists can contain catalog items and generated Library files; every candidate still passes its normal viewer gate. */
function listedRows(person: PersonRow, appId: MediaAppId, ids: readonly string[], limit: number): MediaRow[] {
  const seen = new Set<string>();
  const out: MediaRow[] = [];
  for (const id of ids) {
    if (seen.has(id)) continue;
    seen.add(id);
    const item = readableIn(person, appId, id);
    if (item) out.push(...rowsOf(person, [item]));
    else if (appId === "video") {
      const file = madeFileFor(person, "video", id);
      if (file) out.push(madeVideoRow(person, file) as unknown as MediaRow);
    }
    if (out.length >= limit) break;
  }
  return out;
}

export const collectionIds = (person: PersonRow, kind: "liked" | "watch_later" | "queue"): string[] => (resolveCollection(person.id, kind)?.items ?? []).map((entry) => entry.file_id ?? entry.media_id!);

// ---- the data ids ---------------------------------------------------------------------------------------------------------------

export interface DataParams {
  /** YouTube lists: the next-page token of the last row shown. */
  after?: string;
  /** VIDEO-SOURCES-01: set by the Video home page's own lists, which follow the person's source choice; `source` is its chip. */
  feed?: string;
  source?: string;
  /** HANDOFF-01: the screen asking, so `continue-here` never offers it what it is itself playing. */
  screen?: string;
  id?: string;
  /** The playlist the watch page is playing through. */
  list?: string;
  /** What `id` names, for a data id that serves more than one page (Audio's `header`: album, artist or playlist). */
  scope?: string;
  channel?: string;
  query?: string;
  series?: string;
  season?: number;
  genre?: string;
  status?: string;
  /** Podcasts: the id of a saved episode filter. */
  filter?: string;
  /** YouTube search result kind. */
  group?: string;
  /** YouTube channel saved shelf ordering. */
  order?: string;
  year?: number;
  /** Podcasts, the new-filter pickers: copy (saved), length, within (days) and show (a source id). `status` is unplayed or in_progress. */
  copy?: string;
  length?: string;
  within?: string;
  show?: string;
  /** VIDEO-UI-06, Videos `recipes` scope `clips`: which My clips tab (all, favorites, uploaded). */
  view?: string;
  /** PARITY-01, Audio `songs` scope `library` and Videos `library`: the sort (recents, a-z, creator) and the kind chip (all, songs, albums, artists, playlists). */
  sort?: string;
  kind?: string;
  shelf?: string;
  /** MEDIA-PARITY-02, Audio: which browser or device is asking (set by the route from its session, never from the body); a Library row says whether this device keeps it for offline play. */
  device?: string;
  /** VIDEO-UI-06, Videos `recipes` scope `feed`: the Type filter (all, video, still). */
  type?: string;
  /** VIDEO-UI-06, Videos `recipes` scope `feed`: only the clips the person marked as favorites. */
  favorites?: boolean;
  hidden?: boolean;
  limit?: number;
}

export function safeText(value: unknown): string {
  return typeof value === "string" && !/\{[^{}]+\}/.test(value) ? value : "";
}

function shortPromptTitle(prompt: string): string {
  const clause = (prompt.split(/[.!?](?:\s|$)|[,;:\n]/, 1)[0] ?? prompt).trim().replace(/[\s.,;:!?-]+$/g, "");
  if (clause.length <= 60) return clause;
  return `${clause.slice(0, 60).replace(/\s+\S*$/, "").replace(/[\s.,;:!?-]+$/g, "")}`;
}

export function visibilityForFile(person: PersonRow, fileId: string, canManage: boolean, adultOnly: boolean) {
  const active = listActivePeople();
  const rows = listSharesForFile(fileId);
  const current = rows.flatMap((share) => {
    if (share.to === "household") return [{ id: "household", name: "Everyone in the home", avatar_url: null }];
    const recipient = active.find((candidate) => candidate.id === share.to);
    if (!recipient || (!canManage && recipient.id !== person.id)) return [];
    return [{ id: recipient.id, name: recipient.displayName, avatar_url: null, avatar_seed: recipient.avatarSeed }];
  });
  const candidates = canManage ? [
    ...(!adultOnly ? [{ id: "household", name: "Everyone in the home", avatar_url: null }] : []),
    ...active.filter((candidate) => candidate.id !== person.id && (!adultOnly || speakerAgeBand(candidate, new Date()) === "adult"))
      .map((candidate) => ({ id: candidate.id, name: candidate.displayName, avatar_url: null, avatar_seed: candidate.avatarSeed })),
  ] : [];
  return {
    visibility: { mode: rows.length ? "shared" : "private", people: current, can_manage: canManage },
    candidates,
  };
}

export function canManageMadeFile(person: PersonRow, ownerId: string): boolean {
  if (person.role === "child") return false;
  return person.id === ownerId || (isOwnerOrAdmin(person) && getPersonRole(ownerId) === "child");
}

/** What a made video is called and described by: the words its maker gave it, else a short title the hub's model wrote from the prompt, else the prompt's first words. */
function madeVideoWords(person: PersonRow, file: typeof attachments.$inferSelect): { title: string; prompt: string } {
  const metadata = libraryProvenance(file.provenance) as Record<string, unknown>;
  const jobId = typeof metadata.job === "string" ? metadata.job : "";
  const job = jobId ? db.select().from(videoJobs).where(and(eq(videoJobs.id, jobId), eq(videoJobs.personId, file.ownerPersonId))).get() : undefined;
  const prompt = safeText(job?.prompt) || safeText(metadata.prompt);
  let request: Record<string, unknown> = {};
  try { request = JSON.parse(job?.request ?? "{}") as Record<string, unknown>; } catch { request = {}; }
  const given = publicationFor(person, file.id)?.title || safeText(metadata.title) || safeText(request.title);
  const title = given || (prompt ? savedItemText(person, { source: "made", id: file.id, caption: prompt })?.title : "") || shortPromptTitle(prompt) || "Made at home";
  return { title, prompt };
}

function videoCreation(person: PersonRow, id: string): unknown[] {
  const made = madeFileFor(person, "video", id);
  if (made) {
    const file = db.select().from(attachments).where(eq(attachments.id, id)).get();
    if (!file || file.deletedAt !== null || !canReadFileAudience(person, file)) return [];
    const { title, prompt } = madeVideoWords(person, file);
    const owner = db.select().from(people).where(eq(people.id, file.ownerPersonId)).get();
    const canManage = canManageMadeFile(person, file.ownerPersonId);
    const adultOnly = fileAudience(file.provenance) === "adult-only";
    const share = visibilityForFile(person, id, canManage, adultOnly);
    return [{ id, title, description: prompt, creator: owner
      ? { name: owner.displayName, avatar_url: null, avatar_seed: owner.avatarSeed, href: `/people/${encodeURIComponent(owner.id)}` }
      : { label: "Made at home" }, made_at: made.created_at, visibility: share.visibility }];
  }
  const item = readableIn(person, "video", id);
  if (!item) return [];
  const source = liveSourceById(item.source_id);
  if (!source) return [];
  const shared = source.visible_to === "household";
  const household = shared ? listActivePeople().map((candidate) => ({ id: candidate.id, name: candidate.displayName, avatar_url: null, avatar_seed: candidate.avatarSeed })) : [];
  return [{ id, title: safeText(item.title) || "Video", description: safeText(item.description), creator: { name: safeText(item.subtitle) || safeText(source.label) || "Video source" }, made_at: item.added_at,
    visibility: { mode: shared ? "shared" : "private", people: household, can_manage: false } }];
}

function videoCreationPeople(person: PersonRow, id: string): unknown[] {
  const made = madeFileFor(person, "video", id);
  if (!made) return [];
  const file = db.select().from(attachments).where(eq(attachments.id, id)).get();
  if (!file || file.deletedAt !== null || !canReadFileAudience(person, file)) return [];
  const canManage = canManageMadeFile(person, file.ownerPersonId);
  return visibilityForFile(person, id, canManage, fileAudience(file.provenance) === "adult-only").candidates;
}

export function changeVideoCreationShare(person: PersonRow, op: "add" | "remove" | "private", id: string, target?: string) {
  const file = db.select().from(attachments).where(eq(attachments.id, id)).get();
  if (!file || file.deletedAt !== null || file.origin === "fetched" || !canReadFileAudience(person, file)) return { ok: false as const, status: 404, error: "Video unavailable. Go back to Videos and choose another." };
  if (!madeFileFor(person, "video", id)) return { ok: false as const, status: 404, error: "Video unavailable. Go back to Videos and choose another." };
  if (!canManageMadeFile(person, file.ownerPersonId)) return { ok: false as const, status: 403, error: "Only the owner or an admin may change who sees this video." };
  if (person.role === "child") return { ok: false as const, status: 403, error: NOT_AVAILABLE_HERE };
  if (op === "add") {
    if (!target) return { ok: false as const, status: 400, error: "Choose someone in your home." };
    const result = createShare(person, { fileId: id, to: target, provenance: "videos:creation-header" });
    if (!result.ok) return result;
  } else {
    const matching = listSharesForFile(id).filter((share) => op === "private" || share.to === target);
    for (const share of matching) {
      const result = deleteShare(person, share.id);
      if (!result.ok) return result;
    }
  }
  const refreshed = videoCreation(person, id)[0];
  return { ok: true as const, value: refreshed ?? { visibility: visibilityForFile(person, id, true, fileAudience(file.provenance) === "adult-only").visibility } };
}

function musicCreation(person: PersonRow, id: string): unknown[] {
  const item = readableIn(person, "audio", id);
  const fileId = (item?.location as { file_id?: string } | undefined)?.file_id ?? id;
  const file = db.select().from(attachments).where(eq(attachments.id, fileId)).get();
  if (file && libraryProvenance(file.provenance).writer === "music-gen") {
    if (file.deletedAt !== null || !canReadFileAudience(person, file) || fileLockState(person, fileId) !== "open") return [];
    const metadata = libraryProvenance(file.provenance);
    const jobId = typeof metadata.job_id === "string" ? metadata.job_id : typeof metadata.job === "string" ? metadata.job : "";
    const job = jobId ? db.select().from(musicJobs).where(and(eq(musicJobs.id, jobId), eq(musicJobs.personId, file.ownerPersonId))).get() : undefined;
    if (job && musicRowIsLocked(person, job.id)) return [];
    let request: Record<string, unknown> = {};
    try { request = JSON.parse(job?.request ?? "{}") as Record<string, unknown>; } catch { request = {}; }
    const title = safeText(request.title) || safeText(metadata.title) || "Made at home";
    const description = safeText(request.lyrics) || safeText(request.description) || safeText(request.style);
    const owner = db.select().from(people).where(eq(people.id, file.ownerPersonId)).get();
    const canManage = canManageMadeFile(person, file.ownerPersonId);
    const share = visibilityForFile(person, fileId, canManage, fileAudience(file.provenance) === "adult-only");
    return [{ id: fileId, title, description, creator: owner
      ? { name: owner.displayName, avatar_url: null, avatar_seed: owner.avatarSeed, href: `/people/${encodeURIComponent(owner.id)}` }
      : { label: "Made at home" }, made_at: file.createdAt, visibility: share.visibility }];
  }
  if (!item) return [];
  const source = liveSourceById(item.source_id);
  if (!source) return [];
  const members = listActivePeople();
  const recipients = source.visible_to === "household"
    ? members
    : Array.isArray(source.visible_to) ? members.filter((candidate) => source.visible_to.includes(candidate.id)) : [];
  const shared = source.visible_to === "household" || recipients.length > 1;
  const household = shared ? recipients.map((candidate) => ({ id: candidate.id, name: candidate.displayName, avatar_url: null, avatar_seed: candidate.avatarSeed })) : [];
  return [{ id: item.id, title: safeText(item.title) || "Song", description: safeText(item.description), creator: { name: safeText(item.subtitle) || safeText(source.label) || "Audio library" }, made_at: item.added_at,
    visibility: { mode: shared ? "shared" : "private", people: household, can_manage: false } }];
}

function musicCreationPeople(person: PersonRow, id: string): unknown[] {
  const item = readableIn(person, "audio", id);
  const fileId = (item?.location as { file_id?: string } | undefined)?.file_id ?? id;
  const file = db.select().from(attachments).where(eq(attachments.id, fileId)).get();
  if (!file || file.deletedAt !== null || !canReadFileAudience(person, file) || fileLockState(person, fileId) !== "open" || libraryProvenance(file.provenance).writer !== "music-gen") return [];
  const meta = libraryProvenance(file.provenance), jobId = typeof meta.job_id === "string" ? meta.job_id : typeof meta.job === "string" ? meta.job : "";
  if (jobId && musicRowIsLocked(person, jobId)) return [];
  return visibilityForFile(person, fileId, canManageMadeFile(person, file.ownerPersonId), fileAudience(file.provenance) === "adult-only").candidates;
}

export function changeMusicCreationShare(person: PersonRow, op: "add" | "remove" | "private", id: string, target?: string) {
  const item = readableIn(person, "audio", id);
  const fileId = (item?.location as { file_id?: string } | undefined)?.file_id ?? id;
  const file = db.select().from(attachments).where(eq(attachments.id, fileId)).get();
  if (!file || file.deletedAt !== null || file.origin === "fetched" || !canReadFileAudience(person, file) || fileLockState(person, fileId) !== "open" || libraryProvenance(file.provenance).writer !== "music-gen") return { ok: false as const, status: 404, error: "Song unavailable. Go back to Audio and choose another." };
  const meta = libraryProvenance(file.provenance), jobId = typeof meta.job_id === "string" ? meta.job_id : typeof meta.job === "string" ? meta.job : "";
  if (jobId && musicRowIsLocked(person, jobId)) return { ok: false as const, status: 404, error: "Song unavailable. Go back to Audio and choose another." };
  if (!canManageMadeFile(person, file.ownerPersonId)) return { ok: false as const, status: 403, error: "Only the owner or an admin may change who sees this song." };
  if (person.role === "child") return { ok: false as const, status: 403, error: NOT_AVAILABLE_HERE };
  if (op === "add") {
    if (!target) return { ok: false as const, status: 400, error: "Choose someone in your home." };
    const result = createShare(person, { fileId, to: target, provenance: "music:creation-header" });
    if (!result.ok) return result;
  } else {
    const matching = listSharesForFile(fileId).filter((share) => op === "private" || share.to === target);
    for (const share of matching) {
      const result = deleteShare(person, share.id);
      if (!result.ok) return result;
    }
  }
  return { ok: true as const, value: musicCreation(person, fileId)[0] };
}

/** Ids whose rows are discovery: a child gets none (allowlist-only). */
export const DISCOVERY_IDS = ["featured", "new", "recent", "more-from"] as const;

/** An app's own data ids (Podcasts adds shows, episodes, queue, saved): answered after the shared ones, so a package cannot shadow them. */
export type AppDataHook = (person: PersonRow, dataId: string, params: DataParams) => unknown | null;
// More than one module may extend an app (Audio: the library views and the radio recordings): hooks chain, the first non-null answer wins.
const appDataHooks = new Map<MediaAppId, AppDataHook[]>();
export function registerMediaAppData(appId: MediaAppId, hook: AppDataHook): void { appDataHooks.set(appId, [...(appDataHooks.get(appId) ?? []), hook]); }

/** A hook that adds fields to an item view for its app (stream address, saved, queued, per-show skips). */
export type ItemViewHook = (person: PersonRow, item: MediaItem, view: MediaItemView) => MediaItemView;
const itemViewHooks = new Map<MediaAppId, ItemViewHook[]>();
/** A made file (a clip or song from the Library) is not a media item, so its play view has its own hook list. */
export type MadeFileViewHook = (person: PersonRow, file: MadeLibraryFile, view: MediaItemView) => MediaItemView;
const madeFileViewHooks = new Map<MediaAppId, MadeFileViewHook[]>();
export function registerMadeFileView(appId: MediaAppId, hook: MadeFileViewHook): void { madeFileViewHooks.set(appId, [...(madeFileViewHooks.get(appId) ?? []), hook]); }
export function registerItemView(appId: MediaAppId, hook: ItemViewHook): void { itemViewHooks.set(appId, [...(itemViewHooks.get(appId) ?? []), hook]); }

export function mediaAppDataRaw(person: PersonRow, appId: MediaAppId, dataId: string, params: DataParams): MediaRow[] | MediaItemView | MediaItemView[] | { as_of: string; rows: Array<{ id: string; label: string }> } | null {
  if (appId === "video" && dataId === "library" && params.scope === "family-picks") {
    const picks = listPicks(person).items;
    const rows = mediaAppDataRaw(person, "video", "library", {}) as MediaRow[];
    const byId = new Map(rows.map((row) => [row.id, row]));
    return picks.flatMap((pick) => {
      const row = byId.get(pick.media_id);
      return row ? [{ ...row, id: pick.media_id, vote_count: pick.votes, voted: pick.voted, added_by_name: pick.added_by ?? "Someone", top: pick.top,
        top_label: pick.top ? "Top pick" : "", pick_details: `${pick.top ? "Top pick · " : ""}${pick.votes} votes · Added by ${pick.added_by ?? "Someone"}`, vote_action_label: pick.voted ? "Remove vote" : "Vote" }] : [];
    });
  }
  const limit = Math.min(Math.max(params.limit ?? 20, 1), 200);
  dataId = dataId.replace(/_/g, "-"); // manifest ids use hyphens; the underscore spelling of a page written earlier still answers
  if (noDiscovery(person) && (DISCOVERY_IDS as readonly string[]).includes(dataId)) return [];
  // Up next outside Audio is a suggestion list (series order, then the newest); Audio's up-next is the person's own queue.
  if (noDiscovery(person) && dataId === "up-next" && appId !== "audio") return [];
  // HANDOFF-01: at most one row, the newest thing another of the person's screens is playing in this app, readable now.
  if (dataId === "continue-here") {
    for (const { device, media } of freshMediaPresence(person)) {
      if (device.id === params.screen) continue;
      const item = readableIn(person, appId, media.media_id);
      if (item) return rowsOf(person, [item]).map((row) => ({ ...row, position_s: Math.floor(media.position_s), copy_label: `On ${device.name}` }));
    }
    return [];
  }
  if (appId === "shows") return showsData(person, dataId, params, limit) as ReturnType<typeof mediaAppData>;
  if (appId === "books") {
    const titles = () => queryItems(person, "books", { all: true, order: [sql`lower(${mediaItems.title})`] });
    if (dataId === "books" || dataId === "audiobooks") return rowsOf(person, titles().filter((item) => item.kind === (dataId === "books" ? "book" : "audiobook")));
    if (dataId === "continue-reading" || dataId === "continue-listening") {
      const found = new Set<string>(); const items: MediaItem[] = [];
      for (const progress of recentProgress(person.id, 200)) {
        if (progress.completed || (percentOf(progress.position, progress.duration_s) ?? 0) <= 0) continue;
        let item = readableIn(person, "books", progress.media_id);
        if (item?.kind === "chapter" && item.parent_id) item = readableIn(person, "books", item.parent_id);
        if (!item || item.kind !== (dataId === "continue-reading" ? "book" : "audiobook") || found.has(item.id)) continue;
        found.add(item.id); items.push(item);
      }
      return rowsOf(person, items.slice(0, limit));
    }
    if (dataId === "series") {
      const groups = new Map<string, MediaItem[]>();
      for (const item of titles()) if (item.series) groups.set(item.series, [...(groups.get(item.series) ?? []), item]);
      return [...groups].sort(([a], [b]) => a.localeCompare(b)).map(([series, items]) => ({ ...rowsOf(person, [items[0]!])[0]!, title: series, series, summary: `${items.length} book${items.length === 1 ? "" : "s"}` }));
    }
    if (dataId === "series-items") return rowsOf(person, titles().filter((item) => item.series === params.series).sort((a, b) => (a.series_index ?? 0) - (b.series_index ?? 0) || a.title.localeCompare(b.title)));
    if (dataId === "editions" || dataId === "linked-editions") {
      const item = params.id ? readableIn(person, "books", params.id) : null;
      const parent = item?.kind === "chapter" && item.parent_id ? readableIn(person, "books", item.parent_id) : item;
      return parent ? rowsOf(person, [...(dataId === "editions" ? [parent] : []), ...itemDetail(person, parent).linked.filter((linked) => readableIn(person, "books", linked.id))]) : [];
    }
    if (dataId === "chapters") {
      const item = params.id ? readableIn(person, "books", params.id) : null;
      const parent = item?.kind === "chapter" && item.parent_id ? readableIn(person, "books", item.parent_id) : item;
      if (!parent) return [];
      const parts = itemDetail(person, parent).parts.filter((part) => readableIn(person, "books", part.id));
      if (parts.length) return rowsOf(person, parts).map((row, index) => ({ ...row, key: row.id, index: index + 1 }));
      const saved = getProgress(person.id, parent.id); const at = saved && "seconds" in saved.position ? saved.position.seconds : 0;
      return parent.chapters.map((chapter, index) => {
        const end = parent.chapters[index + 1]?.start_s ?? parent.duration_s ?? chapter.start_s; const length = Math.max(0, end - chapter.start_s);
        const row: MediaRow & { key: string; index: number; position_s: number } = { ...rowOf(parent, contextFor(person, [parent])), key: `${parent.id}-${index}`, index: index + 1, title: chapter.title, duration_s: length || null, position_s: chapter.start_s };
        delete row.progress; delete row.completed;
        if (saved?.completed || (length > 0 && at >= end)) row.completed = true;
        else if (length > 0 && at > chapter.start_s) row.progress = Math.min(1, (at - chapter.start_s) / length);
        return row;
      });
    }
  }
  // MEDIA-HEADER-01: Audio's songs and Videos' library, asked with a `query`, are the app's search results.
  if (params.query !== undefined && params.scope !== "top" && ((appId === "audio" && dataId === "songs") || (appId === "video" && dataId === "library"))) {
    const q = params.query.trim();
    return q.length < 2 ? [] : rowsOf(person, queryItems(person, appId, { where: titleMatch(q), limit }));
  }
  if (appId === "audio") {
    const audio = musicData(person, dataId, params);
    if (audio !== null) return audio as never;
  }
  switch (dataId) {
    case "creation":
      return appId === "video" && params.id
        ? (params.scope === "people" ? videoCreationPeople(person, params.id) : videoCreation(person, params.id)) as never
        : null;
    case "made-at-home":
      return appId === "video" ? madeFiles(person, "video").slice(0, params.limit ? limit : 16).map((file) => madeVideoRow(person, file)) : null;
    case "featured": {
      // A billboard wants pictures: the newest items that have one, else the newest.
      const items = queryItems(person, appId, { limit: params.limit ?? 12 });
      const pictured = items.filter((item) => item.artwork);
      // Video: a home with no catalog items still has what it made; the billboard shows the newest made clips instead of vanishing.
      if (items.length === 0 && appId === "video") return madeFiles(person, "video").slice(0, params.limit ?? 3).map((file) => { const row = madeVideoRow(person, file) as Record<string, unknown>; return { ...row, backdrop: row.thumbnail, summary: row.subtitle ?? "", channel: "your home" }; }) as never;
      return rowsOf(person, (pictured.length > 0 ? pictured : items).slice(0, params.limit ?? 5));
    }
    case "continue": {
      const ids: string[] = [];
      for (const progress of recentProgress(person.id, 80)) if (!progress.completed && (percentOf(progress.position, progress.duration_s) ?? 1) > 0) ids.push(progress.media_id);
      const items = itemsInOrder(person, appId, ids, limit);
      return rowsOf(person, items).filter((row) => row.progress === undefined || row.progress < 1);
    }
    case "new": {
      const items = queryItems(person, appId, { followedOnly: true, limit: Math.max(limit, 40) });
      const published = (item: MediaItem) => item.external?.published_at ?? item.added_at;
      const context = contextFor(person, items);
      return items.sort((a, b) => published(b).localeCompare(published(a))).filter((item) => !context.progressById.get(item.id)?.completed).slice(0, limit).map((item) => rowOf(item, context));
    }
    case "recent":
      return rowsOf(person, queryItems(person, appId, { limit }));
    case "more-from": {
      // The channel (or folder) the person watches most, minus what they finished.
      const counts = new Map<string, number>();
      for (const progress of recentProgress(person.id, 200)) {
        const item = readableIn(person, appId, progress.media_id);
        if (item?.subtitle) counts.set(item.subtitle, (counts.get(item.subtitle) ?? 0) + 1);
      }
      const top = [...counts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0];
      if (!top) return [];
      const items = queryItems(person, appId, { where: eq(mediaItems.subtitle, top), limit: 40 });
      const context = contextFor(person, items);
      return items.filter((item) => !context.progressById.get(item.id)?.completed).slice(0, limit).map((item) => rowOf(item, context));
    }
    case "liked":
      return listedRows(person, appId, [...collectionIds(person, "liked")].reverse(), limit);
    case "again": {
      const ids = recentProgress(person.id, 120).filter((progress) => progress.completed).map((progress) => progress.media_id);
      return rowsOf(person, itemsInOrder(person, appId, ids, limit));
    }
    case "watch-later":
      return listedRows(person, appId, collectionIds(person, "watch_later"), 200);
    case "queue":
      return listedRows(person, appId, collectionIds(person, "queue"), 200);
    case "history":
      return rowsOf(person, itemsInOrder(person, appId, recentProgress(person.id, 120).map((progress) => progress.media_id), 60));
    case "library": {
      // A scoped read belongs to a registered hook (the saved web video lists), and is empty without one.
      if (appId === "video" && params.scope?.startsWith("youtube-")) return hookRows(person, appId, dataId, params);
      const where = params.channel ? eq(mediaItems.subtitle, params.channel) : undefined;
      const items = queryItems(person, appId, { where, limit: Math.max(limit, 100), order: [sql`lower(coalesce(${mediaItems.subtitle}, ''))`, sql`lower(${mediaItems.title})`] });
      return rowsOf(person, items);
    }
    case "channels": {
      // MEDIA-ONLINE-01: a scoped read of this id belongs to a registered hook (the manifest holds 16 data ids and Video is full).
      if (params.scope) return hookRows(person, appId, dataId, params);
      const items = queryItems(person, appId, { limit: 500 });
      // Family members who have published a clip this person may see are creators like any channel.
      const published = appId === "video" ? publishedFileIds() : null;
      const creators = published?.size ? madeFiles(person, "video").filter((file) => published.has(file.id)).map((file) => file.owner.display_name) : [];
      const names = [...new Set([...items.map((item) => item.subtitle), ...creators].filter((name): name is string => !!name))].sort((a, b) => a.localeCompare(b));
      return { as_of: new Date().toISOString(), rows: names.map((name) => ({ id: name, label: name })) };
    }
    case "up-next": {
      if (appId === "video" && params.id && madeFileFor(person, "video", params.id)) {
        return madeFiles(person, "video").filter((file) => file.id !== params.id).slice(0, limit).map((file) => {
          const stored = db.select().from(attachments).where(eq(attachments.id, file.id)).get();
          const row = madeVideoRow(person, file);
          return { ...row, ...(stored ? { title: madeVideoWords(person, stored).title } : {}), byline: row.channel };
        });
      }
      const item = params.id ? readableIn(person, appId, params.id) : null;
      if (!item) return [];
      return rowsOf(person, upNextItems(person, appId, item, limit));
    }
    case "item": {
      if (params.id && appId === "audio") {
        const station = stationItemView(person, params.id, nowPlayingOf(params.id));
        if (station) return station as never;
        const preview = previewStationFor("household", params.id);
        if (preview && mediaBandOf(person) !== "child" && !(/adult|porn|xxx|erotic/i.test(preview.tags.join(" ")) && mediaBandOf(person) !== "adult")) return previewStationItemView(person, preview, nowPlayingOf(params.id)) as never;
      }
      if (params.id && appId === "podcasts" && params.id.includes("#")) {
        const preview = previewEpisodeView(person, params.id);
        if (preview) return preview as never;
      }
      if (params.id && (appId === "audio" || appId === "video")) {
        const file = madeFileFor(person, appId, params.id);
        if (file) { const view = madeFileItemView(person, file, appId); const withChapters = appId === "video" ? { ...view, chapters: chaptersForMadeClip(person, file.id) } : view; return (madeFileViewHooks.get(appId) ?? []).reduce((current, hook) => hook(person, file, current) ?? current, withChapters); }
      }
      const item = params.id ? readableIn(person, appId, params.id) : null;
      if (item && appId === "video") playedFromUpNext("video", person.id, item.id);
      return item ? (appId === "books" ? bookItemView(person, item) : itemView(person, appId, item)) : [];
    }
    case "item-actions": {
      const item = params.id ? readableIn(person, appId, params.id) : null;
      if (!item) return [];
      return actionRows(person, item) as never;
    }
    default:
      return hookRows(person, appId, dataId, params);
  }
}

function hookRows(person: PersonRow, appId: MediaAppId, dataId: string, params: DataParams): MediaRow[] | null {
  for (const hook of appDataHooks.get(appId) ?? []) {
    const rows = hook(person, dataId, params) as MediaRow[] | null | undefined;
    if (rows != null) return rows;
  }
  return null;
}

/** Page documents use `{field}` as a field lookup. A missing row value must never
 * leak that template token into a person's screen; empty text is the safe fallback. */
export function safeTemplateFields<T>(value: T): T {
  if (Array.isArray(value)) return value.map((row) => safeTemplateFields(row)) as T;
  if (value && typeof value === "object") {
    const record = value as Record<string, unknown>;
    const copy = { ...record };
    if ("channel" in copy && (copy.channel === null || copy.channel === undefined)) copy.channel = "";
    return copy as T;
  }
  return value;
}

const FEED_LISTS: Record<string, number> = { "made-at-home": 16, featured: 5, continue: 20, new: 20, recent: 20, "more-from": 20, again: 20, library: 200, recipes: 24 };

export function mediaAppData(person: PersonRow, appId: MediaAppId, dataId: string, params: DataParams): ReturnType<typeof mediaAppDataRaw> {
  // VIDEO-SOURCES-01: the feed's lists lose the sources this person left out. Asked wide first, so a narrowed shelf still fills.
  const id = dataId.replace(/_/g, "-");
  if (appId === "video" && params.feed && FEED_LISTS[id] !== undefined && (id !== "recipes" || params.scope === "short") && feedNarrowed(person, params.source)) {
    const rows = buildMediaAppData(person, appId, dataId, { ...params, limit: 200 });
    if (Array.isArray(rows)) return narrowToFeed(person, rows as MediaRow[], params.source).slice(0, params.limit ?? FEED_LISTS[id]) as never;
    return rows;
  }
  return buildMediaAppData(person, appId, dataId, params);
}

function buildMediaAppData(person: PersonRow, appId: MediaAppId, dataId: string, params: DataParams): ReturnType<typeof mediaAppDataRaw> {
  // APPS-PARITY: the Videos chips (filter, type, channel) and the library sort narrow or order the rows the id already builds.
  if (appId === "video") {
    // MEDIA-PARITY-02: playlists, the channel strip and search suggestions answer by scope (lib/videos/playlistData.ts).
    const scoped = videoScopedData(person, dataId.replace(/_/g, "-"), params);
    if (scoped !== null) return safeTemplateFields(scoped as never);
  }
  if (appId === "video" && wantsVideoRules(dataId.replace(/_/g, "-"), params)) {
    const id = dataId.replace(/_/g, "-");
    // MEDIA-PARITY-02: the Library's sort is the person's saved one unless the page names one (and a new choice is saved).
    const ruled = id === "library" && params.query === undefined ? { ...params, sort: librarySortFor(person, params.sort) } : params;
    const asked = (over: DataParams) => mediaAppDataRaw(person, appId, id, over) as MediaRow[];
    return safeTemplateFields(withChannelAvatars(person, withVideoByline(videoRules(person, id, ruled, asked, Math.min(Math.max(params.limit ?? (id === "library" ? 200 : 20), 1), 200)) as never, new Date(), id === "library" && ruled.sort !== "a-z")));
  }
  const raw = mediaAppDataRaw(person, appId, dataId, params);
  return safeTemplateFields(appId === "video" && dataId !== "recipes" ? withChannelAvatars(person, withVideoByline(raw)) : raw);
}

/** What to play after `item`: the person's watch-later queue first, then the rest of the channel in order, then the newest others. */
function upNextItems(person: PersonRow, appId: MediaAppId, item: MediaItem, limit: number): MediaItem[] {
  if (appId === "shows") { if (item.kind !== "episode") return []; const siblings = showEpisodes(person, item); return siblings.slice(siblings.findIndex((candidate) => candidate.id === item.id) + 1).slice(0, limit); }
  const out: MediaItem[] = [];
  const seen = new Set<string>([item.id]);
  const add = (candidates: readonly MediaItem[]) => {
    for (const candidate of candidates) {
      if (seen.has(candidate.id) || out.length >= limit) continue;
      seen.add(candidate.id);
      out.push(candidate);
    }
  };
  if (appId === "video") add(itemsInOrder(person, appId, upNextIds("video", person.id), limit));
  const queue = collectionIds(person, laterKindOf(appId));
  const at = queue.indexOf(item.id);
  add(itemsInOrder(person, appId, at >= 0 ? [...queue.slice(at + 1), ...queue.slice(0, at)] : queue, limit));
  if (item.subtitle) {
    const siblings = queryItems(person, appId, { where: eq(mediaItems.subtitle, item.subtitle), limit: 60, order: appId === "podcasts" ? [sql`json_extract(${mediaItems.external}, '$.published_at') DESC`] : [sql`lower(${mediaItems.title})`] });
    const here = siblings.findIndex((candidate) => candidate.id === item.id);
    add(here >= 0 ? [...siblings.slice(here + 1), ...siblings.slice(0, here)] : siblings);
  }
  add(queryItems(person, appId, { limit: limit + 1 }));
  return out;
}

function actionRows(person: PersonRow, item: MediaItem) {
  const liked = collectionIds(person, "liked").includes(item.id);
  const later = collectionIds(person, "watch_later").includes(item.id);
  return [
    { id: "like", endpoint: "like", media_id: item.id, label: "Liked videos", text: liked ? "This video is in your liked videos." : "Add this video to your liked videos.", on: liked },
    { id: "watch-later", endpoint: "watch-later", media_id: item.id, label: "Watch later", text: later ? "This video is on your watch later list." : "Save this video for later.", on: later },
  ];
}

/** The pictures a person can see, for the Edit sheet's cover picker: the Library's own picture list, newest first. */
function coverChoices(person: PersonRow): NonNullable<MediaItemView["cover_choices"]> {
  return listLibrary(person, { type: "image", sort: "newest", limit: 24 }).items.slice(0, 24).map((file) => ({ file_id: file.id, url: `/api/files/${file.id}/thumb?w=320`, alt: file.name }));
}

/** MEDIA-DETAIL-04c: the same view the page reads, for the edit route's answer. */
export function itemViewFor(person: PersonRow, appId: MediaAppId, id: string): MediaItemView | null {
  const item = readableIn(person, appId, id);
  return item ? itemView(person, appId, item) : null;
}

function itemView(person: PersonRow, appId: MediaAppId, item: MediaItem): MediaItemView {
  const context = contextFor(person, [item]);
  const base = rowOf(item, context);
  const progress = getProgress(person.id, item.id);
  // A child's screen never counts down to the next video by itself (the Player's autoplay needs `up_next`).
  const autoplayOff = appId === "video" && (ownAutoplayOff(person.id) || !watchFlags({ person }).autoplay);
  const queue = appId === "audio" ? musicNext(person, item.id)[0] : noDiscovery(person) || autoplayOff ? undefined : upNextItems(person, appId, item, 1)[0];
  const seconds = progress && "seconds" in progress.position ? progress.position.seconds : undefined;
  const address = (item.location as { url?: string }).url;
  const direct = item.kind === "podcast_episode" ? address?.replace(/^http:\/\//i, "https://") : address;
  const duration = item.duration_s && item.duration_s > 0 ? (() => {
    const minutes = Math.floor(item.duration_s / 60);
    const hours = Math.floor(minutes / 60);
    const remainder = minutes % 60;
    return hours ? `${hours}h ${remainder}m` : `${minutes}m`;
  })() : null;
  const factParts = appId === "audio"
    ? [item.album, item.year === null ? null : String(item.year), item.genre]
    : appId === "podcasts"
      ? [whenLabel(item.external?.published_at ?? item.added_at), duration]
      : [item.year === null ? null : String(item.year), duration, item.genre];
  const facts = factParts.filter((part): part is string => typeof part === "string" && part.trim().length > 0).join(" · ");
  const view: MediaItemView = {
    // A stream-only item plays from its own address on the person's device (a podcast episode goes through the hub's same-origin stream route, the page may only load same-origin media).
    ...base, channel: item.subtitle, src: direct ? (item.kind === "podcast_episode" ? `/api/plugins/podcasts/stream/${encodeURIComponent(item.id)}` : direct) : `/api/media/items/${encodeURIComponent(item.id)}/content`, subtitle: item.subtitle, description: item.description, poster: artworkUrl(item),
    chapters: item.chapters.map((chapter) => ({ start_s: chapter.start_s, title: chapter.title })), captions: appId === "video" || appId === "shows" ? captionsForItem(person, item.id) : [],
    ...(facts ? { facts } : {}),
    ...(appId === "audio" && item.kind === "track" ? (() => { const fact = songFactFor(item, person); return fact ? { song_fact: fact } : {}; })() : {}),
    ...(seconds !== undefined && !progress?.completed ? { position_s: seconds } : {}),
    ...(appId === "books" ? {} : (() => { const can = isOwnerOrAdmin(person) || mediaBandOf(person) === "adult"; return { can_edit: can, cover_choices: can ? coverChoices(person) : [] }; })()),
    liked: collectionIds(person, "liked").includes(item.id), watch_later: collectionIds(person, "watch_later").includes(item.id),
    ...(queue ? { up_next: { id: queue.id, title: queue.title, ...(queue.subtitle ? { subtitle: queue.subtitle } : {}), ...(artworkUrl(queue) ? { art: artworkUrl(queue)! } : {}) } } : {}),
  };
  return (itemViewHooks.get(appId) ?? []).reduce((current, hook) => hook(person, item, current) ?? current, view);
}

/** Books keep their locator; folder audiobooks resolve to the latest part or the next unfinished one. */
function bookItemView(person: PersonRow, requested: MediaItem): MediaItemView {
  let item = requested;
  let parent = item.kind === "chapter" && item.parent_id ? readableIn(person, "books", item.parent_id) : null;
  if (item.kind === "audiobook") {
    const parts = itemDetail(person, item).parts.filter((part) => readableIn(person, "books", part.id));
    if (parts.length) {
      parent = item;
      const latest = recentProgress(person.id, 200).find((progress) => parts.some((part) => part.id === progress.media_id));
      const index = latest ? parts.findIndex((part) => part.id === latest.media_id) : 0;
      item = parts[latest?.completed && index < parts.length - 1 ? index + 1 : index]!;
    }
  }
  const view = itemView(person, "books", item);
  delete view.up_next;
  const progress = getProgress(person.id, item.id);
  if (item.kind === "book") {
    view.format = item.media_type === "application/pdf" ? "pdf" : "epub";
    if (progress && "locator" in progress.position) view.locator = progress.position.locator;
  }
  const edition = parent ?? item;
  view.linked = rowsOf(person, itemDetail(person, edition).linked.filter((linked) => readableIn(person, "books", linked.id)));
  if (parent) {
    view.parent_id = parent.id; view.title = parent.title; view.poster = artworkUrl(parent) ?? view.poster;
    view.chapters = [{ start_s: 0, title: item.title }];
    const parts = itemDetail(person, parent).parts.filter((part) => readableIn(person, "books", part.id));
    const next = parts[parts.findIndex((part) => part.id === item.id) + 1];
    if (next && !noDiscovery(person)) view.up_next = { id: next.id, title: next.title };
  }
  return view;
}

// ---- the actions ----------------------------------------------------------------------------------------------------------------

/** `call.args` placeholders arrive as strings ("12.5"); a number, a numeric string, or nothing. */
export function coerceNumber(value: unknown): number | undefined {
  if (typeof value === "number") return Number.isFinite(value) ? value : undefined;
  if (typeof value === "string" && value.trim() !== "") {
    const n = Number(value);
    return Number.isFinite(n) ? n : undefined;
  }
  return undefined;
}

export const PROGRESS_REASONS = ["interval", "pause", "seek", "unload", "ended"] as const;

export type ActionResult<T> = Result<T, 400 | 403 | 404 | 422>;

export interface ProgressArgs {
  media_id?: unknown;
  position_s?: unknown;
  duration_s?: unknown;
  reason?: unknown;
  device_id?: unknown;
  locator?: unknown;
  percent?: unknown;
}

/** The one progress path for an app page: coerce, check the title is readable here, then `writeProgress` (mergeProgress inside). */
export function saveProgress(person: PersonRow, appId: MediaAppId, args: ProgressArgs, now = new Date(), meterKey?: string): ActionResult<{ applied: boolean; completed: boolean; budget?: MediaBudget }> {
  if (appId === "video" && typeof args.media_id === "string" && args.media_id.startsWith("file-")) {
    return madeFileFor(person, "video", args.media_id) ? { ok: true, value: { applied: false, completed: false } } : { ok: false, status: 404, error: `That ${MEDIA_APPS[appId].noun} is not in the library.` };
  }
  const item = typeof args.media_id === "string" ? readableIn(person, appId, args.media_id) : null;
  if (!item) return { ok: false, status: 404, error: `That ${MEDIA_APPS[appId].noun} is not in the library.` };
  // ADULT-LOCK-05: no resume position, history or continue-watching mark is kept for an adult-only item (an unlocked one always restarts at 0). Checked after the
  // readability test, so an id the person may not read answers 404 as before and this answer says nothing about files they cannot see.
  if (fileIsAdultOnly((item.location as { file_id?: string }).file_id ?? item.id)) return { ok: true, value: { applied: false, completed: false } };
  let position: import("./progress").Position;
  if (item.kind === "book") {
    const locator = z.discriminatedUnion("kind", [
      z.object({ kind: z.literal("cfi"), cfi: z.string().min(1).max(8192), spine_index: z.number().int().min(0).nullable().optional(), block_index: z.number().int().min(0).nullable().optional(), page: z.null().optional() }).strict(),
      z.object({ kind: z.literal("page"), page: z.number().int().min(1), cfi: z.null().optional(), spine_index: z.null().optional(), block_index: z.null().optional() }).strict(),
    ]).safeParse(args.locator);
    const percent = coerceNumber(args.percent);
    if (!locator.success || percent === undefined || percent < 0 || percent > 100 || locator.data.kind !== (item.media_type === "application/pdf" ? "page" : "cfi")) return { ok: false, status: 400, error: "The reading place was not valid. Open the book and turn the page again." };
    position = MediaProgressSchema.shape.position.parse({ locator: locator.data, percent });
  } else {
    const seconds = coerceNumber(args.position_s);
    if (seconds === undefined || seconds < 0) return { ok: false, status: 400, error: "Where to save the place was missing. Play the item again." };
    position = { seconds };
  }
  const duration = coerceNumber(args.duration_s);
  let outroHit = false;
  let reason = typeof args.reason === "string" && (PROGRESS_REASONS as readonly string[]).includes(args.reason) ? args.reason : "interval";
  // A show's "skip the last N seconds" (media-source skip_outro_s): reaching that point counts as finishing the episode.
  if (reason !== "ended" && duration !== undefined && duration > 0) {
    const outro = outroSecondsOf(item);
    if (outro > 0 && "seconds" in position && position.seconds >= duration - outro) { reason = "ended"; outroHit = true; }
  }
  const device = typeof args.device_id === "string" && /^device-[a-z0-9]{6,}$/.test(args.device_id) ? args.device_id : null;
  const outcome = writeProgress(person, item, {
    position, duration_s: duration !== undefined && duration >= 0 ? duration : undefined, device_id: device,
    events: reason === "ended" ? { finish: true } : undefined, ...(outroHit ? { completed: true } : {}), stamp: correctedStamp({ serverNow: now }),
  }, { now, immediate: item.kind === "book" || reason !== "interval", meterKey });
  if (!outcome.ok) {
    return outcome.refusal === "other_persons_device"
      ? { ok: false, status: 403, error: "This screen belongs to someone else, so it cannot save your place. Sign in on your own screen." }
      : { ok: false, status: 422, error: "That place could not be saved. Play the item again." };
  }
  if (appId === "audio" && reason === "ended") {
    const queue = resolveCollection(person.id, "queue");
    const index = queue?.items.findIndex((entry) => entry.media_id === item.id) ?? -1;
    if (queue && index >= 0) setPointer(queue, index + 1 < queue.items.length ? index + 1 : null);
  }
  // A finished title leaves the person's later list: Watch later, or the queue for a podcast (FileTube's "remove watched").
  if (outcome.progress.completed) {
    const later = resolveCollection(person.id, laterKindOf(appId));
    if (later?.items.some((entry) => entry.media_id === item.id)) removeItemFrom(later, item.id);
  }
  if (appId === "shows") {
    const list = showCollection(person); const entry = list?.items.find((e) => { const saved = readableIn(person, "shows", e.media_id); return saved && (saved.id === item.id || item.kind === "episode" && saved.kind === "episode" && saved.source_id === item.source_id && saved.series === item.series); });
    if (list && entry?.status === "want") addItem(list, entry.media_id, { status: "watching" });
  }
  return { ok: true, value: { applied: outcome.positionApplied, completed: outcome.progress.completed, budget: outcome.budget } };
}

function showEpisodes(person: PersonRow, item: MediaItem): MediaItem[] { return item.kind === "episode" ? queryItems(person, "shows", { all: true, where: and(eq(mediaItems.sourceId, item.source_id), item.series === null ? isNull(mediaItems.series) : eq(mediaItems.series, item.series)) }).filter((entry) => item.series !== null || entry.id === item.id).sort((a,b) => (a.season ?? 0)-(b.season ?? 0) || (a.episode ?? 0)-(b.episode ?? 0) || a.id.localeCompare(b.id)) : [item]; }
function showTitles(items: MediaItem[]): MediaItem[] { const seen = new Set<string>(); return items.filter((item) => { const key = item.kind === "episode" && item.series ? JSON.stringify([item.source_id, item.series]) : item.id; if (seen.has(key)) return false; seen.add(key); return true; }); }
function showRow(person: PersonRow, item: MediaItem) {
  const episodes = showEpisodes(person, item); const context = contextFor(person, episodes);
  const next = episodes.find((episode) => !context.progressById.get(episode.id)?.completed) ?? episodes[0]!;
  return { ...rowOf(item, context), title: item.kind === "episode" ? item.series ?? item.title : item.title, play_id: next.id,
    next_season: next.season === null ? "" : String(next.season), detail_page: item.kind === "film" ? "film" : "show",
    summary: item.description ?? "", channel: item.kind === "film" ? [item.year, item.genre].filter(Boolean).join(" · ") : `${new Set(episodes.map((e) => e.season)).size} seasons`,
    play_label: context.progressById.get(next.id)?.percent ? "Resume" : "Play" };
}
function showCollection(person: PersonRow, create = false): MediaCollection | null { return listCollections(person.id, "watchlist").find((c) => c.title === "Shows and Films") ?? (create ? createCollection(person.id, "watchlist", "Shows and Films") : null); }
function showsData(person: PersonRow, dataId: string, params: DataParams, limit: number): unknown | null {
  const all = () => queryItems(person, "shows", { all: true });
  const rows = (items: MediaItem[]) => showTitles(items).slice(0, limit).map((item) => showRow(person, item));
  const item = params.id ? readableIn(person, "shows", params.id) : null;
  switch (dataId) {
    case "featured": return rows(all()).slice(0, 5);
    case "recent": return rows(all());
    case "shows": return rows(all().filter((i) => i.kind === "episode").sort((a,b) => (a.series ?? a.title).localeCompare(b.series ?? b.title)));
    case "films": return rows(all().filter((i) => i.kind === "film").sort((a,b) => a.title.localeCompare(b.title)));
    case "genres": return { rows: noDiscovery(person) ? [] : [...new Set(all().map((i) => i.genre).filter((g): g is string => !!g))].sort().map((g) => ({ id:g,label:g })) };
    case "genre": return noDiscovery(person) || !params.genre ? [] : rows(all().filter((i) => i.genre === params.genre));
    case "detail": return item ? [showRow(person,item)] : [];
    case "seasons": return { rows: item?.kind === "episode" ? [...new Set(showEpisodes(person,item).filter((episode) => readableIn(person,"shows",episode.id)).map((e) => e.season ?? 0))].map((s) => ({ id:String(s),label:`Season ${s}` })) : [] };
    case "episodes": {
      if (item?.kind !== "episode") return [];
      const episodes = showEpisodes(person,item).filter((episode) => readableIn(person,"shows",episode.id)); const context = contextFor(person,episodes); const next = episodes.find((e) => !context.progressById.get(e.id)?.completed);
      return episodes.filter((e) => e.season === (params.season ?? next?.season ?? episodes[0]?.season)).map((episode) => { const row = rowOf(episode,context); const done = context.progressById.get(episode.id)?.completed === true; return { ...row,title: episode.episode ? `${episode.episode}. ${episode.title}` : episode.title,summary:oneLine(episode.description,140),progress:done ? 1 : row.progress,up_next:next?.id === episode.id,copy_label:done ? "Watched" : "Saved" }; });
    }
    case "watchlist": return (showCollection(person)?.items ?? []).filter((e) => !params.status || params.status === "all" || e.status === params.status).flatMap((e) => { const saved = readableIn(person,"shows",e.media_id); return saved ? [{...showRow(person,saved),copy_label:e.status === "want" ? "Want to watch" : e.status === "watching" ? "Watching" : "Completed"}] : []; });
    case "continue": case "continue-adult": case "continue-child": return rows(itemsInOrder(person,"shows",recentProgress(person.id,200).filter((p) => !p.completed && "seconds" in p.position && p.position.seconds > 0).map((p) => p.media_id),limit));
    case "item": return item ? itemView(person,"shows",item) : [];
    case "up-next": return item ? rowsOf(person,upNextItems(person,"shows",item,limit)) : [];
    default: return null;
  }
}
function watchlist(person: PersonRow, create = false): MediaCollection | null { return listCollections(person.id, "watchlist").find((c) => c.title === "Shows and Films") ?? (create ? createCollection(person.id, "watchlist", "Shows and Films") : null); }
export function setWatchlist(person: PersonRow, args: Record<string, unknown>): ActionResult<{ status: string }> {
  const item = typeof args.media_id === "string" ? readableIn(person, "shows", args.media_id) : null;
  if (!item) return { ok: false, status: 404, error: "This title is not available. Go back to Shows and Films and choose another." };
  const status = args.status ?? "want";
  if (status !== "want" && status !== "watching" && status !== "completed") return { ok: false, status: 400, error: "This watchlist status is not valid." };
  const collection = watchlist(person, true)!;
  const existing = collection.items.find((entry) => { const saved = readableIn(person, "shows", entry.media_id); return saved && (saved.id === item.id || item.kind === "episode" && item.series !== null && saved.kind === "episode" && saved.source_id === item.source_id && saved.series === item.series); });
  const anchor = existing?.media_id ?? (item.kind === "episode" ? showEpisodes(person, item)[0]?.id ?? item.id : item.id);
  addItem(collection, anchor, { status: status as "want" | "watching" | "completed" });
  return { ok: true, value: { status: String(status) } };
}

/** Add to or remove from the person's own liked or watch later list. `on: true` adds and `on: false` removes (both idempotent); with `on`
 * absent the title is toggled (a page button that carries only the id). */
export function setListed(person: PersonRow, appId: MediaAppId, kind: "liked" | "watch_later" | "queue", mediaId: unknown, on: unknown): ActionResult<{ on: boolean; label: "Saved" | "Not saved" | "Liked" | "Not liked" | "Queued" | "Not queued" }> {
  const item = typeof mediaId === "string" ? readableIn(person, appId, mediaId) : null;
  const made = !item && appId === "video" && typeof mediaId === "string" ? madeFileFor(person, "video", mediaId) : null;
  if (!item && !made) return { ok: false, status: 404, error: `That ${MEDIA_APPS[appId].noun} is not in the library.` };
  const collection = resolveCollection(person.id, kind);
  if (!collection) return { ok: false, status: 404, error: "Your list is not available right now. Try again." };
  const id = item?.id ?? made!.id;
  const listed = collection.items.some((entry) => (entry.file_id ?? entry.media_id) === id);
  const want = on === undefined || on === null ? !listed : !(on === false || on === "false");
  if (want) addItem(collection, id, { file: !!made });
  else removeItemFrom(collection, id);
  return { ok: true, value: { on: want, label: kind === "liked" ? (want ? "Liked" : "Not liked") : kind === "queue" ? (want ? "Queued" : "Not queued") : want ? "Saved" : "Not saved" } };
}


// Audio uses the same read gate and collections as every other media app. No album or artist store.
export function musicLibrary(person: PersonRow): MediaItem[] {
  // No page-sized cap before grouping: every readable track belongs to its derived album.
  return queryItems(person, "audio", { all: true, order: [sql`lower(${mediaItems.title})`] });
}

/** Turn a visible generated Library audio file into the shared media record used by Audio queues.
 * The file visibility check is delegated to madeFileFor. A person's own root is valid when the
 * fresh hub has no household root; readableIn still applies the ordinary source and band gates. */
/** A audio job's request JSON, or null when the row does not parse (one bad row never breaks a Audio page). */
function parseJobRequest(text: string): unknown {
  try { return JSON.parse(text); } catch { return null; }
}

export function promoteMadeMusicFile(person: PersonRow, fileId: string): MediaItem | null {
  // A file saved by an earlier press is a media item already (and no longer listed as a made file): reuse it.
  const existing = db.select().from(mediaItems).where(eq(mediaItems.locFileId, fileId)).get();
  if (existing) return readableIn(person, "audio", existing.id);
  const file = madeFiles(person, "audio").find((entry) => entry.id === fileId) ?? null;
  if (!file) return null;
  const roots = allowedSources(person).filter((candidate) => candidate.kind === "root");
  // Reuse only a root the person can actually read items from (its `visible_to` is the household or names them).
  const readable = (candidate: MediaSource): boolean => candidate.visible_to === "household" || (Array.isArray(candidate.visible_to) && candidate.visible_to.includes(person.id));
  let source = roots.find((candidate) => candidate.scope === "household" && readable(candidate))
    ?? roots.find((candidate) => candidate.scope === "person" && candidate.owner_person_id === person.id && readable(candidate));
  if (!source) {
    // Generated Library files exist before a household has configured any scanned media roots.
    // Give this person's generated tracks a normal, private root so all later reads use the same gate.
    const sourceId = madeSourceId(person.id);
    const now = new Date().toISOString();
    db.insert(mediaSources).values({
      id: sourceId, kind: "root", scope: "person", ownerPersonId: person.id,
      label: "Created by you", rootPath: "made-at-home", rootKinds: JSON.stringify(["track"]), paused: true,
      visibleTo: JSON.stringify([person.id]), createdAt: now,
      hlc: nextHlc(), provenance: "music:generated-library",
    }).run();
    source = allowedSources(person).find((candidate) => candidate.id === sourceId);
  }
  if (!source) return null;
  const now = new Date().toISOString();
  const id = `media-${crypto.randomUUID().replace(/-/g, "")}`;
  const job = db.select().from(musicJobs).where(eq(musicJobs.fileId, file.id)).get();
  const request = job ? parseJobRequest(job.request) as { instrumental?: boolean; lyrics?: string; written_lyrics?: string; band?: { id?: string; name?: string } } : null;
  // MUSIC-LIKE-01: a made band's single is filed under the band, only while that band is still the person's own.
  const band = request?.band?.id && request.band.name && getMade("made_artist", person, request.band.id).ok ? { id: request.band.id, name: request.band.name } : null;
  db.insert(mediaItems).values({
    id, kind: "track", title: file.name, sourceId: source.id, locFileId: file.id, mediaType: file.media_type,
    durationS: file.duration_seconds, size: file.size_bytes, playable: "original", bandOk: file.audience === "adult-only" ? "adult" : "child",
    artist: band?.name ?? null, madeArtistId: band?.id ?? null,
    lyrics: request && !request.instrumental && request.lyrics?.trim() ? JSON.stringify({ source: "made", text: request.lyrics }) : null,
    addedAt: file.created_at, createdAt: now, hlc: nextHlc(), provenance: "music:generated-library",
  }).run();
  stampMediaById(id); // RATE-INGEST-01: the stored rating, written with the row
  return readableIn(person, "audio", id);
}

/** Save a completed sound effect as a private sound media item. */
export function promoteMadeSoundFile(person: PersonRow, fileId: string): MediaItem | null {
  const job = db.select().from(musicJobs).where(eq(musicJobs.fileId, fileId)).get();
  if (!job || job.personId !== person.id || job.state !== "done") return null;
  let request: MusicJob["request"];
  let musicJob: MusicJob;
  try {
    request = JSON.parse(job.request) as MusicJob["request"];
    musicJob = { ...job, request, task: job.task as MusicJob["task"], state: job.state as MusicJob["state"], temporary: false };
  } catch { return null; }
  if ((!request.sound && !request.speech) || musicJobLockState(musicJob, person) !== "open") return null;
  const existing = db.select().from(mediaItems).where(eq(mediaItems.locFileId, fileId)).get();
  if (existing) return existing.kind === "sound" ? readableItem(person, existing.id) : null;
  const file = request.speech
    ? (() => { const row = db.select().from(attachments).where(and(eq(attachments.id, fileId), eq(attachments.ownerPersonId, person.id), isNull(attachments.deletedAt))).get(); return row ? { id: row.id, media_type: row.mediaType, duration_seconds: null, size_bytes: row.size, audience: "child" as const, created_at: row.createdAt } : null; })()
    : listLibrary(person, { type: "audio", origin: "made", sort: "newest", limit: 100 }).items.find((entry) => entry.id === fileId) ?? null;
  if (!file) return null;
  request = JSON.parse(job.request) as MusicJob["request"];
  let source = allowedSources(person).find((candidate) => candidate.id === madeSourceId(person.id) && candidate.kind === "root");
  if (!source) {
    const sourceId = madeSourceId(person.id), now = new Date().toISOString();
    db.insert(mediaSources).values({ id: sourceId, kind: "root", scope: "person", ownerPersonId: person.id, label: "Created by you", rootPath: "made-at-home", rootKinds: JSON.stringify(["track"]), paused: true, visibleTo: JSON.stringify([person.id]), createdAt: now, hlc: nextHlc(), provenance: "music:generated-library" }).onConflictDoNothing().run();
    source = allowedSources(person).find((candidate) => candidate.id === sourceId);
  }
  if (!source) return null;
  const description = request.speech ? "Speech recording" : request.description?.replace(/\s+/g, " ").trim();
  const title = request.speech ? `Speech by ${request.speech.voiceName}` : description ? description.slice(0, 60).replace(/^./, (c) => c.toUpperCase()) : "Sound";
  const id = `media-${crypto.randomUUID().replace(/-/g, "")}`;
  db.insert(mediaItems).values({ id, kind: "sound", title, sourceId: source.id, locFileId: file.id, mediaType: file.media_type, durationS: file.duration_seconds, size: file.size_bytes, playable: "original", bandOk: file.audience === "adult-only" ? "adult" : "child", addedAt: file.created_at, createdAt: new Date().toISOString(), hlc: nextHlc(), provenance: "music:generated-sound" }).run();
  stampMediaById(id); // RATE-INGEST-01: the stored rating, written with the row
  return readableItem(person, id);
}

export function savedMadeSounds(person: PersonRow) {
  maybeBackfillCovers(person, "sounds");
  // Backfill older completed sounds on the person's first Sounds read. Temporary jobs live only in memory and never enter this query.
  const finished = db.select().from(musicJobs).where(and(eq(musicJobs.personId, person.id), eq(musicJobs.state, "done"))).orderBy(desc(musicJobs.createdAt)).all();
  for (const row of finished) {
    if (!row.fileId) continue;
    let job: MusicJob;
    try { job = { ...row, request: JSON.parse(row.request) as MusicJob["request"], task: row.task as MusicJob["task"], state: row.state as MusicJob["state"], temporary: false }; }
    catch { continue; }
    if (!job.request.sound || job.task === "stems" || musicJobLockState(job, person) !== "open") continue;
    promoteMadeSoundFile(person, row.fileId);
  }
  const roots = allowedSources(person).filter((source) => source.kind === "root");
  if (!roots.length) return [];
  const soundRows = db.select().from(mediaItems).where(and(isNull(mediaItems.deletedAt), eq(mediaItems.hidden, false), eq(mediaItems.kind, "sound"), inArray(mediaItems.sourceId, roots.map((source) => source.id)), inArray(mediaItems.bandOk, allowedBandsFor(person))))
    .orderBy(desc(mediaItems.addedAt)).all();
  const soundStamped = storedRatingFilter("media_item", person, soundRows.map((row) => row.id)); // RATE-INGEST-01: the stored rating, beside today's checks
  return soundRows.filter((row) => soundStamped(row.id)).flatMap((row) => {
      const item = readableItem(person, row.id);
      if (!item || item.kind !== "sound" || !item.location.file_id) return [];
      const job = db.select().from(musicJobs).where(eq(musicJobs.fileId, item.location.file_id)).get();
      if (job) {
        try {
          const musicJob = { ...job, request: JSON.parse(job.request) as MusicJob["request"], task: job.task as MusicJob["task"], state: job.state as MusicJob["state"], temporary: false };
          if (musicJobLockState(musicJob, person) !== "open") return [];
        } catch { return []; }
      }
      let loop = false;
      try { const sound = (JSON.parse(job?.request ?? "{}") as { sound?: { loop?: boolean; looped?: boolean } }).sound; loop = !!sound?.loop && sound.looped !== false; } catch { /* malformed job has no loop flag */ }
      return [{ id: item.id, title: item.title, duration_s: item.duration_s, file_id: item.location.file_id, job_id: job?.id ?? null, src: `/api/files/${encodeURIComponent(item.location.file_id)}/content`, loop, cover: !!job?.coverFileId }];
    });
}
/** MUSIC-LIKE-01: the finished single files of a made band, newest first (the audio jobs that carry its id). */
export function bandSingles(person: PersonRow, bandId?: string): Array<{ bandId: string; fileId: string }> {
  // Only songs that name a band are read, and at most the newest 300: this runs on every Songs and Artists read.
  const marker = bandId && /^mband-[a-z0-9]+$/.test(bandId) ? `%"band":{"id":"${bandId}"%` : '%"band":{"id":"%';
  const rows = db.select({ fileId: musicJobs.fileId, request: musicJobs.request }).from(musicJobs)
    .where(and(eq(musicJobs.personId, person.id), eq(musicJobs.state, "done"), like(musicJobs.request, marker)))
    .orderBy(desc(musicJobs.createdAt)).limit(300).all();
  const out: Array<{ bandId: string; fileId: string }> = [];
  for (const row of rows) {
    if (!row.fileId) continue;
    try {
      const id = (JSON.parse(row.request) as { band?: { id?: string } }).band?.id;
      if (id && (!bandId || id === bandId)) out.push({ bandId: id, fileId: row.fileId });
    } catch { /* A job row that does not parse belongs to no band. */ }
  }
  return out;
}
/** Saves the finished singles of the person's live made bands (or one band) to the Audio library under the band, so the band shows as an artist.
 * Idempotent: a single already saved is reused. Returns the first saved track's id, or null when no single is ready. */
export function saveBandSingles(person: PersonRow, bandId?: string): string | null {
  let first: string | null = null;
  const live = new Map<string, boolean>();
  for (const single of bandSingles(person, bandId)) {
    // A discarded or remade band is gone: its unsaved singles must not come back as plain tracks.
    if (!live.has(single.bandId)) live.set(single.bandId, getMade("made_artist", person, single.bandId).ok);
    if (!live.get(single.bandId)) continue;
    if (mediaItemLocked(person, { loc_file_id: single.fileId })) continue;
    const item = promoteMadeMusicFile(person, single.fileId);
    if (item && !first) first = item.id;
  }
  return first;
}
/** The made bands of these tracks (by `made_artist_id`), for an artist tile's picture: the band's own portrait when it has one. */
function bandPortraitUrl(person: PersonRow, tracks: readonly MediaItem[]): string | null {
  const bandId = tracks.find((item) => item.made_artist_id)?.made_artist_id;
  if (!bandId) return null;
  const band = getMade("made_artist", person, bandId);
  const file = band.ok ? (band.value as { portrait_file_id?: string | null }).portrait_file_id : null;
  return file ? `/api/files/${encodeURIComponent(file)}/thumb?w=480` : null;
}
function musicNext(person: PersonRow, id: string): MediaItem[] {
  const queue = resolveCollection(person.id, "queue");
  const index = queue?.items.findIndex((entry) => entry.media_id === id) ?? -1;
  return index < 0 ? [] : itemsInOrder(person, "audio", queue!.items.slice(index + 1).map((entry) => entry.media_id), 200);
}

const artistOf = (item: MediaItem): string => item.artist ?? item.subtitle ?? "Unknown artist";
/** Display only: an unknown artist shows nothing on a row or tile caption. The key strings in music.ts stay as they are (ids are derived from them). */
const UNKNOWN_ARTIST = "Unknown artist";
const artistLabel = (item: MediaItem): string => item.artist ?? item.subtitle ?? "";
/** The artist tile's title: the unknown bucket reads "Various artists" while its id stays the artist key. */
const artistTitle = (key: string): string => (key === UNKNOWN_ARTIST ? "Various artists" : key);
const songCount = (count: number): string => `${count} ${count === 1 ? "song" : "songs"}`;
const durationMinutes = (tracks: readonly MediaItem[]): number => tracks.length ? Math.max(1, Math.ceil(tracks.reduce((total, item) => total + (item.duration_s ?? 0), 0) / 60)) : 0;
const durationLine = (tracks: readonly MediaItem[]): string => `${songCount(tracks.length)}, ${durationMinutes(tracks)} ${durationMinutes(tracks) === 1 ? "minute" : "minutes"}`;
const newestTrackDate = (tracks: readonly MediaItem[]): string | null => {
  const stamp = tracks.map((item) => item.added_at || "").sort().at(-1);
  if (!stamp) return null;
  const date = new Date(stamp);
  if (!Number.isFinite(date.getTime()) || !date.getUTCFullYear()) return null;
  return date.toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric", timeZone: "UTC" });
};
const collectionVisibility = (sharedTo: MediaCollection["shared_to"]) => ({ mode: sharedTo === null ? "private" : "shared", people: [], can_manage: false });

/** The track the person's queue points at: the row the kit rings as "playing" (item_highlight_field). */
function queueCurrent(person: PersonRow): string | null {
  const queue = resolveCollection(person.id, "queue");
  return queue && queue.pointer !== null ? queue.items[queue.pointer]?.media_id ?? null : null;
}

/** Track rows for the compact list: the media row plus the album track number, the playing flag and the Like label the row actions read. */
export function trackRows(person: PersonRow, items: readonly MediaItem[], extra?: (item: MediaItem) => Record<string, unknown>): Array<MediaRow & Record<string, unknown>> {
  const base = rowsOf(person, items);
  const liked = new Set(collectionIds(person, "liked"));
  const current = queueCurrent(person);
  return items.map((item, index) => ({
    ...base[index]!, channel: artistLabel(item), track_number: item.track_no, album_id: albumKey(item), playing: item.id === current, like_label: liked.has(item.id) ? "Liked" : "Like", ...extra?.(item),
  }));
}

/** An album or artist tile: the first track's picture, the derived id (the group key) and the page it opens. */
export function albumTile(person: PersonRow, id: string, tracks: readonly MediaItem[]): MediaRow & Record<string, unknown> {
  const first = albumOrder(tracks)[0]!;
  const pictured = albumOrder(tracks).find((item) => item.artwork) ?? first;
  const owner = first.album_artist ?? artistLabel(first);
  return { ...rowsOf(person, [pictured])[0]!, id, title: first.album ?? "Unknown album", channel: owner === UNKNOWN_ARTIST ? "" : owner, kind: "track", queue_mode: "album" };
}

/** MUSIC-LISTEN-03 to -05: the Listen pages' rows. Every one reads only the library this person may read and this person's own progress rows. */
const ARTIST_SHELF = 12;
const sameText = (a: string, b: string): boolean => a.toLocaleLowerCase() === b.toLocaleLowerCase();
export const tileOfArtist = (person: PersonRow, tracks: readonly MediaItem[]): MediaRow & Record<string, unknown> => {
  const pictured = tracks.find((item) => item.artwork) ?? tracks[0]!;
  return { ...rowsOf(person, [pictured])[0]!, id: artistKey(tracks[0]!), title: artistTitle(artistKey(tracks[0]!)), channel: songCount(tracks.length), kind: "track", queue_mode: "artist" };
};
/** The id of the Liked songs tile on Listen now: it opens and plays like an album whose songs are this person's liked ones. */
export const LIKED_TILE_ID = "liked-songs";
/** This person's readable liked songs, newest like first. */
function likedTracks(person: PersonRow): MediaItem[] {
  // `readableIn` re-applies hidden, deleted, band, rating and source; it also returns sounds for audio, which the music library never lists.
  return itemsInOrder(person, "audio", [...collectionIds(person, "liked")].reverse(), ALL_TRACKS).filter((item) => item.kind === "track");
}
/** An album's songs by its id; the Liked songs tile id answers with the liked songs, in the order they were liked. */
function albumTracksFor(person: PersonRow, id: string): MediaItem[] {
  return id === LIKED_TILE_ID ? likedTracks(person) : albumOrder(groupTracks(musicLibrary(person), "album").get(id) ?? []);
}
function likedTile(person: PersonRow, tracks: readonly MediaItem[]): MediaRow & Record<string, unknown> {
  const pictured = tracks.find((item) => item.artwork) ?? tracks[0]!;
  return { ...rowsOf(person, [pictured])[0]!, id: LIKED_TILE_ID, title: "Liked songs", channel: songCount(tracks.length), kind: "track", queue_mode: "album" };
}
/** The albums the person played last, newest first, one tile each; topped up with the newest albums so the row is never a stub. Liked songs lead when there are any. */
function quickAlbums(person: PersonRow, max: number): Array<MediaRow & Record<string, unknown>> {
  const liked = noDiscovery(person) ? [] : likedTracks(person);
  const lead = liked.length ? [likedTile(person, liked)] : [];
  return [...lead, ...quickAlbumTiles(person, max - lead.length)];
}
function quickAlbumTiles(person: PersonRow, max: number): Array<MediaRow & Record<string, unknown>> {
  const groups = groupTracks(musicLibrary(person), "album");
  const keys: string[] = [];
  for (const item of itemsInOrder(person, "audio", recentProgress(person.id, 120).map((progress) => progress.media_id), 60)) {
    const key = albumKey(item);
    if (!keys.includes(key) && groups.has(key)) keys.push(key);
  }
  const added = (tracks: readonly MediaItem[]) => tracks.reduce((latest, item) => (item.added_at > latest ? item.added_at : latest), "");
  for (const [key] of [...groups].sort((a, b) => added(b[1]).localeCompare(added(a[1])) || a[0].localeCompare(b[0]))) if (!keys.includes(key)) keys.push(key);
  return keys.slice(0, max).map((key) => albumTile(person, key, groups.get(key)!));
}
/** The artists this person played last. Their own history only. */
function recentArtists(person: PersonRow): Array<MediaRow & Record<string, unknown>> {
  const groups = groupTracks(musicLibrary(person), "artist");
  const seen: string[] = [];
  for (const item of itemsInOrder(person, "audio", recentProgress(person.id, 200).map((progress) => progress.media_id), 120)) if (!seen.includes(artistKey(item)) && groups.has(artistKey(item))) seen.push(artistKey(item));
  return seen.slice(0, ARTIST_SHELF).map((key) => tileOfArtist(person, groups.get(key)!));
}
/** Artists that share a genre tag with this one, most shared first: the library's own tags (the local twin of MusicBrainz genres). */
function similarArtists(person: PersonRow, artist: string): Array<MediaRow & Record<string, unknown>> {
  if (noDiscovery(person)) return [];
  const groups = groupTracks(musicLibrary(person), "artist");
  const genresOf = (tracks: readonly MediaItem[]) => new Set(tracks.map((item) => item.genre?.trim().toLocaleLowerCase()).filter((genre): genre is string => !!genre));
  const own = genresOf(groups.get(artist) ?? []);
  if (own.size === 0) return [];
  return [...groups].filter(([key]) => key !== artist).map(([, tracks]) => ({ tracks, shared: [...genresOf(tracks)].filter((genre) => own.has(genre)).length }))
    .filter((entry) => entry.shared > 0).sort((a, b) => b.shared - a.shared || artistKey(a.tracks[0]!).localeCompare(artistKey(b.tracks[0]!))).slice(0, ARTIST_SHELF).map((entry) => tileOfArtist(person, entry.tracks));
}
/** A single is three songs or fewer (the library carries no release type); "Appears on" is an album someone else owns. */
function discography(person: PersonRow, artist: string, scope: string): Array<MediaRow & Record<string, unknown>> {
  const tracks = groupTracks(musicLibrary(person), "artist").get(artist) ?? [];
  const tiles = [...groupTracks(tracks, "album")].filter(([, group]) => {
    const owner = group[0]!.album_artist;
    const others = !!owner && !sameText(owner, artist);
    return scope === "appears" ? others : !others && (scope === "singles" ? group.length <= 3 : scope === "albums" ? group.length > 3 : true);
  }).map(([id, group]) => ({ year: Math.max(0, ...group.map((item) => item.year ?? 0)), tile: albumTile(person, id, group), count: group.length }));
  tiles.sort((a, b) => b.year - a.year || a.tile.title.localeCompare(b.tile.title));
  const line = (entry: (typeof tiles)[number]) => [entry.year || null, entry.count <= 3 ? "Single" : "Album"].filter(Boolean).join(" · ");
  return tiles.map((entry) => ({ ...entry.tile, channel: scope === "appears" ? String(entry.tile.channel ?? "") : line(entry) }));
}
/** This person's most played songs by one artist; nothing for a child or a guest (no play counts or "popular" on those profiles). */
function popularTracks(person: PersonRow, artist: string): Array<MediaRow & Record<string, unknown>> {
  if (noDiscovery(person)) return [];
  const tracks = groupTracks(musicLibrary(person), "artist").get(artist) ?? [];
  const plays = new Map(recentProgress(person.id, 1000).map((progress) => [progress.media_id, Math.max(progress.plays, 1)]));
  const ranked = tracks.filter((item) => plays.has(item.id)).sort((a, b) => plays.get(b.id)! - plays.get(a.id)! || a.title.localeCompare(b.title)).slice(0, 5);
  return trackRows(person, ranked, (item) => ({ rank: ranked.indexOf(item) + 1, popular_line: `${item.album ?? "Single"} · ${plays.get(item.id)} ${plays.get(item.id) === 1 ? "play" : "plays"}` }));
}
const needleOf = (query: string | undefined): string => (query ?? "").trim().toLocaleLowerCase();
/** The one best match for a search: an exact or leading name wins, then artist over album over playlist over song. `route` is the page the card opens. */
function topResult(person: PersonRow, query: string | undefined): unknown[] {
  const needle = needleOf(query);
  if (needle.length < 2) return [];
  const fit = (name: string) => { const text = name.toLocaleLowerCase(); return text === needle ? 3 : text.startsWith(needle) ? 2 : text.includes(needle) ? 1 : 0; };
  const library = musicLibrary(person);
  const found: Array<{ rank: number; row: Record<string, unknown> }> = [];
  for (const [, tracks] of groupTracks(library, "artist")) {
    const tile = tileOfArtist(person, tracks);
    if (fit(tile.title)) found.push({ rank: fit(tile.title) * 10 + 4, row: { ...tile, kind_label: "Artist", artist: tile.channel, route: "artist" } });
  }
  for (const [id, tracks] of groupTracks(library, "album")) {
    const tile = albumTile(person, id, tracks);
    if (fit(tile.title)) found.push({ rank: fit(tile.title) * 10 + 3, row: { ...tile, kind_label: "Album", artist: tile.channel, route: "album" } });
  }
  for (const collection of visiblePlaylists(person)) {
    const tile = playlistTile(person, collection);
    if (fit(tile.title)) found.push({ rank: fit(tile.title) * 10 + 2, row: { ...tile, kind_label: "Playlist", artist: tile.channel, route: "playlist" } });
  }
  for (const item of queryItems(person, "audio", { where: titleMatch(needle), limit: 20 })) {
    if (fit(item.title)) found.push({ rank: fit(item.title) * 10 + 1, row: { ...trackRows(person, [item])[0]!, kind_label: "Song", artist: artistOf(item), route: "play" } });
  }
  found.sort((a, b) => b.rank - a.rank);
  return found.slice(0, 1).map((entry) => entry.row);
}
/** Genre tiles from the library's own tags, with a steady colour per name. */
function categoryRows(person: PersonRow): Array<{ id: string; title: string; color: string }> {
  const genres = new Map<string, string>();
  for (const item of musicLibrary(person)) { const genre = item.genre?.trim(); if (genre && !genres.has(genre.toLocaleLowerCase())) genres.set(genre.toLocaleLowerCase(), genre); }
  const hue = (name: string) => [...name].reduce((sum, char) => (sum * 31 + char.charCodeAt(0)) % 360, 7);
  // Start from the name's own hue, then step on until no earlier tile is within 28 degrees, so two tiles never share a colour.
  const used: number[] = [];
  const apart = (value: number) => used.every((other) => { const gap = Math.abs(value - other) % 360; return Math.min(gap, 360 - gap) >= 28; });
  return [...genres.values()].sort((a, b) => a.localeCompare(b)).slice(0, 12).map((genre) => {
    let value = hue(genre);
    for (let step = 0; step < 13 && !apart(value); step += 1) value = (value + 31) % 360;
    used.push(value);
    return { id: genre, title: genre, color: `hsl(${value} 65% 50%)` };
  });
}
/** Match rows by name for the Search page: a title or an artist, at least two letters. */
const nameMatches = <T extends { title: string; channel?: string | null }>(rows: readonly T[], query: string | undefined): T[] => {
  const needle = needleOf(query);
  return needle.length < 2 ? [] : rows.filter((row) => row.title.toLocaleLowerCase().includes(needle) || (row.channel ?? "").toLocaleLowerCase().includes(needle));
};

function musicData(person: PersonRow, dataId: string, params: DataParams): unknown | null {
  const parity = musicLibraryData(person, dataId, params);
  if (parity !== null) return parity;
  if (dataId === "header" && (params.scope === "creation" || params.scope === "creation-people")) {
    if (!params.id) return [];
    return params.scope === "creation-people" ? musicCreationPeople(person, params.id) : musicCreation(person, params.id);
  }
  if (dataId === "songs" && params.scope === "made") return madeFiles(person, "audio").slice(0, 16).map((file) => ({ id: file.id, title: file.name, channel: null, summary: "", kind: "track", thumbnail: file.thumb_url, backdrop: file.thumb_url, duration_s: file.duration_seconds, copy_label: "Saved", playing: false, like_label: "Like" }));
  if (dataId === "sounds" && params.scope === "library") {
    const sources = allowedSources(person);
    return savedMadeSounds(person).map((sound) => {
      const loop = sound.loop;
      const thumb = sound.cover ? `/api/files/${sound.file_id}/thumb?w=320` : null;
      return { id: sound.id, title: sound.title, channel: loop ? "Loop" : "Sound effect", summary: "", kind: "sound", thumbnail: thumb, backdrop: thumb, duration_s: sound.duration_s, copy_label: "Saved", playing: sound.id === queueCurrent(person) };
    }).filter((row) => readableIn(person, "audio", row.id, undefined, sources) !== null);
  }
  if (dataId === "songs" && params.scope === "top") return topResult(person, params.query);
  if (dataId === "songs" && params.scope === "categories") return categoryRows(person);
  if (dataId === "history" && params.scope === "quick") return quickAlbums(person, 6);
  if (dataId === "history" && params.scope && (MIX_SCOPES as readonly string[]).includes(params.scope)) return musicMixData(person, params.scope) as never;
  if (dataId === "artists" && params.scope === "recent") return recentArtists(person);
  if (dataId === "artists" && params.scope === "similar") return similarArtists(person, params.id ?? "");
  if (dataId === "artists" && params.query !== undefined) return nameMatches([...groupTracks(musicLibrary(person), "artist")].map(([, tracks]) => tileOfArtist(person, tracks)), params.query).sort((a, b) => a.title.localeCompare(b.title)).slice(0, 12);
  if (dataId === "albums" && params.query !== undefined) return nameMatches([...groupTracks(musicLibrary(person), "album")].map(([id, tracks]) => albumTile(person, id, tracks)), params.query).sort((a, b) => a.title.localeCompare(b.title)).slice(0, 12);
  if (dataId === "playlists" && params.query !== undefined) return nameMatches(visiblePlaylists(person).map((collection) => playlistTile(person, collection)), params.query).slice(0, 12);
  if (dataId === "artist" && params.scope === "popular") return popularTracks(person, params.id ?? "");
  if (dataId === "artist-albums" && params.scope) return discography(person, params.id ?? "", params.scope);
  if (dataId === "up-next" && params.scope === "fact") {
    // One text-only tile under the player: the stored Wikipedia fact for the playing song, band-checked for this reader; nothing when there is none.
    const item = params.id ? readableIn(person, "audio", params.id) : null;
    const fact = item && item.kind === "track" ? songFactFor(item, person) : null;
    return fact ? [{ ...rowsOf(person, [item!])[0]!, title: "Did you know?", channel: `${fact.summary} (Wikipedia)`, source_url: fact.url, thumbnail: null, backdrop: null, playing: false }] : [];
  }
  if (dataId === "up-next") return trackRows(person, musicNext(person, params.id ?? ""));
  if (dataId === "songs") { maybeBackfillCovers(person, "songs"); saveBandSingles(person); return trackRows(person, musicLibrary(person)); }
  if (dataId === "albums") {
    const groups = [...groupTracks(musicLibrary(person), "album")];
    // `scope: "recent"` is Listen now's "Recently added": the newest albums first, a dozen of them.
    if (params.scope === "recent") {
      const added = (tracks: readonly MediaItem[]) => tracks.reduce((latest, item) => (item.added_at > latest ? item.added_at : latest), "");
      return groups.sort((a, b) => added(b[1]).localeCompare(added(a[1])) || a[0].localeCompare(b[0])).slice(0, 12).map(([id, tracks]) => albumTile(person, id, tracks));
    }
    return groups.map(([id, tracks]) => albumTile(person, id, tracks)).sort((a, b) => a.title.localeCompare(b.title));
  }
  if (dataId === "artists") {
    saveBandSingles(person);
    return [...groupTracks(musicLibrary(person), "artist")].map(([id, tracks]) => {
      const pictured = tracks.find((item) => item.artwork) ?? tracks[0]!;
      const portrait = bandPortraitUrl(person, tracks);
      return { ...rowsOf(person, [pictured])[0]!, ...(portrait ? { thumbnail: portrait, backdrop: portrait } : {}), id, title: artistTitle(artistKey(tracks[0]!)), channel: songCount(tracks.length), kind: "track", queue_mode: "artist" };
    }).sort((a, b) => a.title.localeCompare(b.title));
  }
  if (dataId === "header" && params.scope === "album") {
    const tracks = albumTracksFor(person, params.id ?? "");
    if (tracks.length === 0) return [];
    if (params.id === LIKED_TILE_ID) return [{ ...likedTile(person, tracks), meta: "Playlist", footer_lines: [durationLine(tracks)].filter((line): line is string => !!line), visibility: { mode: "shared", people: [], can_manage: false }, made_at: tracks[0]!.added_at, shuffle_id: `shuffle:${LIKED_TILE_ID}`, share_id: LIKED_TILE_ID }];
    const years = [...new Set(tracks.map((item) => item.year).filter((year): year is number => !!year))];
    const genres = [...new Set(tracks.map((item) => item.genre?.trim()).filter((genre): genre is string => !!genre))];
    const tile = albumTile(person, params.id!, tracks);
    const artist = tracks[0]!.album_artist ?? artistOf(tracks[0]!);
    const art = artworkUrl(tracks.find((item) => item.artwork) ?? tracks[0]!);
    const dates = tracks.map((item) => item.added_at).filter(Boolean).sort();
    const copyright = tracks.map((item) => (item as MediaItem & { copyright?: string | null }).copyright?.trim()).filter((value): value is string => !!value);
    const footerLines = [years.length ? newestTrackDate(tracks) : null, durationLine(tracks), ...(copyright.length ? [[...new Set(copyright)].join(" · ")] : [])].filter((line): line is string => !!line);
    return [{ ...tile, channel: [tile.channel, years.length === 1 ? String(years[0]) : null, songCount(tracks.length)].filter(Boolean).join(" · "),
      creator: { name: artist, href: `/apps/audio/artist?id=${encodeURIComponent(artist)}` }, art,
      meta: ["Album", genres.length === 1 && tracks.every((item) => item.genre?.trim() === genres[0]) ? genres[0] : null, years.length === 1 ? String(years[0]) : null].filter(Boolean).join(" · "),
      footer_lines: footerLines, visibility: { mode: "shared", people: [], can_manage: false }, made_at: dates.at(-1) ?? tracks[0]!.added_at,
      ...(tracks[0]!.description ? { description: tracks[0]!.description } : {}), shuffle_id: `shuffle:${params.id}`, share_id: encodeURIComponent(params.id!) }];
  }
  if (dataId === "header" && params.scope === "artist") {
    saveBandSingles(person);
    const tracks = groupTracks(musicLibrary(person), "artist").get(params.id ?? "") ?? [];
    if (tracks.length === 0) return [];
    const pictured = tracks.find((item) => item.artwork) ?? tracks[0]!;
    const years = [...new Set(tracks.map((item) => item.year).filter((year): year is number => !!year))];
    const genres = [...new Set(tracks.map((item) => item.genre?.trim()).filter((genre): genre is string => !!genre))];
    // MUSIC-WIKI-01: a kept Wikimedia photo and short bio for a matched artist; otherwise the page is as it was (cover art or initials).
    const wiki = artistProfileFor(mostCommon(tracks.map((item) => item.musicbrainz_artist_id)));
    const art = wiki?.photoUrl ?? bandPortraitUrl(person, tracks) ?? artworkUrl(pictured);
    const credit = wiki ? creditLines(wiki) : [];
    // MUSIC-LISTEN-04 About: the bio (when MUSIC-WIKI-01 kept one), then the library's own facts, then the photo credit. Never empty for a real artist.
    const albumCount = groupTracks(tracks, "album").size;
    const facts = [`${songCount(tracks.length)} on ${albumCount} ${albumCount === 1 ? "album" : "albums"} in your library`, genres.length ? genres.join(", ") : null, years.length ? `Years in your library: ${years.length === 1 ? years[0] : `${Math.min(...years)} to ${Math.max(...years)}`}` : null].filter((line): line is string => !!line);
    const bandId = tracks.find((item) => item.made_artist_id)?.made_artist_id;
    const bandRecord = bandId ? getMade("made_artist", person, bandId) : null;
    const story = bandRecord?.ok ? (bandRecord.value as { backstory?: string | null }).backstory : null;
    const about = [...(story ? [story] : []), ...(wiki?.bio ? [wiki.bio] : []), ...facts, ...credit];
    return [{ ...rowsOf(person, [pictured])[0]!, id: params.id, title: artistTitle(artistKey(tracks[0]!)), channel: songCount(tracks.length), kind: "track", queue_mode: "artist",
      art, meta: "Artist", radio_id: `radio:artist:${params.id}`, visibility: { mode: "shared", people: [], can_manage: false }, made_at: tracks.map((item) => item.added_at).sort().at(-1),
      footer_lines: about,
      ...(years.length === 1 ? { year: years[0] } : {}), ...(genres.length === 1 ? { genre: genres[0] } : {}) }];
  }
  if (dataId === "header" && params.scope === "playlist-people") {
    const collection = playlistFor(person, params.id ?? "")?.collection;
    return collection && visiblePlaylists(person).some((entry) => entry.id === collection.id) ? memberCandidates(person, collection) : [];
  }
  if (dataId === "header" && params.scope === "playlist") {
    const collection = playlistFor(person, params.id ?? "")?.collection;
    if (!collection || !visiblePlaylists(person).some((entry) => entry.id === collection.id)) return [];
    const tracks = playlistTracks(person, collection);
    const tile = playlistTile(person, collection);
    const owner = db.select().from(people).where(eq(people.id, collection.person_id)).get();
    const art = tracks.length ? artworkUrl(tracks.find((item) => item.artwork) ?? tracks[0]!) : null;
    const minutes = durationMinutes(tracks);
    return [{ ...tile, queue_mode: "playlist", shuffle_id: `shuffle:${collection.id}`, share_id: encodeURIComponent(collection.id), creator: { name: owner?.displayName ?? "Someone" }, art,
      meta: `Playlist · ${songCount(tracks.length)}`, footer_lines: [durationLine(tracks)], visibility: playlistVisibility(person, collection), candidates: memberCandidates(person, collection), made_at: collection.created_at }];
  }
  if (dataId === "album") {
    const tracks = albumTracksFor(person, params.id ?? "");
    const discs = new Set(tracks.map((item) => item.disc_no ?? 1));
    return trackRows(person, tracks, discs.size > 1 ? (item) => ({ disc_label: `Disc ${item.disc_no ?? 1}` }) : undefined);
  }
  if (dataId === "album-more") {
    // The same artist's other albums, never the one open.
    const groups = groupTracks(musicLibrary(person), "album");
    const here = groups.get(params.id ?? "")?.[0];
    if (!here) return [];
    const owner = (item: MediaItem) => item.album_artist ?? artistOf(item);
    return [...groups].filter(([id, tracks]) => id !== params.id && owner(tracks[0]!) === owner(here))
      .map(([id, tracks]) => albumTile(person, id, tracks)).sort((a, b) => a.title.localeCompare(b.title));
  }
  if (dataId === "artist") return trackRows(person, albumOrder(groupTracks(musicLibrary(person), "artist").get(params.id ?? "") ?? []).sort((a, b) => (a.album ?? "").localeCompare(b.album ?? "")));
  if (dataId === "artist-albums") {
    const tracks = groupTracks(musicLibrary(person), "artist").get(params.id ?? "") ?? [];
    return [...groupTracks(tracks, "album")].map(([id, group]) => albumTile(person, id, group)).sort((a, b) => a.title.localeCompare(b.title));
  }
  if (dataId === "radio-seeds" || (dataId === "radio" && params.scope === "seeds")) {
    if (noDiscovery(person)) return [];
    return [...groupTracks(musicLibrary(person), "artist")].map(([, tracks]) => ({ ...rowsOf(person, [tracks.find((item) => item.artwork) ?? tracks[0]!])[0]!, id: tracks[0]!.id, title: `${artistTitle(artistKey(tracks[0]!))} radio`, channel: null, kind: "track", queue_mode: "radio", radio_seed: tracks[0]!.id }));
  }
  if (dataId === "playlists" && params.scope === "new") return [{ id: "new", title: "New playlist", channel: "Start an empty playlist", kind: "track" }];
  if (dataId === "playlists") return visiblePlaylists(person).map((collection) => playlistTile(person, collection));
  if (dataId === "playlist-new") return [{ id: "new", title: "New playlist", channel: "Start an empty playlist", kind: "track" }];
  if (dataId === "playlist") {
    const collection = playlistFor(person, params.id ?? "")?.collection;
    if (!collection || !visiblePlaylists(person).some((entry) => entry.id === collection.id)) return [];
    const tracks = playlistTracks(person, collection);
    // The index column is the place in this list, not the song's number on its album. `reorder_key` names the playlist too: the kit sends only the keys when rows are dragged.
    return trackRows(person, tracks, (item) => ({ playlist_id: collection.id, reorder_key: `${collection.id}:${item.id}`, track_number: tracks.indexOf(item) + 1 }));
  }
  if (dataId === "liked") return trackRows(person, itemsInOrder(person, "audio", [...collectionIds(person, "liked")].reverse(), Math.min(Math.max(params.limit ?? 20, 1), 200)));
  if (dataId === "history") return trackRows(person, itemsInOrder(person, "audio", recentProgress(person.id, 120).map((progress) => progress.media_id), 60));
  return null;
}

export function playlistTile(person: PersonRow, collection: MediaCollection): MediaRow & Record<string, unknown> {
  const tracks = playlistTracks(person, collection);
  const pictured = tracks.find((item) => item.artwork) ?? tracks[0];
  const base = pictured ? rowsOf(person, [pictured])[0]! : { id: collection.id, title: collection.title, channel: null, summary: "", kind: "track" as const, thumbnail: null, backdrop: null, duration_s: null, copy_label: "Saved" };
  return { ...base, id: collection.id, title: collection.title, channel: songCount(tracks.length), kind: "track" };
}

const ALL_TRACKS = 1_000_000;
function playlistTracks(person: PersonRow, collection: MediaCollection): MediaItem[] {
  return itemsInOrder(person, "audio", collection.items.map((entry) => entry.media_id), ALL_TRACKS);
}
/** The person's own audio playlists and the ones they are a member of; a minor never sees one whose name trips the floor. */
export function visiblePlaylists(person: PersonRow): MediaCollection[] {
  return [...ownPlaylists(person), ...memberPlaylists(person)].filter((collection) => mediaBandOf(person) === "adult" || !trips(collection.title));
}

/** The Playlists page's two buttons. "new" makes an empty playlist; "add" puts a song on the newest playlist (a first one is made if there is none). */
export function musicPlaylistAction(person: PersonRow, args: Record<string, unknown>): ActionResult<{ id: string; title: string }> {
  if (args.op === "new") {
    const made = createCollection(person.id, "playlist", `Playlist ${visiblePlaylists(person).length + 1}`);
    return { ok: true, value: { id: made.id, title: made.title } };
  }
  if (args.op === "remove") {
    const own = typeof args.playlist_id === "string" ? resolveCollection(person.id, args.playlist_id) : null;
    if (own?.kind !== "playlist" || own.media_kind !== "music" || typeof args.media_id !== "string") return { ok: false, status: 404, error: "That playlist is not available. Go back to Playlists and choose another." };
    removeItemFrom(own, args.media_id);
    return { ok: true, value: { id: own.id, title: own.title } };
  }
  const item = typeof args.media_id === "string" ? readableIn(person, "audio", args.media_id) : null;
  if (!item) return { ok: false, status: 404, error: "That song is not available. Go back to the library and choose another." };
  const playlist = ownPlaylists(person).filter((collection) => mediaBandOf(person) === "adult" || !trips(collection.title)).sort((a, b) => b.created_at.localeCompare(a.created_at))[0] ?? createCollection(person.id, "playlist", "My playlist");
  if (!playlist.items.some((entry) => entry.media_id === item.id)) addItem(playlist, item.id);
  return { ok: true, value: { id: playlist.id, title: playlist.title } };
}

/** Replace only this person's queue. A seed and every candidate are checked before use. */
export function startMusicQueue(person: PersonRow, args: Record<string, unknown>): ActionResult<{ id: string }> {
  const library = musicLibrary(person);
  let id = typeof args.id === "string" ? args.id : "";
  let mode: unknown = args.mode;
  let seedKind: unknown = args.seed_kind;
  let shuffle = args.shuffle === true || args.shuffle === "true";
  // A page button that can carry only one id says what it wants in the id: "shuffle:<album or playlist id>" or "radio:<kind>:<seed>".
  if (id.startsWith("shuffle:")) { shuffle = true; id = id.slice("shuffle:".length); }
  const radio = /^radio:(artist|album|genre|track):(.+)$/s.exec(id);
  if (radio) { mode = "radio"; seedKind = radio[1]; id = radio[2]!; }
  let tracks: MediaItem[] = [];
  if (mode === "radio") {
    const seed = library.find((item) => item.id === id || (seedKind === "artist" && artistKey(item) === id) || (seedKind === "album" && albumKey(item) === id) || (seedKind === "genre" && item.genre === id));
    if (seed) tracks = radioTracks(library, seed);
  } else if (mode === "artist") tracks = albumOrder(library.filter((item) => artistKey(item) === id)).sort((a, b) => (a.album ?? "").localeCompare(b.album ?? ""));
  else if (mode === "album") tracks = id === LIKED_TILE_ID ? likedTracks(person) : albumOrder(library.filter((item) => albumKey(item) === id));
  else if (mode === "playlist") {
    const collection = playlistFor(person, id)?.collection;
    if (collection) tracks = playlistTracks(person, collection);
  } else {
    const item = readableIn(person, "audio", id) ?? library.find((item) => item.id === id) ?? (id ? promoteMadeMusicFile(person, id) : null);
    if (item) {
      if (item.kind === "sound") tracks = [item];
      else {
      const current = resolveCollection(person.id, "queue")!;
      const index = current.items.findIndex((entry) => entry.media_id === item.id);
      if (index >= 0) { setPointer(current, index); return { ok: true, value: { id: item.id } }; }
      const currentLibrary = library.some((candidate) => candidate.id === item.id) ? library : [...library, item];
      tracks = albumOrder(currentLibrary.filter((candidate) => albumKey(candidate) === albumKey(item)));
      tracks = tracks.slice(tracks.findIndex((candidate) => candidate.id === item.id));
      }
    }
  }
  if (shuffle) tracks = shuffled(tracks);
  if (!tracks.length) return { ok: false, status: 404, error: "No songs are available for this queue. Choose another song or album." };
  const now = new Date().toISOString();
  setItems(resolveCollection(person.id, "queue")!, tracks.map((item, position) => ({ media_id: item.id, position, added_at: now, status: null, votes: [] })), 0);
  return { ok: true, value: { id: tracks[0]!.id } };
}

registerMediaAppGate((person, kind) => {
  const app = MEDIA_APP_IDS.find((id) => (MEDIA_APPS[id].kinds as readonly string[]).includes(kind));
  // A kind no app owns (a sound) has no grant to ask.
  if (app === undefined) return true;
  // A guest sits below the apps' role floor but still reads the household library; an explicit deny closes it like anyone's.
  if (!isGuestRole(person.role)) return mediaAppAllowed(person, app);
  return !listGrants(person.id).some((grant) => grant.effect === "deny" && grant.action === `use:${app}` && isGrantActive({ validFrom: grant.valid_from, validTo: grant.valid_to }, new Date().toISOString()));
});
