import { and, eq, isNull } from "drizzle-orm";
import { db } from "@/db";
import { mediaItems, mediaSources } from "@/db/schema";
import { getHouseholdSettingValue } from "@/lib/settings";
import { getStackClient } from "@/lib/stackEngine";
import { filterWebVideos, onSharedScreen, type WebVideo } from "./webWatch";
import { audienceBand, isAdultBand } from "@/lib/audience";
import type { PersonRow } from "@/types";
import { nextHlc } from "@/lib/hlc";
import { getStamps } from "@/lib/filter/stamps";
import { newMediaItemId, newMediaSourceId } from "@/lib/id";
import { MediaItem, itemToRow } from "./model";
import { mediaAppAllowed } from "./appHost";

const ID = /^[A-Za-z0-9_-]{11}$/;
const oldStack = "The AI engine needs an update before Home can search YouTube Music. Update it in Settings, then try again.";
type Song = { id: string; title: string; artist?: string; album?: string; duration?: string; thumbnails?: unknown; explicit: boolean };
type Row = Omit<Song, "id"> & { id: string; thumbnail: string };
/** The Stack sends "m:ss" or "h:mm:ss". */
const seconds = (value?: string): number | null => (typeof value === "string" && /^\d+(:\d\d){0,2}$/.test(value) ? value.split(":").reduce((sum, part) => sum * 60 + Number(part), 0) : null);
const videoIdOf = (id: string) => (id.startsWith("ytm:") ? id.slice(4) : id);
const records = new Map<string, WebVideo>();
const searches = new Map<string, { query: string; rows: Row[] }>();
type RadioPage = { items: Song[]; continuation?: string };
const radioSessions = new Map<string, { seed: string; continuation?: string; seen: Set<string>; tailArtist: string; busy: boolean }>();
const junkPhrase = /\b(type ?beat|sound ?effects?|sound ?fx|sfx|foley|backing track|jam track|practice track|play[- ]?along|drumless|guitar backing|karaoke|made famous by|in the style of|originally performed|tribute to|cover band|lullaby version|white noise|brown noise|nature sounds?|rain sounds?|ocean sounds?|asmr|full album|mega ?mix|continuous mix|dj mix|mixtape mix|chart hits|best selling|top \d{2,}|\d+\s*hours?\b|ringtone|no copyright|royalty[- ]free|\bncs\b|\bbgm\b|\bplaylist\b)/i;
const generic = new Set("lofi beats chill chillhop hits jazz music sounds playlist mix study relax vibes instrumental lounge ambient cafe radio top best classic smooth focus sleep piano soft mood today collection anthems".split(" "));
function junkSong(song: Song) {
  const title = song.title?.trim() ?? "", artist = song.artist?.trim() ?? "";
  if (!title || junkPhrase.test(`${title} ${artist}`)) return true;
  const vibe = (s: string) => { const words = s.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean); return words.length >= 2 && words.every((word) => generic.has(word) || /^\d+$/.test(word) || word.length === 1); };
  return vibe(title) || vibe(artist);
}
function radioSessionKey(person: PersonRow, seed: string) { return `${person.id}:${seed}`; }
export async function youtubeMusicRadioPage(person: PersonRow, deviceId: string | undefined, seed: string, continuation?: string): Promise<{ items: Row[]; continuation?: string }> {
  if (getHouseholdSettingValue("youtube.enabled") !== true || onSharedScreen(deviceId) || !mediaAppAllowed(person, "audio")) return { items: [] };
  if (!ID.test(seed)) return { items: [] };
  const client = stack();
  if (!client?.youtubeMusicRadio) throw new Error(oldStack);
  const key = radioSessionKey(person, seed);
  let session = radioSessions.get(key);
  // No continuation means the station is being started (again): nothing has been heard yet.
  if (!session || continuation === undefined) {
    session = { seed, seen: new Set([seed]), tailArtist: "", busy: false };
    radioSessions.set(key, session);
  }
  if (session.busy) return { items: [] };
  session.busy = true;
  try {
    const reply: RadioPage = await client.youtubeMusicRadio({ video_id: seed, audience: band(person), ...(continuation ? { continuation } : {}) });
    const songs = (reply.items ?? []).filter((song) => ID.test(song.id) && !junkSong(song) && (band(person) === "adult" || !song.explicit));
    const fresh = songs.filter((song) => !session!.seen.has(song.id));
    fresh.forEach((song) => session!.seen.add(song.id));
    const reordered: Song[] = [];
    let prior = session.tailArtist.toLowerCase();
    for (const song of fresh) {
      const artist = song.artist?.toLowerCase() ?? "";
      if (artist && artist === prior) {
        const other = fresh.find((candidate) => candidate.artist?.toLowerCase() !== prior && !reordered.includes(candidate));
        if (other) { reordered.push(other); prior = other.artist?.toLowerCase() ?? ""; }
      }
      if (!reordered.includes(song)) { reordered.push(song); prior = artist; }
    }
    session.tailArtist = prior;
    session.continuation = reply.continuation;
    const cleaned = clean(reordered, person, false);
    return { items: cleaned, ...(reply.continuation ? { continuation: reply.continuation } : {}) };
  } finally { session.busy = false; }
}
export function saveYouTubeMusicStation(person: PersonRow, name: string, seed: string, deviceId?: string) {
  const known = knownYouTubeMusic(seed);
  if (!known || !name.trim() || getHouseholdSettingValue("youtube.enabled") !== true || onSharedScreen(deviceId) || !mediaAppAllowed(person, "audio") || !filterWebVideos({ person }, [known]).length) return null;
  const duplicate = db.select().from(mediaSources).where(and(eq(mediaSources.kind, "station"), eq(mediaSources.ownerPersonId, person.id), eq(mediaSources.provenance, "youtube-music-radio"), isNull(mediaSources.deletedAt))).all().find((row) => { try { return (JSON.parse(row.station ?? "{}") as { seed?: string }).seed === seed; } catch { return false; } });
  if (duplicate) return duplicate.id;
  const id = newMediaSourceId(), now = new Date().toISOString();
  db.insert(mediaSources).values({ id, kind: "station", scope: "person", ownerPersonId: person.id, label: name.trim().slice(0, 100), url: `https://music.youtube.com/watch?v=${seed}`, station: JSON.stringify({ live: true, seed, provenance: "youtube-music", title: known.title, artist: known.channelTitle ?? null }), createdAt: now, hlc: nextHlc(), provenance: "youtube-music-radio", visibleTo: JSON.stringify([person.id]) }).run();
  return id;
}
export function savedYouTubeMusicStations(person: PersonRow, deviceId?: string) {
  if (getHouseholdSettingValue("youtube.enabled") !== true || onSharedScreen(deviceId) || !mediaAppAllowed(person, "audio")) return [];
  return db.select().from(mediaSources).where(and(eq(mediaSources.kind, "station"), eq(mediaSources.ownerPersonId, person.id), eq(mediaSources.provenance, "youtube-music-radio"), isNull(mediaSources.deletedAt))).all().flatMap((row) => {
    let seed = ""; try { seed = (JSON.parse(row.station ?? "{}") as { seed?: string }).seed ?? ""; } catch { return []; }
    const known = knownYouTubeMusic(seed);
    if (!known || !filterWebVideos({ person }, [known]).length) return [];
    return [{ id: row.id, title: row.label, seed, thumbnail: `/api/plugins/audio/youtube-music/art/${seed}` }];
  });
}
export function removeYouTubeMusicStation(person: PersonRow, id: string) {
  const row = db.select().from(mediaSources).where(and(eq(mediaSources.id, id), eq(mediaSources.kind, "station"), eq(mediaSources.ownerPersonId, person.id), eq(mediaSources.provenance, "youtube-music-radio"), isNull(mediaSources.deletedAt))).get();
  if (!row) return false;
  db.update(mediaSources).set({ deletedAt: new Date().toISOString(), hlc: nextHlc() }).where(eq(mediaSources.id, id)).run(); return true;
}
/** A saved station remembers its seed song, so the station still plays after a restart. */
function stationSeed(id: string): WebVideo | null {
  for (const row of db.select().from(mediaSources).where(and(eq(mediaSources.kind, "station"), eq(mediaSources.provenance, "youtube-music-radio"), isNull(mediaSources.deletedAt))).all()) {
    try {
      const held = JSON.parse(row.station ?? "{}") as { seed?: string; title?: string; artist?: string | null };
      if (held.seed === id && held.title) return { videoId: id, channelId: null, title: held.title, channelTitle: held.artist ?? null, durationS: null, rating: null };
    } catch { /* a row that no longer parses names no song */ }
  }
  return null;
}

/** This person's saved YouTube Music songs, as shelf rows. */
export function savedYouTubeMusicSongs(person: PersonRow, deviceId?: string): Row[] {
  if (getHouseholdSettingValue("youtube.enabled") !== true || onSharedScreen(deviceId) || !mediaAppAllowed(person, "audio")) return [];
  return db.select().from(mediaItems).where(and(eq(mediaItems.provenance, "youtube-music"), isNull(mediaItems.deletedAt))).all().flatMap((item) => {
    const owner = db.select({ id: mediaSources.ownerPersonId }).from(mediaSources).where(eq(mediaSources.id, item.sourceId)).get()?.id;
    const video = owner === person.id && item.externalId ? knownYouTubeMusic(item.externalId) : null;
    if (!video || !filterWebVideos({ person }, [video]).length) return [];
    return [{ id: `ytm:${video.videoId}`, title: item.title, artist: item.subtitle ?? undefined, explicit: false, thumbnail: `/api/plugins/audio/youtube-music/art/${video.videoId}` }];
  });
}

export const knownYouTubeMusic = (id: string): WebVideo | null => {
  const cached = records.get(id);
  if (cached) return cached;
  const item = db.select().from(mediaItems).where(and(eq(mediaItems.externalId, id), isNull(mediaItems.deletedAt))).all().find((row) => {
    return db.select({ provenance: mediaSources.provenance }).from(mediaSources).where(eq(mediaSources.id, row.sourceId)).get()?.provenance === "youtube-music";
  });
  if (!item) return stationSeed(id);
  const known: WebVideo = { videoId: id, channelId: null, title: item.title, channelTitle: item.subtitle ?? null, durationS: item.durationS ?? null, rating: getStamps("media_item", [item.id]).get(item.id) ?? null };
  records.set(id, known);
  return known;
};
const band = (person: PersonRow): "adult" | "child" => isAdultBand(audienceBand(person)) ? "adult" : "child";
const stack = () => getStackClient();
const clean = (items: Song[], viewer: PersonRow, shared: boolean) => {
  const rows: WebVideo[] = [];
  const out: Row[] = [];
  const seen = new Set<string>();
  for (const item of items) {
    if (!item || !ID.test(item.id) || !item.title?.trim() || seen.has(item.id)) continue;
    seen.add(item.id);
    const video: WebVideo = { videoId: item.id, channelId: null, title: item.title, channelTitle: item.artist ?? null, durationS: seconds(item.duration) };
    rows.push(video);
    if (band(viewer) !== "adult" && item.explicit) continue;
    out.push({ ...item, id: `ytm:${item.id}`, thumbnail: `/api/plugins/audio/youtube-music/art/${item.id}` });
  }
  const allowedRows = filterWebVideos({ person: viewer, shared }, rows);
  const allowed = new Set(allowedRows.map((row) => row.videoId));
  for (const row of allowedRows) records.set(row.videoId, row);
  return out.filter((row) => allowed.has(videoIdOf(row.id)));
};
export async function searchYouTubeMusic(person: PersonRow, deviceId: string | undefined, query: string) {
  if (getHouseholdSettingValue("youtube.enabled") !== true || onSharedScreen(deviceId) || !mediaAppAllowed(person, "audio")) return [];
  const q = query.trim().slice(0, 120);
  if (!q) return [];
  const client = stack();
  if (!client?.youtubeMusicSearch) throw new Error(oldStack);
  try { const reply = await client.youtubeMusicSearch({ query: q, audience: band(person) }); const items = clean(reply.items ?? [], person, false); searches.set(person.id, { query: q, rows: items }); return items; }
  catch (error) { if ((error as { status?: number }).status === 404) throw new Error(oldStack); throw error; }
}
export function forgetYouTubeMusicForTests() { records.clear(); searches.clear(); streams.clear(); radioSessions.clear(); }
/** The last submitted search's rows, only for the same words, judged again on every read. */
export function youtubeMusicSearchRows(person: PersonRow, deviceId: string | undefined, query: string): Row[] {
  const held = searches.get(person.id);
  if (!held || held.query !== query.trim().slice(0, 120) || getHouseholdSettingValue("youtube.enabled") !== true || onSharedScreen(deviceId)) return [];
  return held.rows.filter((row) => { const known = knownYouTubeMusic(videoIdOf(row.id)); return !!known && filterWebVideos({ person }, [known]).length > 0; });
}

/** One relay session per person, screen and song, reused until shortly before it ends, so a player's range requests do not open new ones. */
const streams = new Map<string, { url: string; until: number }>();
export async function youtubeMusicStreamUrl(person: PersonRow, deviceId: string | undefined, id: string): Promise<string | null> {
  const key = `${person.id}|${deviceId ?? ""}|${id}`;
  const held = streams.get(key);
  if (held && held.until > Date.now()) return held.url;
  const { createYouTubePlaySession } = await import("@/routes/youtube");
  const session = await createYouTubePlaySession(person, deviceId, id).catch(() => null);
  const audio = session?.tracks.filter((track) => track.kind === "audio") ?? [];
  const url = (audio.find((track) => track.mime.startsWith("audio/mp4")) ?? audio[0])?.url;
  if (!session || !url) return null;
  if (streams.size >= 500) streams.delete(streams.keys().next().value!);
  streams.set(key, { url, until: Date.parse(session.expires_at) - 30_000 });
  return url;
}
export async function youtubeMusicArt(id: string, person: PersonRow, deviceId?: string) {
  const known = knownYouTubeMusic(id);
  if (!known || getHouseholdSettingValue("youtube.enabled") !== true || onSharedScreen(deviceId) || !mediaAppAllowed(person, "audio") || !filterWebVideos({ person }, [known]).length) return null;
  const client = stack();
  if (!client?.youtubeImage) return null;
  try { return await client.youtubeImage({ kind: "video", id }); } catch { return null; }
}
export function saveYouTubeMusic(person: PersonRow, rowId: string) {
  const id = videoIdOf(rowId);
  const known = knownYouTubeMusic(id);
  if (!known || getHouseholdSettingValue("youtube.enabled") !== true || !mediaAppAllowed(person, "audio") || !filterWebVideos({ person, shared: false }, [known]).length) return null;
  let source = db.select().from(mediaSources).where(and(eq(mediaSources.kind, "root"), eq(mediaSources.ownerPersonId, person.id), eq(mediaSources.provenance, "youtube-music"), isNull(mediaSources.deletedAt))).get();
  if (!source) {
    const now = new Date().toISOString();
    const sourceId = newMediaSourceId();
    db.insert(mediaSources).values({ id: sourceId, kind: "root", scope: "person", ownerPersonId: person.id, label: "YouTube Music", rootPath: "youtube-music", rootKinds: JSON.stringify(["track"]), paused: true, visibleTo: JSON.stringify([person.id]), createdAt: now, hlc: nextHlc(), provenance: "youtube-music" }).run();
    source = db.select().from(mediaSources).where(eq(mediaSources.id, sourceId)).get();
  }
  if (!source) return null;
  const existing = db.select().from(mediaItems).where(and(eq(mediaItems.sourceId, source.id), eq(mediaItems.externalId, id), isNull(mediaItems.deletedAt))).get();
  if (existing) return existing.id;
  const now = new Date().toISOString();
  const item = MediaItem.parse({ id: newMediaItemId(), kind: "track", title: known.title, subtitle: known.channelTitle ?? null, source_id: source.id, location: { url: `https://music.youtube.com/watch?v=${id}` }, media_type: "audio/mp4", duration_s: known.durationS ?? null, playable: "original", locator_kind: "none", external: { extractor: "youtube", id, url: `https://music.youtube.com/watch?v=${id}`, channel_id: null, channel_name: known.channelTitle ?? null, published_at: null }, advisory: { explicit: false, source: "platform" }, band_ok: "child", added_at: now, created_at: now, hlc: nextHlc(), provenance: "youtube-music" });
  db.insert(mediaItems).values(itemToRow(item)).run();
  return item.id;
}

/** Takes a search row's id (`ytm:<video id>`) or a library item id. */
export function removeYouTubeMusic(person: PersonRow, id: string): boolean {
  const which = id.startsWith("ytm:") ? eq(mediaItems.externalId, videoIdOf(id)) : eq(mediaItems.id, id);
  const row = db.select().from(mediaItems).where(and(which, eq(mediaItems.provenance, "youtube-music"), isNull(mediaItems.deletedAt))).all()
    .find((item) => db.select({ owner: mediaSources.ownerPersonId }).from(mediaSources).where(eq(mediaSources.id, item.sourceId)).get()?.owner === person.id);
  if (!row) return false;
  const source = db.select().from(mediaSources).where(eq(mediaSources.id, row.sourceId)).get();
  if (!source || source.provenance !== "youtube-music" || source.scope !== "person" || source.ownerPersonId !== person.id) return false;
  db.update(mediaItems).set({ deletedAt: new Date().toISOString(), hlc: nextHlc() }).where(eq(mediaItems.id, row.id)).run();
  return true;
}
