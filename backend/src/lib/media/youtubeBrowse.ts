// YT-SEARCH-01, DISCOVERY-01, SHORTS-01, BROWSE-01 and COMMENTS-01: the Videos app's YouTube browse rows. Every read here is
// started by a person opening a page; no scheduler calls this module. Every row passes the web video gate (webWatch.ts), and
// the browser only ever gets Home picture addresses.
import { viewsLabel } from "./downloads";
import { and, eq, inArray } from "drizzle-orm";
import { db } from "@/db";
import { mediaItems, settingsValues } from "@/db/schema";
import { audienceBand, isAdultBand } from "@/lib/audience";
import { getHouseholdSettingValue } from "@/lib/settings";
import { getStackClient } from "@/lib/stackEngine";
import type { PersonRow } from "@/types";
import { transcriptRowForItem } from "@/lib/transcripts/store";
import { discoveryAllowed, readableItem } from "./access";
import { queryItems, type DataParams } from "./appHost";
import { percentOf, recentProgress } from "./progress";
import { inFeed } from "@/lib/videos/sources";
import { filterWebVideos, knownAltered, layeredWebSetting, onSharedScreen, webCollectionAllowed, webVideoSearchMode, type WebVideo } from "./webWatch";
import { listFollows } from "./youtubeSaved";
import { sharedChannelRead, sharedSearchCall, youtubeSearchChannelData } from "./youtubeSearchChannel";

export const BROWSE_SCOPES = new Set([
  "youtube-billboard", "youtube-search", "youtube-search-title", "youtube-channel-header", "youtube-channel-saved", "youtube-topics", "youtube-shorts", "youtube-shorts-feed", "youtube-links", "youtube-channel", "youtube-playlist", "youtube-queue",
  "youtube-video", "youtube-comments", "youtube-comment-count", "youtube-suggest", "youtube-moments", "youtube-popular", "youtube-trending", "youtube-continue", "youtube-subscriptions", "youtube-latest", "youtube-rail", "youtube-recommended", "youtube-saved",
]);

const VIDEO_ID = /^[A-Za-z0-9_-]{11}$/;
const CHANNEL_ID = /^UC[A-Za-z0-9_-]{22}$/;
const PLAYLIST_ID = /^[A-Za-z0-9_-]{2,100}$/;
const TABS = ["videos", "shorts", "playlists", "live"] as const;
const FILTERS = ["all", "video", "short", "playlist", "channel"] as const;
const MAX_KNOWN = 2000;
const HOME_ROWS = 20;
/** "Latest" is the long row: the page draws it twenty at a time. */
const LATEST_ROWS = 60;
const BILLBOARD_ROWS = 6;

type StackRow = Record<string, unknown>;
export type BrowseRow = { t?: string; id: string; title: string; type: string; page: string; author: string; duration: string; thumbnail: string; label: string; channel_avatar?: string; meta?: string; badge?: string; progress?: number; views?: number | string; url?: string; media_id?: string };

/** What the server itself was told about a video. Never built from anything a client sent. */
const knownVideos = new Map<string, WebVideo>();
export const knownWebVideo = (videoId: string): WebVideo | null => knownVideos.get(videoId) ?? null;
/** What a restart drops: everything this module holds in memory. */
export function __forgetYouTubeBrowseForTests(): void { knownVideos.clear(); }
/** The channels each person was shown, which is what lets that person fetch a channel's picture. Kept, so a restart keeps the pictures. */
const SHOWN_CHANNELS_KEY = "youtube.shown_channels";
export const wasShownChannel = (personId: string, channelId: string): boolean => readList(personId, SHOWN_CHANNELS_KEY).includes(channelId);
/** A channel picture is served only to a person a list has shown that channel to. */
export function markShownChannel(personId: string, channelId: string): void {
  const seen = readList(personId, SHOWN_CHANNELS_KEY);
  if (!seen.includes(channelId)) setYouTubeChoice(personId, SHOWN_CHANNELS_KEY, [...seen, channelId].slice(-MAX_KNOWN));
}

/** What a list already said about a video or channel, so the watch page asks for nothing more. */
const videoFacts = new Map<string, string>();
const channelSubscribers = new Map<string, string>();
function keep<K, V>(map: Map<K, V>, key: K, value: V): void {
  map.delete(key);
  map.set(key, value);
  while (map.size > MAX_KNOWN) map.delete(map.keys().next().value!);
}
export function rememberSubscribers(channelId: string, subscribers: unknown): void {
  if (CHANNEL_ID.test(channelId) && typeof subscribers === "string" && subscribers) keep(channelSubscribers, channelId, subscribers);
}
export const knownSubscribers = (channelId: string): string => channelSubscribers.get(channelId) ?? "";
/** "1.2M views · 3 days ago" for a video a list has shown, or nothing. */
export const knownVideoFacts = (videoId: string): string => videoFacts.get(videoId) ?? "";

const AUTOPLAY_OFF_KEY = "youtube.autoplay_off";
/** The person's own switch. It can only turn autoplay off: the household and parental setting still decides first. */
export const ownAutoplayOff = (personId: string): boolean => youtubeChoice(personId, AUTOPLAY_OFF_KEY, false);
export function setOwnAutoplay(personId: string, on: boolean): void {
  const value = JSON.stringify(!on);
  const updatedAt = new Date().toISOString();
  db.insert(settingsValues).values({ scope: `person:${personId}`, key: AUTOPLAY_OFF_KEY, value, hlc: "0", source: "home", updatedAt })
    .onConflictDoUpdate({ target: [settingsValues.scope, settingsValues.key], set: { value, updatedAt } }).run();
}

export const youtubeEnabled = (): boolean => getHouseholdSettingValue("youtube.enabled") === true;
const noShorts = (person: PersonRow) => layeredWebSetting("youtube.no_shorts", person) === true;
const minor = (person: PersonRow) => !isAdultBand(audienceBand(person));
const audience = (person: PersonRow): "adult" | "child" => (minor(person) ? "child" : "adult");
const text = (value: unknown): string => (typeof value === "string" ? value : "");
export const thumbOf = (videoId: string) => `/api/media/youtube/thumb/${videoId}`;
const artOf = (channelId: string) => `/api/media/channel-art/${channelId}`;

function readList(personId: string, key: string): string[] {
  const row = db.select().from(settingsValues).where(and(eq(settingsValues.scope, `person:${personId}`), eq(settingsValues.key, key))).get();
  try { const value = row ? JSON.parse(row.value) : []; return Array.isArray(value) ? value.filter((v): v is string => typeof v === "string") : []; } catch { return []; }
}

const NOT_INTERESTED_KEY = "youtube.not_interested";
/** "Fewer from this channel": hidden until a date, then shown again by itself. */
const SNOOZED_KEY = "youtube.snoozed_channels";
const SNOOZE_MS = 30 * 86_400_000;
let snoozeClock: (() => number) | null = null;
export function __setYouTubeClockForTests(value: (() => number) | null): void { snoozeClock = value; }
const nowMs = () => snoozeClock?.() ?? Date.now();
const TITLE_MODE_KEY = "youtube.titles.mode";
const HIDDEN_CHANNELS_KEY = "youtube.hidden_channels";
const HIDDEN_WORDS_KEY = "youtube.hidden_keywords";
const SHORTS_AUTOPLAY_KEY = "youtube.shorts_autoplay";
/** One person's YouTube choices that only this package reads (skip modes, titles, Shorts autoplay), kept like "Not interested". */
export function setYouTubeChoice(personId: string, key: string, value: unknown): void {
  const stored = JSON.stringify(value);
  const updatedAt = new Date().toISOString();
  db.insert(settingsValues).values({ scope: `person:${personId}`, key, value: stored, hlc: "0", source: "home", updatedAt })
    .onConflictDoUpdate({ target: [settingsValues.scope, settingsValues.key], set: { value: stored, updatedAt } }).run();
}
export function youtubeChoice<T>(personId: string, key: string, fallback: T): T {
  const row = db.select().from(settingsValues).where(and(eq(settingsValues.scope, `person:${personId}`), eq(settingsValues.key, key))).get();
  if (!row) return fallback;
  try { return JSON.parse(row.value) as T; } catch { return fallback; }
}
export const youtubeShortsAutoplay = (person: PersonRow) => youtubeChoice(person.id, SHORTS_AUTOPLAY_KEY, true);
/** The list and its count are drawn together: both are answered by one read. */
const commentReads = new Map<string, Promise<Awaited<ReturnType<NonNullable<ReturnType<typeof getStackClient>["youtubeComments"]>>> | undefined>>();
function readComments(person: PersonRow, video: string, audience: "adult" | "child") {
  const key = `${person.id}|${video}|${audience}`;
  let read = commentReads.get(key);
  if (!read) {
    read = Promise.resolve(getStackClient().youtubeComments?.({ video, audience }));
    commentReads.set(key, read);
    const done = () => { commentReads.delete(key); };
    void read.then(done, done);
  }
  return read;
}
/** A commenter's picture comes from the hub's own channel picture route, never from the service. */
function authorPicture(person: PersonRow, channelId: unknown): string {
  if (typeof channelId !== "string" || !CHANNEL_ID.test(channelId)) return "";
  markShownChannel(person.id, channelId);
  return `/api/media/channel-art/${channelId}`;
}
function hiddenFor(person: PersonRow, row: WebVideo): boolean {
  const values = (key: string): string[] => {
    const raw = youtubeChoice<unknown>(person.id, key, "");
    return (Array.isArray(raw) ? raw : typeof raw === "string" ? raw.split(/[\n,;]+/) : []).filter((v): v is string => typeof v === "string").map((v) => v.trim().toLowerCase()).filter(Boolean);
  };
  const channels = [...values(HIDDEN_CHANNELS_KEY), ...values("youtube.own_hidden_channels")];
  const words = [...values(HIDDEN_WORDS_KEY), ...values("youtube.own_hidden_words")];
  const channel = `${row.channelId ?? ""} ${row.channelTitle ?? ""}`.toLowerCase();
  const haystack = `${row.title} ${row.channelTitle ?? ""} ${row.description ?? ""}`.toLowerCase();
  return channels.some((v) => channel.includes(v)) || words.some((v) => haystack.includes(v));
}
type Snooze = { channel: string; name: string; until: string };
function snoozes(personId: string): Snooze[] {
  const raw = youtubeChoice<unknown>(personId, SNOOZED_KEY, []);
  return (Array.isArray(raw) ? raw as Snooze[] : []).filter((entry) => typeof entry?.channel === "string" && Date.parse(entry.until) > nowMs());
}
const snoozedChannels = (personId: string) => new Set(snoozes(personId).map((entry) => entry.channel));
function personallyVisible(person: PersonRow, row: WebVideo): boolean {
  return !readList(person.id, NOT_INTERESTED_KEY).includes(row.videoId) && !hiddenFor(person, row) && !(row.channelId && snoozedChannels(person.id).has(row.channelId));
}

function saveChoice(personId: string, key: string, value: string): void {
  const updatedAt = new Date().toISOString();
  db.insert(settingsValues).values({ scope: `person:${personId}`, key, value, hlc: "0", source: "home", updatedAt })
    .onConflictDoUpdate({ target: [settingsValues.scope, settingsValues.key], set: { value, updatedAt } }).run();
}

/** "Not interested" for one person, and its undo. Only a video this person may see can be named. */
export function markNotInterested(person: PersonRow, videoId: string, shared: boolean, undo = false): boolean {
  if (undo) {
    saveChoice(person.id, NOT_INTERESTED_KEY, JSON.stringify(readList(person.id, NOT_INTERESTED_KEY).filter((id) => id !== videoId)));
    return true;
  }
  const known = knownWebVideo(videoId);
  if (!known || !filterWebVideos({ person, shared }, [known]).length) return false;
  saveChoice(person.id, NOT_INTERESTED_KEY, JSON.stringify([...new Set([...readList(person.id, NOT_INTERESTED_KEY), videoId])].slice(-500)));
  return true;
}

/** Hide a channel for 30 days, named by one of its videos; undo names the channel itself. */
export function snoozeChannel(person: PersonRow, id: string, shared: boolean, undo = false): boolean {
  const rest = snoozes(person.id);
  if (undo) {
    saveChoice(person.id, SNOOZED_KEY, JSON.stringify(rest.filter((entry) => entry.channel !== id)));
    return true;
  }
  const known = knownWebVideo(id);
  if (!known?.channelId || !filterWebVideos({ person, shared }, [known]).length) return false;
  const entry: Snooze = { channel: known.channelId, name: known.channelTitle ?? "this channel", until: new Date(nowMs() + SNOOZE_MS).toISOString() };
  saveChoice(person.id, SNOOZED_KEY, JSON.stringify([...rest.filter((item) => item.channel !== entry.channel), entry].slice(-200)));
  return true;
}

/** What this person has hidden, so each can be taken back. */
export function hiddenRows(person: PersonRow): Array<{ id: string; label: string; channel: boolean }> {
  return [
    ...snoozes(person.id).map((entry) => ({ id: entry.channel, label: `${entry.name}: fewer until ${entry.until.slice(0, 10)}`, channel: true })),
    ...readList(person.id, NOT_INTERESTED_KEY).reverse().map((id) => ({ id, label: knownWebVideo(id)?.title ?? "A video you hid", channel: false })),
  ];
}

function videoRow(id: string, title: string, author: string, duration = ""): BrowseRow {
  return { id, title, label: title, type: "video", page: "youtube-watch", author, duration, thumbnail: thumbOf(id), ...(knownAltered(id) === true ? { badge: "Altered or synthetic content" } : {}) };
}

/** " · Pinned · 3 likes · 1 reply": only what this comment really has, so the line is "text" alone when it has none. */
function commentMeta(row: StackRow): string {
  const count = (value: unknown, one: string, many: string) => { const n = Number(value); return Number.isFinite(n) && n > 0 ? `${n} ${n === 1 ? one : many}` : ""; };
  const parts = [row.pinned === true || row.is_pinned === true ? "Pinned" : "", count(row.likes ?? row.like_count, "like", "likes"), count(row.reply_count ?? row.replies_count ?? row.replies, "reply", "replies")];
  return parts.filter(Boolean).map((part) => ` · ${part}`).join("");
}

/** Only this hub's own addresses reach the browser; anything else would make it call another service. */
const homeAddress = (value: unknown): string => (text(value).startsWith("/api/") ? text(value) : "");

function durationLabel(value: unknown): string {
  const seconds = typeof value === "number" ? value : typeof value === "string" && /^\d+(?:\.\d+)?$/.test(value) ? Number(value) : NaN;
  if (!Number.isFinite(seconds) || seconds <= 0) return text(value);
  const whole = Math.floor(seconds), hours = Math.floor(whole / 3600), minutes = Math.floor((whole % 3600) / 60), secs = whole % 60;
  return hours ? `${hours}:${String(minutes).padStart(2, "0")}:${String(secs).padStart(2, "0")}` : `${minutes}:${String(secs).padStart(2, "0")}`;
}

function ageLabel(value: unknown): string {
  const stamp = typeof value === "string" ? Date.parse(value) : NaN;
  if (!Number.isFinite(stamp)) return text(value).slice(0, 40);
  const days = Math.max(0, Math.floor((Date.now() - stamp) / 86_400_000));
  return days === 0 ? "Today" : days === 1 ? "1 day ago" : `${days} days ago`;
}

function cardProgress(person: PersonRow, videoId: string): number {
  const known = recentProgress(person.id, 200).find((entry) => {
    const item = readableItem(person, entry.media_id);
    return item?.external?.extractor === "youtube" && item.external.id === videoId;
  });
  if (!known) return 0;
  const item = readableItem(person, known.media_id);
  const percent = percentOf(known.position, known.duration_s ?? item?.duration_s ?? null);
  return percent === null ? 0 : Math.max(0, Math.min(100, percent));
}

/** Upstream rows to page rows: Shorts, hidden videos and anything this viewer may not see are dropped without a word. */
function gate(person: PersonRow, shared: boolean, rows: StackRow[]): BrowseRow[] {
  const dropShorts = noShorts(person);
  const hidden = new Set(readList(person.id, NOT_INTERESTED_KEY));
  const snoozed = snoozedChannels(person.id);
  const viewer = { person, shared };
  const out: BrowseRow[] = [];
  for (const row of rows) {
    const id = text(row.id);
    const title = text(row.title);
    const author = text(row.author);
    const channelId = text(row.channel_id) || (row.type === "channel" ? id : "") || null;
    if (row.type === "video") {
      if (!VIDEO_ID.test(id) || hidden.has(id) || (dropShorts && row.short === true) || (channelId && snoozed.has(channelId))) continue;
      const video: WebVideo = { videoId: id, channelId, title, channelTitle: author || null, durationS: typeof row.duration_s === "number" ? row.duration_s : undefined, short: row.short === true };
      if (!filterWebVideos(viewer, [video]).length || !personallyVisible(person, video)) continue;
      knownVideos.delete(id);
      knownVideos.set(id, video);
      while (knownVideos.size > MAX_KNOWN) knownVideos.delete(knownVideos.keys().next().value!);
      const card = videoRow(id, title, author, durationLabel(row.duration_s ?? row.duration));
      card.channel_avatar = channelId && CHANNEL_ID.test(channelId) ? artOf(channelId) : "";
      const facts = [row.view_count ?? row.views, ageLabel(row.published_at ?? row.published ?? row.upload_date)].filter((part) => part !== "" && part != null).map((part) => typeof part === "number" ? `${new Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 1 }).format(part)} views` : String(part));
      card.meta = [author, ...facts].filter(Boolean).join(" · ");
      if (facts.length) keep(videoFacts, id, facts.join(" · "));
      card.url = `https://www.youtube.com/watch?v=${id}`;
      card.badge = [text(row.quality) === "4K" ? "" : text(row.quality), row.short === true ? "Short" : ""].filter(Boolean).join(" · ");
      card.progress = cardProgress(person, id);
      if (!minor(person)) card.media_id = `yt:${id}`;
      const views = row.view_count ?? row.views;
      if (typeof views === "number" || typeof views === "string") card.views = views;
      out.push(card);
    } else if (row.type === "channel" || row.type === "playlist") {
      if (!(row.type === "channel" ? CHANNEL_ID : PLAYLIST_ID).test(id) || !webCollectionAllowed(viewer, { channelId, title })) continue;
      const art = row.type === "channel" ? artOf(id) : "";
      if (row.type === "channel") rememberSubscribers(id, row.subscribers);
      out.push({ id, title, label: title, type: row.type, page: row.type === "playlist" ? "youtube-public-playlist" : "youtube-channel", author, duration: "", thumbnail: art, meta: row.type === "channel" ? "Channel" : "Playlist" });
    } else continue;
    if (channelId && CHANNEL_ID.test(channelId)) {
      markShownChannel(person.id, channelId);
    }
  }
  return out;
}

/** The video id a pasted YouTube address names, or null. Only https addresses on the four known hosts count; anything else is words. */
function pastedVideoId(query: string): string | null {
  let url: URL;
  try { url = new URL(query); } catch { return null; }
  if (url.protocol !== "https:") return null;
  const host = url.hostname;
  if (!["youtu.be", "youtube.com", "www.youtube.com", "m.youtube.com"].includes(host)) return null;
  const parts = url.pathname.split("/").filter(Boolean);
  const id = host === "youtu.be" ? parts[0] : parts[0] === "watch" ? url.searchParams.get("v") : parts[0] === "shorts" || parts[0] === "live" ? parts[1] : null;
  return id && VIDEO_ID.test(id) ? id : null;
}

/** The start time a pasted link names ("90", "90s", "1h2m3s") in whole seconds, or "" so the watch page keeps its own resume. */
function pastedStart(query: string): string {
  let raw = "";
  try { const url = new URL(query); raw = url.searchParams.get("t") ?? url.searchParams.get("start") ?? ""; } catch { return ""; }
  const match = /^(?:(\d{1,3})h)?(?:(\d{1,4})m)?(?:(\d{1,6})s?)?$/.exec(raw);
  const total = match ? Number(match[1] ?? 0) * 3600 + Number(match[2] ?? 0) * 60 + Number(match[3] ?? 0) : 0;
  return total > 0 ? String(total) : "";
}

const notice = (title: string): BrowseRow[] => [{ id: "notice", title, label: title, type: "notice", page: "youtube-home", author: "", duration: "", thumbnail: "", meta: "" }];
const UNAVAILABLE = "YouTube browsing is not available. Update the AI engine in Settings, then try again.";

/** One Stack read. A Stack without the route, or one that refused, becomes one plain line. */
async function read(call: () => Promise<{ items: StackRow[] } | undefined> | undefined, person: PersonRow, shared: boolean): Promise<BrowseRow[]> {
  try {
    const result = await call();
    return result ? gate(person, shared, result.items) : notice(UNAVAILABLE);
  } catch {
    return notice(UNAVAILABLE);
  }
}

/** The next-page tokens each person was handed, and for which list. A token from anywhere else is never sent on. */
const nextPages = new Map<string, Map<string, string>>();

/** One page of a long list. Each row carries the token for the page after it (the list block sends the last row's back as `after`). */
async function readPage(
  call: (more: { continuation?: string }) => Promise<{ items: StackRow[]; continuation?: string } | undefined> | undefined,
  list: string, after: string | undefined, person: PersonRow, shared: boolean,
): Promise<BrowseRow[]> {
  const issued = nextPages.get(person.id) ?? new Map<string, string>();
  if (after && issued.get(after) !== list) return [];
  let next = "";
  const rows = await read(async () => {
    const result = await call(after ? { continuation: after } : {})!;
    if (!result) return undefined;
    next = text(result.continuation);
    return result;
  }, person, shared);
  if (next) {
    issued.set(next, list);
    while (issued.size > 50) issued.delete(issued.keys().next().value!);
    nextPages.set(person.id, issued);
  }
  return rows.filter((row) => { const video = knownVideos.get(row.id); return !video || personallyVisible(person, video); }).map((row) => ({ ...row, cursor: next }));
}

// ---- Home rows, from stored data ----

/** How a followed channel shows on this person's Home rows. Kept per person, beside the follow. */
export interface HomeLevel { hidden?: boolean; newest?: boolean }
const LEVELS_KEY = "youtube.follow_levels";

export function homeLevels(personId: string): Record<string, HomeLevel> {
  const row = db.select().from(settingsValues).where(and(eq(settingsValues.scope, `person:${personId}`), eq(settingsValues.key, LEVELS_KEY))).get();
  try { return row ? (JSON.parse(row.value) as Record<string, HomeLevel>) : {}; } catch { return {}; }
}

export function setHomeLevel(personId: string, sourceId: string, patch: HomeLevel): void {
  const levels = homeLevels(personId);
  levels[sourceId] = { ...levels[sourceId], ...patch };
  const value = JSON.stringify(levels);
  const updatedAt = new Date().toISOString();
  db.insert(settingsValues).values({ scope: `person:${personId}`, key: LEVELS_KEY, value, hlc: "0", source: "home", updatedAt })
    .onConflictDoUpdate({ target: [settingsValues.scope, settingsValues.key], set: { value, updatedAt } }).run();
}

type Saved = { row: BrowseRow; sourceId: string; published: string };

/** One saved YouTube video this person may read. It opens in the ordinary player. */
function savedVideo(person: PersonRow, mediaId: string): Saved | null {
  const item = readableItem(person, mediaId);
  const external = item?.external as { extractor?: string; id?: string; channel_id?: string | null; channel_name?: string | null; published_at?: string | null } | null | undefined;
  if (!item || external?.extractor !== "youtube") return null;
  if (external.channel_id && CHANNEL_ID.test(external.channel_id)) markShownChannel(person.id, external.channel_id);
  const storedThumbnail = item.artwork?.thumbnail;
  const row: BrowseRow = { media_id: item.id, id: item.id, title: item.title, label: item.title, type: "saved", page: "watch", author: external.channel_name ?? "", duration: durationLabel(item.duration_s), thumbnail: typeof storedThumbnail === "string" && storedThumbnail.startsWith("/") && !storedThumbnail.startsWith("//") ? storedThumbnail : VIDEO_ID.test(external.id ?? "") ? thumbOf(external.id!) : "", channel_avatar: external.channel_id && CHANNEL_ID.test(external.channel_id) ? artOf(external.channel_id) : "", meta: [external.channel_name, viewsLabel("youtube", external.id ?? ""), ageLabel(external.published_at ?? item.added_at)].filter(Boolean).join(" · "), badge: "", progress: cardProgress(person, external.id ?? "") };
  return { row, sourceId: item.source_id, published: external.published_at ?? item.added_at };
}

function continueWatching(person: PersonRow): BrowseRow[] {
  return recentProgress(person.id, 200).filter((p) => !p.completed).flatMap((p) => savedVideo(person, p.media_id)?.row ?? []).slice(0, HOME_ROWS);
}

/** Rows already newest first, dealt out a channel at a time: one from each, then the next from each. */
export function interleaveByChannel<T extends { sourceId: string }>(rows: T[]): T[] {
  const queues = new Map<string, T[]>();
  for (const row of rows) queues.set(row.sourceId, [...(queues.get(row.sourceId) ?? []), row]);
  const out: T[] = [];
  for (let turn = 0; out.length < rows.length; turn++) for (const queue of queues.values()) if (queue[turn]) out.push(queue[turn]!);
  return out;
}

/** Saved videos of followed channels, newest first. The follow levels filter before the page is cut. */
function subscriptions(person: PersonRow, latestOnly = false): BrowseRow[] {
  const levels = homeLevels(person.id);
  const follows = new Set(listFollows(person).map(({ row }) => row.id));
  if (!follows.size) return [];
  const saved = db.select({ id: mediaItems.id }).from(mediaItems).where(inArray(mediaItems.sourceId, [...follows])).all().flatMap(({ id }) => savedVideo(person, id) ?? []);
  saved.sort((a, b) => b.published.localeCompare(a.published));
  const taken = new Set<string>();
  const kept = saved.filter(({ sourceId }) => {
    const level = levels[sourceId];
    if (level?.hidden) return false;
    if (level?.newest && taken.has(sourceId)) return false;
    taken.add(sourceId);
    return true;
  });
  return (latestOnly ? interleaveByChannel(kept) : kept).slice(0, latestOnly ? LATEST_ROWS : HOME_ROWS).map((s) => s.row);
}

function channelRail(person: PersonRow): BrowseRow[] {
  const levels = homeLevels(person.id);
  return listFollows(person).filter(({ row }) => row.kind === "channel" && !levels[row.id]?.hidden).flatMap(({ row }) => {
    const id = row.url?.split("/channel/")[1] ?? "";
    if (!CHANNEL_ID.test(id)) return [];
    markShownChannel(person.id, id);
    const title = row.label;
    return [{ id, title, label: title, type: "channel", page: "youtube-channel", author: "", duration: "", thumbnail: artOf(id) }];
  });
}

/** Videos related to the last one watched. Discovery: never for a child, and one request, when the person opens the page. */
async function recommended(person: PersonRow, shared: boolean): Promise<BrowseRow[]> {
  if (audienceBand(person) === "child" || !discoveryAllowed(person)) return [];
  for (const progress of recentProgress(person.id, 50)) {
    const item = readableItem(person, progress.media_id);
    const external = item?.external as { extractor?: string; id?: string } | null | undefined;
    if (external?.extractor !== "youtube" || !external.id || !VIDEO_ID.test(external.id)) continue;
    const video = external.id;
    return read(() => getStackClient().youtubeRelated?.({ video, audience: audience(person) }), person, shared);
  }
  return [];
}

// ---- the saved library when YouTube cannot be reached, and moments spoken in it ----

const OFFLINE_LINE = "Saved videos only: YouTube cannot be reached";

/** Saved YouTube videos this viewer may see, newest first, matching the words or a channel. */
function savedMatches(person: PersonRow, shared: boolean, match: { query?: string; channelId?: string }): BrowseRow[] {
  const words = (match.query ?? "").toLowerCase().split(/\s+/).filter(Boolean);
  return queryItems(person, "video").flatMap((item) => {
    const external = item.external as { extractor?: string; id?: string; channel_id?: string | null; channel_name?: string | null } | null | undefined;
    if (external?.extractor !== "youtube" || item.playable !== "original" || !VIDEO_ID.test(external.id ?? "")) return [];
    if (match.channelId && external.channel_id !== match.channelId) return [];
    const haystack = `${item.title} ${external.channel_name ?? ""}`.toLowerCase();
    if (!words.every((word) => haystack.includes(word))) return [];
    const video: WebVideo = { videoId: external.id!, channelId: external.channel_id ?? null, title: item.title, channelTitle: external.channel_name ?? null };
    if (!filterWebVideos({ person, shared }, [video]).length || !personallyVisible(person, video)) return [];
    return savedVideo(person, item.id)?.row ?? [];
  }).slice(0, HOME_ROWS);
}

/** A list that could not be read becomes the saved videos that fit it, under one line saying why. */
function orSaved(rows: BrowseRow[], person: PersonRow, shared: boolean, match: { query?: string; channelId?: string }): BrowseRow[] {
  if (rows.length !== 1 || rows[0]!.type !== "notice") return rows;
  const saved = savedMatches(person, shared, match);
  return saved.length ? [...notice(OFFLINE_LINE), ...saved] : rows;
}

const SUGGEST_MIN = 2;
const suggestions = new Map<string, string[]>();

/** What YouTube suggests for the words typed so far. Adults only, and a word the person hid is not suggested. */
async function suggest(person: PersonRow, query: string): Promise<Array<{ key: string; label: string }>> {
  const typed = query.trim().toLowerCase().slice(0, 100);
  if (minor(person) || typed.length < SUGGEST_MIN) return [];
  const key = `${person.id}:${typed}`;
  let found = suggestions.get(key);
  if (!found) {
    try {
      const result = await getStackClient().youtubeSuggest?.({ query: typed, audience: "adult" });
      found = (result?.suggestions ?? []).filter((value): value is string => typeof value === "string" && !!value);
    } catch { return []; }
    keep(suggestions, key, found);
  }
  return found.filter((label) => !hiddenFor(person, { videoId: "", channelId: null, title: label, channelTitle: null })).slice(0, 8).map((label) => ({ key: label, label }));
}

const clock = (seconds: number) => durationLabel(seconds) || "0:00";

/** Where saved videos say these words: one row per spoken line, opening the video at that second. */
function moments(person: PersonRow, shared: boolean, query: string): unknown[] {
  const needle = query.trim().toLowerCase();
  if (needle.length < SUGGEST_MIN || audienceBand(person) === "child") return [];
  const found: unknown[] = [];
  for (const item of queryItems(person, "video")) {
    const external = item.external as { extractor?: string; id?: string; channel_id?: string | null; channel_name?: string | null } | null | undefined;
    if (external?.extractor !== "youtube" || !VIDEO_ID.test(external.id ?? "")) continue;
    const video: WebVideo = { videoId: external.id!, channelId: external.channel_id ?? null, title: item.title, channelTitle: external.channel_name ?? null };
    if (!filterWebVideos({ person, shared }, [video]).length || !personallyVisible(person, video)) continue;
    let lines: Array<{ start: number; text: string }>;
    try { lines = transcriptRowForItem(person, item.id)?.segments ?? []; } catch { continue; }
    for (const line of lines.filter((entry) => entry.text.toLowerCase().includes(needle)).slice(0, 3)) {
      const t = Math.floor(line.start);
      found.push({ id: `${external.id}:${t}`, video_id: external.id, t, title: item.title, meta: `${clock(t)} · ${line.text}`, thumbnail: thumbOf(external.id!) });
      if (found.length >= HOME_ROWS) return found;
    }
  }
  return found;
}

/** The home page's rotating banner: popular first, then recommended, then the newest from followed channels; only rows Watch later can take. */
async function billboard(person: PersonRow, shared: boolean): Promise<BrowseRow[]> {
  const rows: BrowseRow[] = [];
  for (const source of [() => discover(person, shared, "popular"), () => recommended(person, shared), () => subscriptions(person, true)]) {
    for (const row of await source()) {
      if (row.media_id && row.thumbnail && !rows.some((seen) => seen.id === row.id)) rows.push(row);
      if (rows.length === BILLBOARD_ROWS) return rows;
    }
  }
  return rows;
}

/** What is popular this week or today. Discovery: adults who allow it, one read when the person opens the page, and an empty row otherwise. */
// `explain` is the Video home: there a blank page left the reader with nothing to act on, so a failed or empty answer says so.
async function discover(person: PersonRow, shared: boolean, kind: "popular" | "trending", explain = false): Promise<BrowseRow[]> {
  if (minor(person) || !discoveryAllowed(person)) return [];
  const rows = await read(() => getStackClient().youtubeDiscover?.({ kind, audience: "adult" }), person, shared);
  if (!explain) return rows.filter((row) => row.type !== "notice");
  return rows.length ? rows : notice("YouTube sent no videos just now. Use search to find one.");
}

/** The rows of one browse scope. An off household switch, or a shared screen, gets nothing. */
const QUEUE_PAGES = 5;

/** A public playlist in order, up to a few pages, through the same gates as its own screen. */
async function playlistRows(person: PersonRow, list: string, deviceId?: string): Promise<Array<BrowseRow & { list?: string; cursor?: string }>> {
  const all: Array<BrowseRow & { list?: string; cursor?: string }> = [];
  if (!PLAYLIST_ID.test(list)) return all;
  let after: string | undefined;
  for (let page = 0; page < QUEUE_PAGES; page++) {
    const rows = await youtubeBrowseRows(person, { scope: "youtube-playlist", id: list, after }, deviceId) as Array<BrowseRow & { cursor?: string }>;
    all.push(...rows);
    after = rows[0]?.cursor;
    if (!after) break;
  }
  return all;
}

/** The video after this one in the playlist, or null at the end or outside it. */
export async function playlistNext(person: PersonRow, list: string, videoId: string, deviceId?: string): Promise<unknown | null> {
  const all = await playlistRows(person, list, deviceId);
  const at = all.findIndex((row) => row.id === videoId);
  return at < 0 ? null : all[at + 1] ?? null;
}

/** The one Shorts feed: YouTube's Shorts and the family's own short clips, turn about. A child, or a home without YouTube, gets the family's clips only.
 * Each row says where Like and Save go, because the two sources keep them differently (a home clip has one mark: its favorite). */
async function shortsFeed(person: PersonRow, params: DataParams): Promise<unknown[]> {
  // Loaded here: videoCreateApp registers with the app host, which loads this module.
  const { shortClipRows } = await import("@/lib/media/videoCreateApp");
  const home: Array<Record<string, unknown>> = (inFeed(person, "family") ? shortClipRows(person) : []).map((row) => ({ ...row, like_path: "actions/favorite", save_path: "actions/favorite" }));
  if (!youtubeEnabled() || !inFeed(person, "youtube") || noShorts(person) || minor(person)) return home;
  const shared = false;
  const who = audience(person);
  const requested = params.id ? knownVideos.get(params.id) : null;
  const page = await readPage((more) => getStackClient().youtubeSearch?.({ query: params.query?.trim() || "shorts", filter: "short", safe: webVideoSearchMode({ person, shared }), audience: who, ...more }), "shorts-feed", params.after, person, shared);
  const ordered = requested && filterWebVideos({ person, shared }, [requested]).length && personallyVisible(person, requested)
    ? [videoRow(requested.videoId, requested.title, requested.channelTitle ?? ""), ...page.filter((row) => row.id !== requested.videoId)] : page;
  const online: Array<Record<string, unknown>> = ordered.map((row) => ({ id: row.id, title: row.title, subtitle: row.author, src: `/api/youtube/video/${row.id}/play`, poster: row.thumbnail, duration_s: row.duration || "0", liked: false, autoplay: youtubeShortsAutoplay(person), like_path: `actions/youtube-keep/${row.id}`, save_path: `actions/youtube-keep/${row.id}` }));
  // The next page of YouTube Shorts is only YouTube's: the home clips came with the first one.
  if (params.after) return online;
  return Array.from({ length: Math.max(online.length, home.length) }, (_, i) => [online[i], home[i]]).flat().filter(Boolean);
}

export async function youtubeBrowseRows(person: PersonRow, params: DataParams, deviceId?: string): Promise<unknown[]> {
  const scope = params.scope ?? "";
  if (["youtube-search-title", "youtube-channel-header", "youtube-channel-saved"].includes(scope)) return await youtubeSearchChannelData(person, params, deviceId) as never;
  const shared = onSharedScreen(deviceId);
  if (scope === "youtube-shorts-feed" && !shared) return shortsFeed(person, params);
  if (!youtubeEnabled() || shared) return [];
  // VIDEO-SOURCES-01: the home page's own YouTube shelf follows the feed choice; YouTube's own pages do not.
  if (params.feed && (!inFeed(person, "youtube") || (params.source && params.source !== "all" && params.source !== "youtube"))) return [];
  const who = audience(person);
  let query = params.query?.trim() ?? "";
  if (scope === "youtube-search" || scope === "youtube-topics" || scope === "youtube-shorts") {
    const asked = FILTERS.find((f) => f === params.filter) ?? "all";
    const filter = scope === "youtube-shorts" ? "short" : asked;
    // "none" is the topic chips' resting value: nothing is asked until the person taps a topic.
    // The home page's Shorts row has no search: an adult who allows discovery gets the newest Shorts.
    if (!query && scope === "youtube-shorts" && !minor(person) && discoveryAllowed(person)) query = "shorts";
    if (!query || query === "none" || (filter === "short" && (noShorts(person) || minor(person)))) return [];
    if (scope === "youtube-search") {
      const pasted = pastedVideoId(query);
      if (pasted) {
        const known = knownVideos.get(pasted);
        const video: WebVideo = { videoId: pasted, channelId: null, title: known?.title ?? "Open this video", channelTitle: known?.channelTitle ?? null };
        if (!filterWebVideos({ person, shared }, [video]).length || !personallyVisible(person, video)) return [];
        return [{ ...videoRow(pasted, video.title, video.channelTitle ?? ""), url: `https://www.youtube.com/watch?v=${pasted}`, t: pastedStart(query) }];
      }
    }
    const safe = webVideoSearchMode({ person, shared });
    const rows = await readPage((more) => sharedSearchCall(person, `search:${filter}:${safe}:${query}:${more.continuation ?? ""}`, () => getStackClient().youtubeSearch?.({ query, filter, safe, audience: who, ...more })), `search:${filter}:${safe}:${query}`, params.after, person, shared);
    const group = ["video", "channel", "playlist"].includes(params.group ?? "") ? params.group : undefined;
    const answer = scope === "youtube-search" && !params.after ? orSaved(rows, person, shared, { query }) : rows;
    // The card hands `t` to the watch page; empty means "where I left off".
    const timed = (list: BrowseRow[]) => list.map((row) => ({ ...row, t: "" }));
    // Offline, the saved videos and the line over them stand in for the "Videos" group.
    if (group === "video" && answer !== rows) return timed(answer);
    return timed(group ? answer.filter((row) => row.type === group) : answer);
  }
  if (scope === "youtube-links") {
    return noShorts(person) || minor(person) ? [] : [{ id: "shorts", title: "Shorts", label: "Shorts", page: "youtube-shorts" }];
  }
  if (scope === "youtube-channel") {
    const id = params.id ?? "";
    const tab = TABS.find((t) => t === params.filter) ?? "videos";
    if (!CHANNEL_ID.test(id) || (tab === "shorts" && (noShorts(person) || minor(person)))) return [];
    let header: StackRow | undefined;
    const read = await readPage((more) => sharedChannelRead(person, id, tab, more.continuation).then((page) => { header = page?.header; return page; }), `channel:${id}:${tab}`, params.after, person, shared);
    const rows = tab === "videos" && !params.after ? orSaved(read, person, shared, { channelId: id }) : read;
    // A channel's own list often leaves the channel off each row: its cards still carry the name and picture.
    if (tab !== "videos" && tab !== "shorts") return rows;
    const name = text(header?.title);
    return rows.map((row) => (row.type === "video" && !row.author ? { ...row, author: name, meta: [name, row.meta].filter(Boolean).join(" · "), channel_avatar: artOf(id) } : row));
  }
  if (scope === "youtube-playlist") {
    const id = params.id ?? "";
    if (!PLAYLIST_ID.test(id)) return [];
    const page = await readPage((more) => getStackClient().youtubePlaylist?.({ id, audience: who, ...more }), `playlist:${id}`, params.after, person, shared);
    return page.map((row) => ({ ...row, list: id }));
  }
  if (scope === "youtube-queue") {
    const all = await playlistRows(person, params.list ?? "", deviceId);
    const at = all.findIndex((row) => row.id === params.id);
    return at < 0 ? [] : all.map((row, index) => ({ ...row, cursor: "", meta: `${index === at ? "Playing now, " : ""}${index + 1} of ${all.length}` }));
  }
  if (scope === "youtube-video" || scope === "youtube-comments" || scope === "youtube-comment-count") {
    const id = params.id ?? "";
    const known = knownWebVideo(id);
    if (!known || !filterWebVideos({ person, shared }, [known]).length) return [];
    if (scope === "youtube-video") return [{ ...videoRow(id, known.title, known.channelTitle ?? ""), url: `https://www.youtube.com/watch?v=${id}` }];
    if (minor(person) && layeredWebSetting("youtube.allow_comments", person) !== true) return [];
    try {
      const result = await readComments(person, id, who);
      if (!result) return scope === "youtube-comment-count" ? [] : notice(UNAVAILABLE);
      if (scope === "youtube-comment-count") {
        const said = Number(result.items[0]?.total_count ?? result.items[0]?.comments_count);
        const total = Number.isFinite(said) ? said : result.items.length;
        return total ? [{ id: "count", title: total === 1 ? "1 comment" : `${total} comments` }] : [];
      }
      return result.items.filter((row) => row.type === "comment" && typeof row.text === "string").map((row) => ({
        id: text(row.id), text: text(row.text), author: text(row.author),
        avatar: homeAddress(row.avatar ?? row.author_thumbnail ?? row.author_thumbnail_url) || authorPicture(person, row.channel_id), pinned: row.pinned === true || row.is_pinned === true,
        likes: Number.isFinite(Number(row.likes ?? row.like_count)) ? Number(row.likes ?? row.like_count) : 0,
        reply_count: Number.isFinite(Number(row.reply_count ?? row.replies_count ?? row.replies)) ? Number(row.reply_count ?? row.replies_count ?? row.replies) : 0,
        total_count: Number.isFinite(Number(row.total_count ?? row.comments_count)) ? Number(row.total_count ?? row.comments_count) : result.items.length,
        meta: commentMeta(row),
      })).sort((a, b) => Number(b.pinned) - Number(a.pinned));
    } catch {
      return scope === "youtube-comment-count" ? [] : notice(UNAVAILABLE);
    }
  }
  if (scope === "youtube-popular" || scope === "youtube-trending") return discover(person, shared, scope === "youtube-popular" ? "popular" : "trending", Boolean(params.feed));
  if (scope === "youtube-suggest") return suggest(person, query);
  if (scope === "youtube-billboard") return billboard(person, shared);
  if (scope === "youtube-moments") return moments(person, shared, query);
  if (scope === "youtube-continue") return continueWatching(person);
  if (scope === "youtube-subscriptions") return subscriptions(person);
  if (scope === "youtube-latest") return subscriptions(person, true);
  if (scope === "youtube-saved") {
    return queryItems(person, "video").filter((item) => item.external?.extractor === "youtube" && item.playable === "original")
      .flatMap((item) => savedVideo(person, item.id)?.row ?? []);
  }
  if (scope === "youtube-rail") return channelRail(person);
  if (scope === "youtube-recommended") return recommended(person, shared);
  return [];
}
