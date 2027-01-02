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
export const knownYouTubeMusic = (id: string): WebVideo | null => {
  const cached = records.get(id);
  if (cached) return cached;
  const item = db.select().from(mediaItems).where(and(eq(mediaItems.externalId, id), isNull(mediaItems.deletedAt))).all().find((row) => {
    return db.select({ provenance: mediaSources.provenance }).from(mediaSources).where(eq(mediaSources.id, row.sourceId)).get()?.provenance === "youtube-music";
  });
  if (!item) return null;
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
export function forgetYouTubeMusicForTests() { records.clear(); searches.clear(); streams.clear(); }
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
