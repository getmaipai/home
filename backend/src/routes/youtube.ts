// YT-RELAY-01 / YT-WATCH-01 / YT-HLS-01 / YT-HEVC-01 / YT-SKIP-01.
// All Stack access is through this small, replaceable fetch seam. Signed links are capabilities bound to a person, device, video,
// session, and expiry; each read re-enters webVideoGuard before resolving the capability.
import { channelSpeedKey, storyboardOf, storyboardVtt, thumbnailLevel, type Storyboard } from "@/lib/media/youtubeStoryboard";
import { readableItem } from "@/lib/media/access";
import { listFollows } from "@/lib/media/youtubeSaved";
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { and, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import { type Context, Hono } from "hono";
import { db } from "@/db";
import { mediaItems, mediaSources, people, videoAccountOutbox, videoAccountSync } from "@/db/schema";
import { collectionIds, mediaAppData } from "@/lib/media/appHost";
import { TranscriptError, transcriptRowForItem } from "@/lib/transcripts/store";
import { getHouseholdSettingValue } from "@/lib/settings";
import { createStackHttp } from "@/lib/stack/http";
import { requireAuth } from "@/middleware/auth";
import { audienceBand, isAdultBand } from "@/lib/audience";
import {
  correctedStamp,
  getProgress,
  writeProgress,
} from "@/lib/media/progress";
import {
  filterWebVideos,
  signedWebVideoGuard,
  type WebVideo,
  type WebVideoEnv,
  webWatchEntry,
  webVideoGuard,
  watchFlags,
} from "@/lib/media/webWatch";
import { meterYoutubeBody } from "@/lib/media/byteMeter";
import { addStreamSeconds } from "@/lib/media/watchTime";
import { resolveLayeredScalar } from "@/lib/layeredScalar";
import { getRegistryKey } from "@/lib/settingsRegistry";
import { passForPerson } from "@/lib/filter/pass";
import { getStamps } from "@/lib/filter/stamps";
import type { PersonRow } from "@/types";
import { webVideoLookup } from "@/lib/media/youtubeLookup";
import { knownAltered, rememberAltered } from "@/lib/media/webWatch";
import { allowedTrack, rewriteHevc, rewriteMasterPlaylist, rewriteMediaPlaylist, trackOfSegment } from "@/lib/media/youtubePlaylists";
import { knownYouTubeMusic } from "@/lib/media/youtubeMusic";
import { parseDescriptionChapters, rewrittenVideoTitles, videoChapters, youtubeSkipRanges, noSkipChannels, transcriptFor } from "@/lib/media/youtubeExtras";
import { fillerSegments, rememberPaidPromotion, rememberSegments } from "@/lib/media/insights/index";
import { getStackClient } from "@/lib/stackEngine";
import { knownSubscribers, knownVideoFacts, knownWebVideo, markShownChannel, ownAutoplayOff, setYouTubeChoice, youtubeChoice } from "@/lib/media/youtubeBrowse";
import { queryItems } from "@/lib/media/appHost";
import { playedFromUpNext, upNextIds } from "@/lib/media/upNextQueue";

type Track = {
  id: string;
  kind: "video" | "audio" | "muxed" | "subtitle";
  mime: string;
  codecs: string;
  height?: number;
  bitrate?: number;
  default?: boolean;
  /** The uploader's own audio, as opposed to an automatic dub. */
  original?: boolean;
  bytes: number;
  language?: string;
  translated_from?: string;
  label?: string;
  subtitle?: boolean;
  format?: string;
};
type Session = {
  session: string;
  expires_at: string;
  duration?: number;
  paid_promotion?: boolean;
  tracks: Track[];
};
const stack = createStackHttp({
  makeError: (status, code, message) => Object.assign(new Error(message), { status, code }),
  noStackMessage:
    "YouTube playback is unavailable. Set up the engine in Settings, then try again.",
  unreachableMessage:
    "The engine is not answering. Check that it is running, then try again.",
  timeoutMs: 60_000,
});
export const __setYouTubeFetchForTests = stack.__setFetchForTests;
let key = randomBytes(32);
export function __resetYouTubeRelayForTests() {
  key = randomBytes(32);
  stack.__setFetchForTests(null);
  sessions.clear();
  hevcOwners.clear();
  watchDataCache.clear();
  watchDataInflight.clear();
  watchFailures.clear();
  chapterJobs.clear();
  fillerJobs.clear();
  chapterResults.clear();
}
/** When the engine will release each person's stream: it holds it as long as the ads before the video last. */
const startTimes = new Map<string, number>();
/** How long to wait for the engine's answer on a held stream: its longest hold is a minute. */
const HELD_STREAM_TIMEOUT_MS = 90_000;
const sessions = new Map<
  string,
  {
    music?: boolean;
    /** A live stream: each part counts its listed seconds. */
    live?: boolean;
    seconds: Map<string, number>;
    video: string;
    storyboard?: Promise<Storyboard | null>;
    stackSession: string;
    exp: number;
    person: string;
    device: string | null;
    tracks: Track[];
    height: number;
    duration: number | null;
    /** Seconds pulled per stream kind, and how much of that has been counted: picture plus sound is one viewing. */
    pulled: { video: number; audio: number; counted: number };
  }
>();
const hevcOwners = new Map<
  string,
  { person: string; video: string; stackId: string; exp: number; seconds: Map<string, number> }
>();
type WatchFailure = { status: number; code: string; error: string; starts_at?: string };
const watchDataCache = new Map<string, { until: number; value: Record<string, unknown>; related?: Array<Record<string, unknown>> }>();
const watchDataInflight = new Map<string, Promise<Record<string, unknown> | null>>();
const watchFailures = new Map<string, { until: number; failure: WatchFailure }>();

function scrubYoutubeLog(value: string): string {
  return value.replace(/https?:\/\/\S+/gi, "<url>").replace(/\b(token|authorization|cookie|key|secret)\s*[:=]\s*(?:Bearer\s+)?[^\s,;]+/gi, "$1=<url>").slice(0, 300);
}
function logYoutubeFailure(status: number, code: string, error: string, videoId?: string, personId?: string) {
  let safe = scrubYoutubeLog(error);
  for (const secret of [videoId, personId]) if (secret) safe = safe.split(secret).join("<id>");
  console.warn(`[youtube] play failed: status=${status} code=${code} ${safe}`.slice(0, 300));
}
function watchProblem(failure: WatchFailure): string {
  if (["not_found", "not_saved", "blocked"].includes(failure.code)) return "It is not saved or followed in Home. Choose a video from From YouTube.";
  if (failure.code === "refused") return "YouTube did not give a stream this hub can play. Try another video, or try again after an update.";
  if (["service_stopped", "service_cap"].includes(failure.code)) return failure.error || "YouTube is resting this route. Try again later.";
  if (["bot_check", "sign_in"].includes(failure.code)) return "YouTube asked this hub to stop for a while. Try again later.";
  if (failure.code === "age") return "YouTube marked this video as age restricted; choose another video.";
  if (failure.code === "geo") return "This video is not available in this region; choose another video.";
  if (failure.code === "gone") return "This video has been removed; choose another video from From YouTube.";
  if (failure.code === "members") return "This video is for the channel's paying members; choose another video.";
  if (failure.code === "paid") return "This is a paid video, so it cannot be played here; choose another video.";
  if (failure.code === "upcoming") {
    const at = failure.starts_at ? new Date(failure.starts_at) : null;
    const zone = getHouseholdSettingValue("time.time_zone");
    const when = at && !Number.isNaN(at.getTime()) ? new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit", ...(typeof zone === "string" && zone ? { timeZone: zone } : {}) }).format(at) : "";
    return `This video has not started yet.${when ? ` It starts ${when}.` : ""} Come back then.`;
  }
  if (failure.code === "live") return "This live video cannot be played here yet; try again after it has ended.";
  if (failure.code === "no_stack" || failure.code === "unreachable") return "The engine is not answering. Check that it is running, then try again.";
  return "Playback could not start. Try again; if it keeps failing, an admin can find the reason in the Home log.";
}
export function youtubeWatchProblem(failure: WatchFailure | null): Array<{ id: string; title: string; text: string }> {
  return failure ? [{ id: "problem", title: "This video did not play", text: watchProblem(failure) }] : [];
}
export async function youtubeWatchProblemData(person: PersonRow, device: string | undefined, videoId: string, requestedHeight?: number, startOverride?: number, audio?: string) {
  let cacheKey = watchKey(person, device, videoId, requestedHeight, startOverride);
  let found = false;
  try { found = Boolean(await webWatchEntry(person, device, videoId, (id) => webVideoLookup(id) ?? knownWebVideo(id))); } catch { /* no item is visible */ }
  if (!found) return youtubeWatchProblem({ status: 404, code: "not_found", error: "" });
  if (audio) { saveAudioChoice(person, videoId, audio); cacheKey = watchKey(person, device, videoId, requestedHeight, startOverride); }
  // A play that just worked is not read again only to learn that nothing is wrong.
  if ((watchDataCache.get(cacheKey)?.until ?? 0) > Date.now()) return [];
  await youtubeWatchData(person, device, videoId, requestedHeight, startOverride, audio);
  const failure = watchFailures.get(cacheKey);
  return youtubeWatchProblem(failure && failure.until > Date.now() ? failure.failure : null);
}
/** A play and its failure are kept per person settings, so a changed skip or title choice is read again. */
function watchKey(person: PersonRow, device: string | undefined, videoId: string, height?: number, start?: number): string {
  const skips = ["ad", "sponsor", "bumper", "selfpromo", "intro", "outro", "recap", "filler", "interaction", "preview", "music_offtopic"].map((kind) => youtubeChoice(person.id, `youtube.skip.${kind}`, "skip")).join(",");
  return `${person.id}|${device ?? ""}|${videoId}|${height ?? ""}|${start ?? ""}|${savedAudioChoice(person, videoId)}|${skips}|${youtubeChoice(person.id, "youtube.titles.mode", "original")}|${noSkipChannels(person.id).join(",")}`;
}
const chapterJobs = new Map<string, Promise<void>>();
/** Filler runs in the background of the same open, so the first answer never waits for them either. */
const fillerJobs = new Map<string, Promise<void>>();
/** Made chapters kept for the next time this person opens the video: the first answer never waits for them. */
const chapterResults = new Map<string, Array<{ start_s: number; title: string }>>();
const SESSION_LIMIT = 500;
const HEVC_LIMIT = 200;
function pruneState(now = Date.now()) {
  for (const [id, session] of sessions) {
    if (session.exp <= now) sessions.delete(id);
  }
  for (const [id, owner] of hevcOwners) {
    if (owner.exp <= now) hevcOwners.delete(id);
  }
  while (sessions.size > SESSION_LIMIT) {
    sessions.delete(sessions.keys().next().value!);
  }
  while (hevcOwners.size > HEVC_LIMIT) {
    hevcOwners.delete(hevcOwners.keys().next().value!);
  }
}
const maxHeight = () => {
  const n = Number(getHouseholdSettingValue("youtube.max_height") ?? 1080);
  return [360, 480, 720, 1080, 1440, 2160].includes(n) ? n : 1080;
};
const mac = (s: string) =>
  createHmac("sha256", key).update(s).digest("base64url");
function signed(
  id: string,
  video: string,
  person: string,
  device: string | null,
  exp: number,
  kind: string,
  track = "",
) {
  const p = [id, video, person, device ?? "", exp, kind, track].join("|");
  return `${Buffer.from(p).toString("base64url")}.${mac(p)}`;
}
function verify(
  token: string,
  video: string,
  person: string,
  device: string | null,
  kind: string,
  track = "",
) {
  try {
    const [b, sig] = token.split(".");
    const p = Buffer.from(b!, "base64url").toString();
    const parts = p.split("|");
    const expected = mac(p);
    if (
      sig!.length !== expected.length ||
      !timingSafeEqual(Buffer.from(sig!), Buffer.from(expected))
    ) return null;
    pruneState();
    const [id, v, who, dev, expiry, k] = parts;
    const t = parts.slice(6).join("|");
    const exp = Number(expiry);
    const s = sessions.get(id!);
    if (
      v !== video || who !== person || dev !== (device ?? "") || k !== kind ||
      t !== track || !Number.isFinite(exp) || exp <= Date.now() || !s ||
      s.video !== video || s.person !== person || s.device !== device ||
      s.exp !== exp
    ) return null;
    return s;
  } catch {
    return null;
  }
}
type StackJson = Record<string, unknown>;
async function json(
  path: string,
  init?: RequestInit,
): Promise<{ res: Response; data: StackJson }> {
  const res = await stack.request(path, init);
  if (!res.ok && res.status === 429) {
    const body = await res.clone().json().catch(() => ({})) as { code?: string };
    if (["service_stopped", "service_cap"].includes(body.code ?? "")) void import("@/lib/youtubeExitNotice").then(({ checkYouTubeExitNotices }) => checkYouTubeExitNotices()).catch(() => undefined);
  }
  if (!res.ok) return { res, data: {} };
  const parsed: unknown = await res.json().catch(() => ({}));
  return {
    res,
    data: parsed && typeof parsed === "object" ? parsed as StackJson : {},
  };
}
const err = (c: Context<WebVideoEnv>, status: 404 | 403 = 404) =>
  c.json({
    error:
      "That video is not available. Choose a video Home has saved or followed, then try again.",
  }, status);
function parseStart(s: string | undefined): number | null {
  if (!s) return null;
  if (/^\d+(?:\.\d+)?$/.test(s)) return Number(s);
  const m = /^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s)?$/.exec(s);
  return m && (m[1] || m[2] || m[3])
    ? Number(m[1] ?? 0) * 3600 + Number(m[2] ?? 0) * 60 + Number(m[3] ?? 0)
    : null;
}
export const youtubeRelayRoutes = new Hono<WebVideoEnv>();
const gate = webVideoGuard((id) => webVideoLookup(id));
const audioLanguage = (track: Track): string => (track.language ?? "").split(".")[0] ?? "";
/** One choice per channel for each person; a video with no known channel keeps its own. */
const audioKey = (videoId: string) => {
  const video = webVideoLookup(videoId) ?? knownWebVideo(videoId);
  return `youtube.audio.${video?.channelId || video?.channelTitle || videoId}`;
};
const savedAudioChoice = (person: PersonRow, videoId: string): string => youtubeChoice<string>(person.id, audioKey(videoId), "");
const saveAudioChoice = (person: PersonRow, videoId: string, language: string) => {
  if (savedAudioChoice(person, videoId) !== language) setYouTubeChoice(person.id, audioKey(videoId), language);
};
export async function createYouTubePlaySession(person: PersonRow, device: string | undefined, videoId: string, requestedHeight?: number, startOverride?: number, music = false, audioChoice?: string) {
  if (getHouseholdSettingValue("youtube.enabled") !== true) return null;
  let res: Response;
  let data: StackJson;
  try { ({ res, data } = await json("/stack/v1/youtube/sessions", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ video: videoId, audience: isAdultBand(audienceBand(person)) ? "adult" : "child" }) })); }
  catch (cause) {
    const failure = cause as Error & { status?: number; code?: string };
    const status = typeof failure.status === "number" ? failure.status : 503;
    const code = failure.code ?? "unreachable";
    logYoutubeFailure(status, code, failure.message || "The engine is not answering.", videoId, person.id);
    throw Object.assign(failure instanceof Error ? failure : new Error("The engine is not answering."), { status, code });
  }
  if (!res.ok) {
    let body: StackJson = {};
    try { const parsed: unknown = await res.clone().json(); if (parsed && typeof parsed === "object") body = parsed as StackJson; } catch { /* status is enough */ }
    const code = typeof body.code === "string" ? body.code : `http_${res.status}`;
    const error = typeof body.error === "string" ? body.error : `Stack returned HTTP ${res.status}`;
    logYoutubeFailure(res.status, code, error, videoId, person.id);
    throw Object.assign(new Error(error), { status: res.status, code, ...(typeof body.starts_at === "string" ? { starts_at: body.starts_at } : {}) });
  }
  if (typeof data.session !== "string" || typeof data.expires_at !== "string") {
    const failure = { status: res.status, code: "invalid_response", error: "Stack returned an invalid YouTube session." };
    logYoutubeFailure(failure.status, failure.code, failure.error, videoId, person.id);
    throw Object.assign(new Error(failure.error), { status: failure.status, code: failure.code });
  }
  const startsIn = typeof data.starts_in_ms === "number" && data.starts_in_ms > 0 ? data.starts_in_ms : 0;
  if (startTimes.size >= 200) startTimes.delete(startTimes.keys().next().value!);
  startTimes.set(`${person.id}|${videoId}`, Date.now() + startsIn);
  const ceiling = maxHeight();
  const height = typeof requestedHeight === "number" && [360, 480, 720, 1080, 1440, 2160].includes(requestedHeight) ? Math.min(ceiling, requestedHeight) : ceiling;
  const incomingTracks: Track[] = Array.isArray(data.tracks) ? data.tracks as Track[] : [];
  const candidates = incomingTracks.filter((t) => t.kind !== "subtitle" && (t.kind !== "video" || !t.height || t.height <= height));
  const audio = candidates.filter((track) => track.kind === "audio");
  if (audioChoice && audio.some((track) => audioLanguage(track) === audioChoice)) saveAudioChoice(person, videoId, audioChoice);
  const wanted = savedAudioChoice(person, videoId);
  const inLanguage = wanted ? audio.filter((track) => audioLanguage(track) === wanted) : [];
  // The person's saved language, else the uploader's own audio: the default flag can be an automatic dub.
  const originalAudio = inLanguage.find((track) => track.original) ?? inLanguage[0] ?? audio.find((track) => track.original) ?? audio.find((track) => track.default) ?? audio[0];
  const languages = new Map(audio.filter((track) => audioLanguage(track)).map((track) => [audioLanguage(track), track.label || audioLanguage(track)]));
  const audioOptions = languages.size < 2 ? [] : [...languages].map(([id, label]) => ({ id, label })).sort((a, b) => a.label.localeCompare(b.label));
  // A song session holds sound only: it is opened under the Audio grant, never the Video one.
  const tracks = candidates.filter((track) => (track.kind !== "audio" || track.id === originalAudio?.id) && (!music || track.kind === "audio"));
  pruneState();
  const id = randomBytes(18).toString("base64url");
  const expiry = Math.min(Date.parse(data.expires_at), Date.now() + 3 * 3600000);
  if (!Number.isFinite(expiry) || expiry <= Date.now()) return null;
  const live = data.live === true;
  rememberPaidPromotion(`youtube:${videoId}`, data.paid_promotion === true);
  const s = { live, seconds: new Map<string, number>(), music, video: videoId, stackSession: data.session, exp: expiry, person: person.id, device: device ?? null, tracks, height, duration: typeof data.duration === "number" ? data.duration : null, pulled: { video: 0, audio: 0, counted: 0 } };
  sessions.set(id, s);
  const address = (kind: string, track = "") => `/api/youtube/video/${s.video}/signed/${encodeURIComponent(signed(id, s.video, person.id, device ?? null, expiry, kind, track))}`;
  const progressItem = db.select({ id: mediaItems.id }).from(mediaItems).where(and(eq(mediaItems.externalId, videoId), isNull(mediaItems.deletedAt))).get();
  const progress = progressItem ? getProgress(person.id, progressItem.id) : null;
  const captions = (music ? [] : incomingTracks).flatMap((track) => {
    if (track.kind !== "subtitle" && track.subtitle !== true) return [];
    const language = typeof track.language === "string" ? track.language : "";
    if (!/^[A-Za-z0-9_-]{1,32}$/.test(language)) return [];
    const format = track.format === "m3u8" ? "m3u8" : "vtt";
    return [{ src: address("subtitle", `${language}.${format}`), srclang: language, label: typeof track.label === "string" ? track.label : language, kind: "subtitles" as const }];
  });
  return { expires_at: new Date(expiry).toISOString(), duration: data.duration, start_seconds: live ? 0 : startOverride ?? (progress && "seconds" in progress.position ? progress.position.seconds : 0), tracks: tracks.map((t) => ({ ...t, url: address("track", t.id) })), captions, hls: address("master"), skips: address("skips"), thumbnails: music ? "" : address("storyboard"), session: id, live, audio_options: audioOptions, audio: originalAudio ? audioLanguage(originalAudio) : "" };
}
/** What this person pressed and what comes next. Never cached: a toggle must read back at once. */
/** Whether the person has this video in Liked, without reading anything from the service. */
export async function youtubeLiked(person: PersonRow, videoId: string): Promise<boolean> {
  return (await watchState(person, videoId, null)).liked;
}

async function watchState(person: PersonRow, videoId: string, channelId: string | null, channelTitle?: string | null) {
  const item = db.select({ id: mediaItems.id }).from(mediaItems).where(and(eq(mediaItems.externalId, videoId), isNull(mediaItems.deletedAt))).get();
  const listed = (kind: "liked" | "watch_later") => Boolean(item && collectionIds(person, kind).includes(item.id));
  const pushed = (on: string, off: string, remoteId: string) => db.select({ action: videoAccountOutbox.action }).from(videoAccountOutbox)
    .where(and(eq(videoAccountOutbox.personId, person.id), eq(videoAccountOutbox.remoteId, remoteId), inArray(videoAccountOutbox.action, [on, off]))).orderBy(desc(videoAccountOutbox.createdAt), desc(sql`rowid`)).limit(1).get()?.action;
  const synced = channelId ? db.select({ active: videoAccountSync.active }).from(videoAccountSync).where(and(eq(videoAccountSync.personId, person.id), eq(videoAccountSync.list, "subscriptions"), eq(videoAccountSync.remoteId, channelId))).get()?.active === true : false;
  const latest = channelId ? pushed("subscribe", "unsubscribe", channelId) : undefined;
  let transcript: Array<{ start_s: number; text: string }> = [];
  try {
    const record = item ? transcriptRowForItem(person, item.id) : null;
    transcript = record ? record.segments.map((segment) => ({ start_s: segment.start, text: segment.text })) : [];
  } catch (error) {
    if (!(error instanceof TranscriptError)) throw error;
  }
  const channel = channelId || channelTitle;
  const speed = channel ? youtubeChoice<number | null>(person.id, channelSpeedKey(channel), null) : null;
  return {
    ...(speed ? { playback_rate: speed } : {}),
    liked: listed("liked") || pushed("like", "unlike", videoId) === "like",
    watch_later: listed("watch_later"),
    subscribed: latest ? latest === "subscribe" : synced || Boolean(channelId && listFollows(person).some(({ row }) => row.kind === "channel" && row.url?.endsWith(`/channel/${channelId}`))),
    transcript,
    transcript_empty: "No transcript for this video yet.",
    ...(item ? { transcript_empty_action: "Transcribe", transcript_empty_mark: "youtube-transcribe" } : {}),
  };
}
/** The session id a verified token carries, so the cue addresses belong to the same play. */
const parsedSession = (token: string) => Buffer.from(token.split(".")[0]!, "base64url").toString().split("|")[0]!;
const autoplayFor = (person: PersonRow) => watchFlags({ person }).autoplay && !ownAutoplayOff(person.id);

/** The channel line under the player: its picture, subscriber count when a list said it, and the views and age. */
function channelCard(person: PersonRow, videoId: string, channelId: string | null) {
  if (channelId) markShownChannel(person.id, channelId);
  return {
    channel_id: channelId ?? "",
    channel_avatar: channelId ? `/api/media/channel-art/${channelId}` : "",
    subscribers: channelId ? knownSubscribers(channelId) : "",
    facts: knownVideoFacts(videoId),
  };
}

/** When the engine will release a held stream (the ads before it), or undefined when nothing is being held. */
export function youtubeStartsAt(person: PersonRow, videoId: string): number | undefined {
  const at = startTimes.get(`${person.id}|${videoId}`) ?? 0;
  return at > Date.now() ? at : undefined;
}

/** Whether this video is live for this person. The controls can load before the player, so this shares the watch read. */
export async function youtubeIsLive(person: PersonRow, device: string | undefined, videoId: string): Promise<boolean> {
  const data = await youtubeWatchData(person, device, videoId).catch(() => null);
  return (data as { live?: boolean } | null)?.live === true;
}
/** The first video the person queued that they may still watch. */
function queuedNext(person: PersonRow, current: string): { id: string; title: string; subtitle: string } | null {
  for (const entry of upNextIds("video", person.id)) {
    const id = entry.startsWith("yt:") ? entry.slice(3) : "";
    if (!id || id === current) continue;
    const video = webVideoLookup(id) ?? knownWebVideo(id);
    if (video && filterWebVideos({ person }, [video]).length) return { id, title: video.title, subtitle: video.channelTitle ?? "YouTube" };
  }
  return null;
}

export async function youtubeWatchData(person: PersonRow, device: string | undefined, videoId: string, requestedHeight?: number, startOverride?: number, audio?: string) {
  const judged = await webWatchEntry(person, device, videoId, (id) => webVideoLookup(id) ?? knownWebVideo(id));
  // A song opened as a video is known to the music side only: borrow its name and artist, after the same judgement.
  const song = judged && !judged.title ? knownYouTubeMusic(videoId) : null;
  const found = judged && song ? { ...judged, title: song.title, channelTitle: song.channelTitle } : judged;
  if (!found) return null;
  playedFromUpNext("video", person.id, `yt:${videoId}`);
  // Saved before the key is made, so the reads that follow share this play.
  if (audio) saveAudioChoice(person, videoId, audio);
  const cacheKey = watchKey(person, device, videoId, requestedHeight, startOverride);
  const pending = watchDataInflight.get(cacheKey);
  if (pending) return pending;
  const cached = watchDataCache.get(cacheKey);
  if (cached && cached.until > Date.now()) {
    // Asked once for this play, judged again on every read.
    const items = cached.related ?? [];
    const rows = items.length ? items.flatMap((row) => {
      const id = typeof row.id === "string" ? row.id : "", title = typeof row.title === "string" ? row.title : "";
      if (!/^[A-Za-z0-9_-]{11}$/.test(id) || !title) return [];
      return filterWebVideos({ person }, [{ videoId: id, channelId: typeof row.channel_id === "string" ? row.channel_id : null, title, channelTitle: typeof row.author === "string" ? row.author : null }]).map((safe) => ({ id: safe.videoId, title: safe.title, subtitle: safe.channelTitle ?? "YouTube" }));
    }) : [];
    const saved = (mediaAppData(person, "video", "library", { scope: "youtube-next", id: videoId }) as Array<{ id: string; title: string }> | null) ?? [];
    return { ...cached.value, ...channelCard(person, videoId, found.channelId ?? null), up_next: autoplayFor(person) ? queuedNext(person, videoId) ?? saved[0] ?? rows[0] ?? null : null, autoplay_next: autoplayFor(person), ...await watchState(person, videoId, found.channelId ?? null, found.channelTitle) };
  }
  const failed = watchFailures.get(cacheKey);
  if (failed && failed.until > Date.now()) return null;
  const work = buildYoutubeWatchData(person, device, videoId, requestedHeight, startOverride, cacheKey, found, audio);
  watchDataInflight.set(cacheKey, work);
  try { return await work; } finally { if (watchDataInflight.get(cacheKey) === work) watchDataInflight.delete(cacheKey); }
}

/** What a play session would say, for a saved file served by the media library's own gated route. */
function savedSession(item: ReturnType<typeof queryItems>[number], person: PersonRow, startOverride: number | undefined) {
  return { audio: undefined, audio_options: [], live: false, hls: `/api/media/items/${item.id}/content`, thumbnails: undefined, start_seconds: startOverride ?? secondsOf(getProgress(person.id, item.id)?.position), duration: item.duration_s ?? 0, captions: [], expires_at: new Date(Date.now() + 3 * 3_600_000).toISOString() };
}

const secondsOf = (position: { seconds?: number } | object | undefined): number => position && "seconds" in position && typeof position.seconds === "number" ? position.seconds : 0;

async function buildYoutubeWatchData(person: PersonRow, device: string | undefined, videoId: string, requestedHeight: number | undefined, startOverride: number | undefined, cacheKey: string, found: NonNullable<Awaited<ReturnType<typeof webWatchEntry>>>, audio?: string) {
  try {
  // The library is read only when some row holds this video at all.
  const savedItem = db.select({ id: mediaItems.id }).from(mediaItems).where(eq(mediaItems.externalId, videoId)).get()
    ? queryItems(person, "video").find((item) => item.external?.extractor === "youtube" && item.external.id === videoId) : undefined;
  // A copy saved on this hub plays from the hub: no play session, so no request leaves. Picking a quality or a language still streams.
  const local = savedItem?.location.file_id && savedItem.media_type?.startsWith("video/") && requestedHeight === undefined && !audio && getHouseholdSettingValue("youtube.enabled") === true ? savedItem : null;
  const created = local ? savedSession(local, person, startOverride) : await createYouTubePlaySession(person, device, videoId, requestedHeight, startOverride, false, audio);
  if (!created) return null;
  const asked = await askSponsorData(videoId, person).catch(() => null);
  rememberSegments(`youtube:${videoId}`, segmentsOf(asked?.data ?? {}));
  const skip_ranges = youtubeSkipRanges(person.id, segmentsOf(asked?.data ?? {}), found.channelId, isAdultBand(audienceBand(person)) ? "skip" : "off");
  const ceiling = maxHeight();
  const branding = asked?.data.branding && typeof asked.data.branding === "object" ? asked.data.branding as { title?: unknown } : null;
  const dearrowTitle = asked?.flags.dearrow && typeof branding?.title === "string" ? branding.title : null;
  const titles = await rewrittenVideoTitles({ person, video: found, description: found.description ?? undefined, dearrowTitle });
  const duration = typeof created.duration === "number" ? created.duration : 0;
  const parsedChapters = parseDescriptionChapters(found.description ?? "", duration);
  const chapterKey = `${person.id}|${videoId}`;
  const made = parsedChapters.length < 3 ? chapterResults.get(chapterKey) : undefined;
  // A clip under five minutes needs no made chapters, so no model work is spent on it.
  if (duration >= 300 && parsedChapters.length < 3 && !made && !chapterJobs.has(chapterKey)) {
    const job = new Promise<void>((resolve) => setTimeout(resolve, 0)).then(() => videoChapters({ person, video: found, description: found.description ?? "", duration })).then((result) => {
      const current = watchDataCache.get(cacheKey);
      if (!result.ai_made) return;
      const chapters = result.chapters.map((chapter) => ({ start_s: chapter.seconds, title: chapter.title }));
      if (chapterResults.size >= SESSION_LIMIT) chapterResults.delete(chapterResults.keys().next().value!);
      chapterResults.set(chapterKey, chapters);
      if (current) current.value = { ...current.value, chapters, chapters_ai_made: true };
    }).catch(() => undefined).finally(() => chapterJobs.delete(chapterKey));
    chapterJobs.set(chapterKey, job);
  }
  // Opted-in filler arrives in the background and merges into the cached skip ranges once the model answers.
  if (duration >= 300 && youtubeChoice<boolean>(person.id, "media.filler.ai", false) === true && !fillerJobs.has(chapterKey)) {
    const job = new Promise<void>((resolve) => setTimeout(resolve, 0)).then(async () => {
      const fetched = await transcriptFor(person, found);
      if (!fetched) return;
      const segments = await fillerSegments(person, { title: found.title, duration: fetched.duration, cues: fetched.cues });
      const current = watchDataCache.get(cacheKey);
      if (!current) return;
      const existing = Array.isArray(current.value.skip_ranges) ? current.value.skip_ranges as Array<{ id: string; kind: string; start_sec: number; end_sec: number }> : [];
      const seen = new Set(existing.map((range) => range.id));
      const extra = youtubeSkipRanges(person.id, segments, found.channelId, "skip").filter((range) => !seen.has(range.id));
      current.value = { ...current.value, skip_ranges: [...existing, ...extra] };
    }).catch(() => undefined).finally(() => fillerJobs.delete(chapterKey));
    fillerJobs.set(chapterKey, job);
  }
  const value = { audio: created.audio, audio_options: created.audio_options, live: created.live, id: videoId, media_id: savedItem?.id, save_id: savedItem?.id ?? `yt:${videoId}`, title: titles.title, original_title: titles.original, description: titles.description, title_rewritten: titles.rewritten, subtitle: found.channelTitle ?? "YouTube", src: created.hls, thumbnails: created.thumbnails, position_s: created.start_seconds, captions: (created as typeof created & { captions?: unknown[] }).captions ?? [], skip_ranges, expires_at: created.expires_at, media_type: local?.media_type ?? "application/vnd.apple.mpegurl", chapters: made ?? parsedChapters.map((chapter) => ({ start_s: chapter.seconds, title: chapter.title })), chapters_ai_made: made !== undefined, quality_heights: [360, 480, 720, 1080, 1440, 2160].filter((height) => height <= ceiling), quality_ceiling: ceiling, channel: found.channelTitle ?? "YouTube", height: Math.min(ceiling, requestedHeight ?? ceiling), quality_options: [360, 480, 720, 1080, 1440, 2160].filter((height) => height <= ceiling).map((height) => ({ label: `${height}p`, value: height })) };
  watchDataCache.set(cacheKey, { until: Date.now() + 30_000, value });
  watchFailures.delete(cacheKey);
  const related = await getStackClient().youtubeRelated?.({ video: videoId, audience: isAdultBand(audienceBand(person)) ? "adult" : "child" }).catch(() => undefined);
  if (typeof related?.altered === "boolean") rememberAltered(videoId, related.altered);
  const entry = watchDataCache.get(cacheKey);
  if (entry && Array.isArray(related?.items)) entry.related = related!.items as Array<Record<string, unknown>>;
  const relatedRows = Array.isArray(related?.items) ? related!.items.flatMap((row) => {
    const id = typeof row.id === "string" ? row.id : "";
    const title = typeof row.title === "string" ? row.title : "";
    if (!/^[A-Za-z0-9_-]{11}$/.test(id) || !title) return [];
    const video = { videoId: id, channelId: typeof row.channel_id === "string" ? row.channel_id : null, title, channelTitle: typeof row.author === "string" ? row.author : null };
    return filterWebVideos({ person }, [video]).map((safe) => ({ id: safe.videoId, title: safe.title, subtitle: safe.channelTitle ?? "YouTube" }));
  }) : [];
  const savedNext = (mediaAppData(person, "video", "library", { scope: "youtube-next", id: videoId }) as Array<{ id: string; title: string; channel?: string }> | null) ?? [];
  const up_next = queuedNext(person, videoId) ?? [...savedNext, ...relatedRows.filter((row) => !savedNext.some((saved) => saved.id === row.id))][0] ?? null;
  return { ...value, ...alteredFacts(value, related?.altered === true || knownAltered(videoId) === true), ...channelCard(person, videoId, found.channelId ?? null), ...await watchState(person, videoId, found.channelId ?? null, found.channelTitle), up_next: autoplayFor(person) ? up_next ?? relatedRows[0] ?? null : null, autoplay_next: autoplayFor(person) };
  } catch (cause) {
    const error = cause as Error & { status?: number; code?: string; starts_at?: string };
    const failure = { status: error.status ?? 503, code: error.code ?? "unreachable", error: error.message || "The engine is not answering.", ...(error.starts_at ? { starts_at: error.starts_at } : {}) };
    watchFailures.set(cacheKey, { until: Date.now() + 30_000, failure });
    return null;
  }
}
youtubeRelayRoutes.post(
  "/video/:videoId/play",
  requireAuth,
  gate,
  async (c) => {
    const person = c.get("person");
    const device = c.get("deviceId") as string | undefined;
    const requested = await c.req.json<{ height?: number; audio?: string }>().catch(() => ({ height: undefined, audio: undefined }));
    const startRaw = c.req.query("t");
    const startOverride = parseStart(startRaw);
    // The reason is already logged; this route keeps its one plain sentence, except a limiter refusal, which says which route and until when.
    let refusal: string | null = null;
    const created = await createYouTubePlaySession(person, device, c.req.param("videoId"), requested.height, startOverride ?? undefined, false, typeof requested.audio === "string" ? requested.audio : undefined).catch((error: Error & { code?: string; starts_at?: string }) => {
      if (error.code === "service_stopped" || error.code === "service_cap") refusal = error.message;
      if (["members", "paid", "upcoming"].includes(error.code ?? "")) return { refused: watchProblem({ status: 422, code: error.code!, error: error.message, starts_at: error.starts_at }) };
      return null;
    });
    if (refusal) return c.json({ error: refusal }, 429);
    if (created && "refused" in created) return c.json({ error: created.refused }, 422);
    if (!created) {
      return c.json({
        error:
          "The engine could not start playback. Check the engine and try again.",
      }, 503);
    }
    const found = webVideoLookup(c.req.param("videoId"));
    // Up next comes from the folder this person can read the playing video in, and only titles they may read themselves.
    const sourceId = db.select().from(mediaItems).where(eq(mediaItems.externalId, c.req.param("videoId"))).all()
      .find((row) => readableItem(person, row.id))?.sourceId;
    const related = found && sourceId
      ? db.select().from(mediaItems).where(and(eq(mediaItems.sourceId, sourceId), isNull(mediaItems.deletedAt))).all()
        .filter((row) => readableItem(person, row.id))
      : [];
    const contextItems = related.map((row) => {
      const own = webVideoLookup(row.externalId ?? "");
      return {
        videoId: row.externalId ?? "",
        channelId: own?.channelId ?? null,
        title: row.title,
        channelTitle: own?.channelTitle ?? null,
        description: row.description,
        rating: getStamps("media_item", [row.id]).get(row.id) ?? null,
      };
    }).filter((row) => row.videoId);
    const upNext = filterWebVideos({ person }, contextItems).filter((row) =>
      row.videoId !== c.req.param("videoId")
    ).slice(0, 20);
    return c.json({
      ...created,
      context: found?.channelTitle ? { channel: found.channelTitle } : null,
      up_next: upNext,
    }, 201);
  },
);

youtubeRelayRoutes.post(
  "/video/:videoId/progress",
  requireAuth,
  gate,
  async (c) => {
    const person = c.get("person");
    const progressItem = db.select({ id: mediaItems.id }).from(mediaItems)
      .where(
        and(
          eq(mediaItems.externalId, c.req.param("videoId")),
          isNull(mediaItems.deletedAt),
        ),
      ).get();
    if (!progressItem) {
      return c.json({
        error:
          "Save this video in the Home library before saving a watch position.",
      }, 404);
    }
    const body = await c.req.json<
      {
        position_s?: number;
        duration_s?: number | null;
        playing?: boolean;
        seeking?: boolean;
      }
    >().catch(() => ({
      position_s: undefined,
      duration_s: undefined,
      playing: undefined,
      seeking: undefined,
    }));
    if (
      typeof body.position_s !== "number" ||
      !Number.isFinite(body.position_s) || body.position_s < 0
    ) {
      return c.json({
        error:
          "The watch position is not valid. Send a non-negative number of seconds, then try again.",
      }, 400);
    }
    const outcome = writeProgress(person, {
      id: progressItem.id,
      kind: "video",
    }, {
      position: { seconds: body.position_s },
      duration_s: body.duration_s ?? null,
      playing: body.playing,
      seeking: body.seeking,
      device_id: c.get("deviceId") ?? null,
      stamp: correctedStamp({ serverNow: new Date() }),
    }, { immediate: true, meterKey: c.get("sessionId") });
    if (!outcome.ok) {
      return c.json({
        error:
          "The watch position could not be saved. Try again from this person’s own device.",
      }, 403);
    }
    return c.json({
      position_s: body.position_s,
      completed: outcome.progress.completed,
    });
  },
);

youtubeRelayRoutes.post(
  "/video/:videoId/hevc",
  requireAuth,
  gate,
  async (c) => {
    const person = c.get("person");
    const device = c.get("deviceId") as string | undefined;
    const height = maxHeight();
    if (height < 1440) {
      return c.json({
        error:
          "High quality playback is turned off. Ask an admin to raise the YouTube picture quality setting.",
      }, 403);
    }
    const found = [...sessions.entries()].find(([, s]) =>
      !s.music && s.video === c.req.param("videoId") && s.person === person.id &&
      s.device === (device ?? null)
    );
    if (!found) return err(c);
    const [localId, s] = found;
    const caller = mac(`hevc|${person.id}`);
    const wanted = Math.min(height, 2160) as 1440 | 2160;
    const { res, data } = await json(
      `/stack/v1/youtube/sessions/${encodeURIComponent(s.stackSession)}/hevc`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ caller, height: wanted }),
      },
    );
    if (!res.ok) {
      const failure: unknown = await res.clone().json().catch(() => ({}));
      const code = failure && typeof failure === "object"
        ? (failure as { code?: unknown }).code
        : undefined;
      if (code === "no_hevc") {
        return c.json({
          error:
            "High quality playback is unavailable. Continue in regular picture quality.",
        }, 404);
      }
      if (code === "busy") {
        return c.json({
          error:
            "High quality playback is busy. Close another high quality video and try again.",
        }, 429);
      }
      return c.json({
        error: "High quality playback could not start. Try again later.",
      }, 503);
    }
    pruneState();
    if (
      typeof data.id !== "string" || typeof data.height !== "number" ||
      typeof data.duration !== "number"
    ) {
      return c.json({
        error:
          "The engine returned an incomplete high quality session. Try regular picture quality.",
      }, 502);
    }
    hevcOwners.set(data.id, {
      person: person.id,
      video: s.video,
      stackId: data.id,
      exp: s.exp,
      seconds: new Map(),
    });
    while (hevcOwners.size > HEVC_LIMIT) {
      hevcOwners.delete(
        hevcOwners.keys().next().value!,
      );
    }
    const exp = s.exp;
    const url = (file: string) =>
      `/api/youtube/video/${s.video}/signed/${
        encodeURIComponent(
          signed(
            localId,
            s.video,
            person.id,
            device ?? null,
            exp,
            "hevc",
            `${data.id}|${file}`,
          ),
        )
      }`;
    return c.json({
      height: data.height,
      duration: data.duration,
      playlist: url("index.m3u8"),
      stop: `/api/youtube/video/${s.video}/hevc/${encodeURIComponent(data.id)}`,
    }, 201);
  },
);
youtubeRelayRoutes.delete(
  "/video/:videoId/hevc/:id",
  requireAuth,
  gate,
  async (c) => {
    const person = c.get("person");
    const row = hevcOwners.get(c.req.param("id"));
    if (
      !row || row.person !== person.id || row.video !== c.req.param("videoId")
    ) return err(c);
    const { res } = await json(
      `/stack/v1/youtube/hevc/${encodeURIComponent(row.stackId)}`,
      { method: "DELETE" },
    );
    hevcOwners.delete(c.req.param("id"));
    return c.json({ ok: res.ok });
  },
);

// The session behind an address says which use it was issued for (never the video id); that use's grant and record are checked.
const signedGate = signedWebVideoGuard(
  { video: (id) => webVideoLookup(id), audio: (id) => webVideoLookup(id) ?? knownYouTubeMusic(id) },
  async (token, video) => {
    let payload: string;
    try {
      payload = Buffer.from(token.split(".")[0]!, "base64url").toString();
    } catch {
      return null;
    }
    const parts = payload.split("|");
    const [id, signedVideo, personId, deviceRaw, , kind] = parts;
    const track = parts.slice(6).join("|");
    if (!id || signedVideo !== video || !personId || !kind) return null;
    const deviceId = deviceRaw || null;
    const session = verify(token, video, personId, deviceId, kind, track ?? "");
    if (!session) return null;
    const person = db.select().from(people).where(
      and(eq(people.id, personId), isNull(people.deletedAt), eq(people.enabled, true)),
    ).get();
    return person
      ? { person: person as import("@/types").PersonRow, deviceId, use: session.music ? "audio" : "video" }
      : null;
  },
);

youtubeRelayRoutes.get(
  "/video/:videoId/signed/:token",
  signedGate,
  async (c) => {
    const token = c.req.param("token");
    const person = c.get("person");
    const device = c.get("deviceId") as string | undefined;
    const raw = (() => {
      try {
        return Buffer.from(token.split(".")[0]!, "base64url").toString().split(
          "|",
        )[5] ?? "";
      } catch {
        return "";
      }
    })();
    const trackId = (() => {
      try {
        return Buffer.from(token.split(".")[0]!, "base64url").toString().split(
          "|",
        ).slice(6).join("|");
      } catch {
        return "";
      }
    })();
    const s = verify(
      token,
      c.req.param("videoId"),
      person.id,
      device ?? null,
      raw,
      trackId,
    );
    if (
      !s ||
      (s.music && raw !== "track") ||
      (raw === "track" && !allowedTrack(s, trackId))
    ) return err(c);
    if (raw === "track") {
      const connectTimeout = new AbortController();
      const timer = setTimeout(
        () => connectTimeout.abort(new Error("Upstream headers timed out")),
        HELD_STREAM_TIMEOUT_MS,
      );
      let res: Response;
      try {
        res = await stack.request(
          `/stack/v1/youtube/sessions/${
            encodeURIComponent(s.stackSession)
          }/tracks/${encodeURIComponent(trackId)}`,
          {
            method: "GET",
            headers: c.req.header("range")
              ? { range: c.req.header("range")! }
              : {},
            signal: AbortSignal.any([c.req.raw.signal, connectTimeout.signal]),
            timeoutMs: 2_147_000_000,
          },
        );
      } finally {
        clearTimeout(timer);
      }
      const track = s.tracks.find((t) => t.id === trackOfSegment(trackId))!;
      const upstream = new Response(res.body, {
        status: res.status,
        headers: {
          "content-type": res.headers.get("content-type") ??
            "application/octet-stream",
          ...(res.headers.get("content-range")
            ? { "content-range": res.headers.get("content-range")! }
            : {}),
          ...(res.headers.get("content-length")
            ? { "content-length": res.headers.get("content-length")! }
            : {}),
          "accept-ranges": "bytes",
        },
      });
      if (!res.ok) return upstream;
      // A live part has no file size, so its listed length is what counts against the day.
      if (s.live) { addStreamSeconds(person, s.seconds.get(trackId) ?? 5); return upstream; }
      return meterStream(upstream, person, s, track.kind === "audio" ? "audio" : "video", track.bytes, s.duration);
    }
    if (raw === "skips") return skipReply(c, s.video, person);
    if (raw === "storyboard" || raw === "sheet") {
      const gone = () => c.json({ error: "Seek previews are not available for this video. Play it without them." }, 404);
      s.storyboard ??= json("/stack/v1/youtube/storyboard", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ video: s.video, audience: isAdultBand(audienceBand(person)) ? "adult" : "child" }) })
        .then(({ res, data }) => res.ok ? storyboardOf(data) : null).catch(() => null);
      const board = await s.storyboard;
      if (!board) return gone();
      if (raw === "storyboard") {
        const level = thumbnailLevel(board.levels);
        const sheet = (n: number) => `/api/youtube/video/${s.video}/signed/${encodeURIComponent(signed(parsedSession(token), s.video, person.id, device ?? null, s.exp, "sheet", `${level}.${n}`))}`;
        return new Response(storyboardVtt(board.levels[level]!, sheet), { headers: { "content-type": "text/vtt; charset=utf-8", "cache-control": "private, max-age=600" } });
      }
      const [level, sheet] = trackId.split(".");
      if (!/^\d{1,3}$/.test(level ?? "") || !/^\d{1,4}$/.test(sheet ?? "")) return gone();
      const res = await stack.request(`/stack/v1/youtube/storyboard/${board.id}/${level}/${sheet}`, { signal: c.req.raw.signal }).catch(() => null);
      const type = res?.headers.get("content-type") ?? "";
      if (!res?.ok || !type.startsWith("image/")) return gone();
      return new Response(res.body, { headers: { "content-type": type, "cache-control": "private, max-age=600" } });
    }
    if (raw === "subtitle") {
      if (!/^[A-Za-z0-9_-]{1,32}\.(?:m3u8|vtt)$/.test(trackId)) return err(c);
      const upstreamPath = `/stack/v1/youtube/sessions/${
        encodeURIComponent(s.stackSession)
      }/subtitles/${encodeURIComponent(trackId)}`;
      const subtitle = await stack.request(upstreamPath, {
        method: "GET",
        signal: c.req.raw.signal,
      });
      if (!subtitle.ok) {
        return c.json({
          error:
            "The subtitle is unavailable. Choose another subtitle or continue without captions.",
        }, 404);
      }
      if (trackId.endsWith(".m3u8")) {
        const text = await subtitle.text();
        const rewritten = text.split(/\r?\n/).map((line) => {
          if (line.startsWith("#") || !line.trim()) return line;
          const file = line.trim().split("/").at(-1);
          return file && /^[A-Za-z0-9_-]{1,32}\.vtt$/.test(file)
            ? `/api/youtube/video/${s.video}/signed/${
              encodeURIComponent(
                signed(
                  sessionId(token),
                  s.video,
                  person.id,
                  device ?? null,
                  s.exp,
                  "subtitle",
                  file,
                ),
              )
            }`
            : "";
        }).join("\n");
        return c.text(rewritten, 200, {
          "content-type": "application/vnd.apple.mpegurl",
        });
      }
      return new Response(subtitle.body, {
        status: subtitle.status,
        headers: {
          "content-type": subtitle.headers.get("content-type") ?? "text/vtt",
          "cache-control": "no-store",
        },
      });
    }
    if (raw === "hevc") {
      const separator = trackId.indexOf("|");
      const renditionId = separator < 0 ? "" : trackId.slice(0, separator);
      const file = separator < 0 ? "" : trackId.slice(separator + 1);
      const owner = hevcOwners.get(renditionId);
      if (
        !owner || owner.person !== person.id || owner.video !== s.video ||
        !/^(?:index\.m3u8|init\.mp4|\d+\.m4s)$/.test(file)
      ) return err(c);
      const res = await stack.request(
        `/stack/v1/youtube/hevc/${encodeURIComponent(owner.stackId)}/${
          encodeURIComponent(file)
        }`,
        { method: "GET", signal: c.req.raw.signal, timeoutMs: HELD_STREAM_TIMEOUT_MS },
      );
      if (!res.ok) {
        return c.json({
          error:
            "The high quality playlist or segment is unavailable. Try regular picture quality.",
        }, 404);
      }
      let body: ReadableStream<Uint8Array> | string | null = res.body;
      if (file === "index.m3u8") {
        const text = await res.text();
        let length = 0;
        for (const line of text.split(/\r?\n/)) {
          if (line.startsWith("#EXTINF:")) length = Number.parseFloat(line.slice(8)) || 0;
          else if (line.trim() && !line.startsWith("#")) owner.seconds.set(line.trim().split("/").at(-1)!, length);
        }
        body = rewriteHevc(
          text,
          (nextFile) =>
            `/api/youtube/video/${s.video}/signed/${
              encodeURIComponent(
                signed(
                  sessionId(token),
                  s.video,
                  person.id,
                  device ?? null,
                  s.exp,
                  "hevc",
                  `${renditionId}|${nextFile}`,
                ),
              )
            }`,
        );
      }
      // Without a length the byte meter cannot turn this segment's seconds into a count, so read it to learn one.
      let bytes = Number(res.headers.get("content-length")) || null;
      if (!bytes && file.endsWith(".m4s")) {
        const whole = await res.arrayBuffer();
        bytes = whole.byteLength;
        body = new Response(whole).body;
      }
      const answer = new Response(body, {
        status: res.status,
        headers: {
          "content-type": res.headers.get("content-type") ??
            (file.endsWith(".m3u8")
              ? "application/vnd.apple.mpegurl"
              : "video/mp4"),
          "cache-control": "no-store",
        },
      });
      return file.endsWith(".m4s")
        ? meterStream(answer, person, s, "video", bytes, owner.seconds.get(file) ?? null)
        : answer;
    }
    if (raw === "master" || raw === "media") {
      const suffix = raw === "master"
        ? "hls.m3u8"
        : `hls/${encodeURIComponent(trackId)}.m3u8`;
      const res = await stack.request(
        `/stack/v1/youtube/sessions/${
          encodeURIComponent(s.stackSession)
        }/${suffix}`,
        { method: "GET", signal: c.req.raw.signal, timeoutMs: HELD_STREAM_TIMEOUT_MS },
      );
      if (!res.ok) {
        return c.json({
          error: "The playlist is unavailable. Try starting playback again.",
        }, 404);
      }
      const text = await res.text();
      const rewritten = raw === "master"
        ? rewriteMasterPlaylist(
          text,
          s,
          (kind, id) =>
            `/api/youtube/video/${s.video}/signed/${
              encodeURIComponent(
                signed(
                  sessionId(token),
                  s.video,
                  person.id,
                  device ?? null,
                  s.exp,
                  kind,
                  id,
                ),
              )
            }`,
        )
        : rewriteMediaPlaylist(
          text,
          s,
          (id) =>
            `/api/youtube/video/${s.video}/signed/${
              encodeURIComponent(
                signed(
                  sessionId(token),
                  s.video,
                  person.id,
                  device ?? null,
                  s.exp,
                  "track",
                  id,
                ),
              )
            }`,
          (id, seconds) => { if (s.live) s.seconds.set(id, seconds); },
        );
      return c.text(rewritten, 200, {
        "content-type": "application/vnd.apple.mpegurl",
      });
    }
    return err(c);
  },
);
/** The relay's bytes come off the same daily allowance as a saved file's (lib/media/byteMeter.ts). */
function meterStream(response: Response, person: PersonRow, session: { pulled: { video: number; audio: number; counted: number } }, kind: "video" | "audio", bytes: number | null, seconds: number | null): Response {
  return meterYoutubeBody(response, person, bytes, seconds, "GET", (more) => {
    const pulled = session.pulled;
    pulled[kind] += more;
    const total = Math.max(pulled.video, pulled.audio);
    addStreamSeconds(person, total - pulled.counted);
    pulled.counted = total;
  });
}
function sessionId(token: string) {
  return Buffer.from(token.split(".")[0]!, "base64url").toString().split(
    "|",
  )[0]!;
}
/** Asks the Stack only for the services this person has on; with all three off, nothing is sent. Null when it could not answer. */
async function askSponsorData(video: string, person: PersonRow) {
  const enabled = getHouseholdSettingValue("youtube.enabled") === true;
  const pass = passForPerson(person);
  const flag = (name: string) => {
    const def = getRegistryKey(`youtube.person_${name}`);
    const personOn = def
      ? resolveLayeredScalar(def, person.id, pass.band).value === true
      : false;
    return enabled && getHouseholdSettingValue(`youtube.${name}`) === true &&
      personOn;
  };
  const flags = {
    sponsorblock: flag("sponsorblock"),
    dearrow: flag("dearrow"),
    dislikes: flag("dislikes"),
  };
  if (!Object.values(flags).some(Boolean)) {
    return { flags, data: {} as StackJson };
  }
  const opaque_key = mac(`skip|${person.id}`);
  const { res, data } = await json("/stack/v1/youtube/skips", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ video, opaque_key, ...flags }),
  });
  if (!res.ok) {
    return null;
  }
  return { flags, data };
}
/** The label rides on the facts line under the title. */
function alteredFacts(value: object, altered: boolean): { facts_line?: string } {
  if (!altered) return {};
  const facts = (value as { facts_line?: unknown }).facts_line;
  return { facts_line: [typeof facts === "string" ? facts : "", "Altered or synthetic content"].filter(Boolean).join(" · ") };
}
/** Shares the watch page's person and household switches with YouTube Music playback. */
export async function youtubeMusicSkipRanges(video: string, person: PersonRow) {
  const asked = await askSponsorData(video, person);
  const ranges = youtubeSkipRanges(person.id, segmentsOf(asked?.data ?? {}), null, isAdultBand(audienceBand(person)) ? "skip" : "off");
  return ranges;
}
function segmentsOf(data: StackJson) {
  const rawSegments: unknown[] = Array.isArray(data.segments)
    ? data.segments
    : [];
  const segments = rawSegments.map((raw) => {
    const row = raw && typeof raw === "object"
      ? raw as {
        segment?: [number, number];
        category?: string;
        UUID?: string;
        id?: string;
        startSec?: number;
        endSec?: number;
      }
      : {};
    return {
      id: String(row.UUID ?? row.id ?? row.category ?? "skip"),
      startSec: row.segment?.[0] ?? row.startSec ?? 0,
      endSec: row.segment?.[1] ?? row.endSec ?? 0,
      label: row.category ?? "Skip",
      kind: row.category ?? "skip",
    };
  });
  return segments;
}
async function skipReply(
  c: Context<WebVideoEnv>,
  video: string,
  person: PersonRow,
) {
  const asked = await askSponsorData(video, person);
  if (!asked) return c.json({ error: "Skip information is unavailable. Try again later." }, 503);
  const { flags, data } = asked;
  const safe = segmentsOf(data);
  const rawBranding = data.branding && typeof data.branding === "object"
    ? data.branding as { title?: unknown }
    : null;
  const branding = typeof rawBranding?.title === "string" ? { title: rawBranding.title } : null;
  const lookup = webVideoLookup(video);
  const brandingAllowed = !branding?.title ||
    isAdultBand(audienceBand(person)) ||
    filterWebVideos({ person }, [{
        videoId: video,
        channelId: lookup?.channelId ?? null,
        title: branding.title,
        rating: lookup?.rating ?? null,
      }]).length > 0;
  return c.json({
    segments: safe,
    branding: brandingAllowed ? branding : null,
    dislikes: flags.dislikes ? data.dislikes ?? null : null,
    services: flags,
  });
}
