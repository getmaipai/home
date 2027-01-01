import { and, eq, isNull } from "drizzle-orm";
import { db } from "@/db";
import { mediaCollections, mediaItems, mediaSources, videoAccountOutbox, videoAccountSync, videoAccountSyncState } from "@/db/schema";
import { nextHlc } from "@/lib/hlc";
import { newMediaItemId, newMediaSourceId } from "@/lib/id";
import { forwardToStack, StackChoicesError } from "@/lib/stackChoicesForward";
import { getYouTubeAccessToken, markYouTubeAccountExpired, youtubeAccountStatus } from "@/lib/youtubeAccount";
import { resolveCollection, createCollection, deleteCollection, addItem, removeItemFrom } from "@/lib/media/collections";
import { filterWebVideos } from "@/lib/media/webWatch";
import type { PersonRow } from "@/types";

export const ACCOUNT_LISTS = ["subscriptions", "watch_later", "liked", "playlists"] as const;
export type AccountList = typeof ACCOUNT_LISTS[number] | "playlist";
export const PUSH_ACTIONS = ["subscribe", "unsubscribe", "like", "unlike", "watch_later_add", "watch_later_remove"] as const;
export type PushAction = typeof PUSH_ACTIONS[number];
type RemoteItem = { kind: string; id: string; title: string; channel_id?: string; channel_title?: string; duration_seconds?: number; set_video_id?: string };
type Page = { items: RemoteItem[]; continuation: string | null; complete: boolean };
// One background request at a time across the household (RULES.md V2): a sync or an outbox drain holds this.
let running = false;
const stamp = () => new Date().toISOString();

function fail(error: unknown): { error: string; code: string } {
  return error instanceof StackChoicesError ? { error: error.message, code: error.code } : { error: error instanceof Error ? error.message : "The account request failed.", code: "failed" };
}
/** A wall stop or a dead grant ends the whole run: nothing else is sent. */
function stops(error: unknown) { return error instanceof StackChoicesError && ["service_stopped", "service_cap", "expired"].includes(error.code); }
class Unlinked extends Error {}

async function listing(token: string, list: AccountList, playlistId?: string): Promise<{ items: RemoteItem[]; complete: boolean }> {
  let continuation: string | null = null;
  let complete = false;
  const items: RemoteItem[] = [];
  const seen = new Set<string>();
  for (let pages = 0; pages < 10_000; pages++) {
    const body = { access_token: token, list, ...(playlistId ? { playlist_id: playlistId } : {}), ...(continuation ? { continuation } : {}), background: true };
    const reply = (await forwardToStack("POST", "/stack/v1/youtube/account/list", body)).body as Page;
    if (!reply || !Array.isArray(reply.items) || typeof reply.complete !== "boolean" || (reply.continuation !== null && typeof reply.continuation !== "string")) return { items, complete: false };
    items.push(...reply.items.filter((item) => item && typeof item.id === "string" && typeof item.title === "string"));
    if (!reply.continuation) return { items, complete: reply.complete === true && items.length > 0 };
    if (seen.has(reply.continuation)) return { items, complete: false };
    seen.add(reply.continuation); continuation = reply.continuation;
  }
  return { items, complete: false };
}

type SyncRow = typeof videoAccountSync.$inferSelect;
const provenanceOf = (personId: string) => `youtube-account:${personId}`;
const channelUrl = (channelId: string) => `https://www.youtube.com/channel/${channelId}`;
const isVideo = (item: RemoteItem) => item.kind === "video" && /^[A-Za-z0-9_-]{11}$/.test(item.id);

const rowsOf = (personId: string, list: string) => db.select().from(videoAccountSync).where(and(eq(videoAccountSync.personId, personId), eq(videoAccountSync.list, list))).all();

function saveRow(personId: string, list: string, remoteId: string, item: RemoteItem, extra: Partial<Pick<SyncRow, "playlistId" | "mediaItemId" | "collectionId" | "added">> = {}) {
  const values = { personId, list, remoteId, title: item.title, channelId: item.channel_id ?? null, channelTitle: item.channel_title ?? null, durationSeconds: item.duration_seconds ?? null, setVideoId: item.set_video_id ?? null, active: true, updatedAt: stamp(), hlc: nextHlc(), ...extra };
  db.insert(videoAccountSync).values(values).onConflictDoUpdate({ target: [videoAccountSync.personId, videoAccountSync.list, videoAccountSync.remoteId], set: values }).run();
}

function tombstone(row: SyncRow) {
  db.update(videoAccountSync).set({ active: false, updatedAt: stamp(), hlc: nextHlc() }).where(and(eq(videoAccountSync.personId, row.personId), eq(videoAccountSync.list, row.list), eq(videoAccountSync.remoteId, row.remoteId))).run();
}

/** The one source every synced video hangs from. It has no address, so nothing can fetch from it. */
function accountSource(personId: string): string {
  const provenance = provenanceOf(personId);
  const found = db.select().from(mediaSources).where(and(eq(mediaSources.provenance, provenance), eq(mediaSources.kind, "link"), isNull(mediaSources.deletedAt))).get();
  if (found) return found.id;
  const id = newMediaSourceId();
  db.insert(mediaSources).values({ id, kind: "link", scope: "person", ownerPersonId: personId, label: "Account videos", rootKinds: JSON.stringify(["video"]), visibleTo: JSON.stringify([personId]), paused: true, createdAt: stamp(), hlc: nextHlc(), provenance }).run();
  return id;
}

function ensureMedia(personId: string, item: RemoteItem): string {
  const sourceId = accountSource(personId);
  const found = db.select().from(mediaItems).where(and(eq(mediaItems.sourceId, sourceId), eq(mediaItems.externalId, item.id))).get();
  if (found) return found.id;
  const id = newMediaItemId();
  const now = stamp();
  db.insert(mediaItems).values({ id, kind: "video", title: item.title.trim() || "Saved video", subtitle: item.channel_title ?? null, sourceId, mediaType: "video/web", playable: "unknown", locUrl: `https://www.youtube.com/watch?v=${item.id}`, locatorKind: "none", externalId: item.id, external: JSON.stringify({ extractor: "youtube", id: item.id, url: `https://www.youtube.com/watch?v=${item.id}`, channel_id: item.channel_id ?? null, channel_name: item.channel_title ?? null, published_at: null }), durationS: item.duration_seconds ?? null, bandOk: "adult", advisoryExplicit: false, advisorySource: "platform", addedAt: now, createdAt: now, hlc: nextHlc(), provenance: provenanceOf(personId) }).run();
  return id;
}

/** A subscription is a paused follow that saves nothing. A follow the person made themselves is never touched. */
function applySubscriptions(personId: string, items: RemoteItem[], complete: boolean) {
  const channels = items.filter((item) => item.kind === "channel");
  for (const item of channels) {
    saveRow(personId, "subscriptions", item.id, item);
    const url = channelUrl(item.id);
    const follow = db.select().from(mediaSources).where(and(eq(mediaSources.ownerPersonId, personId), eq(mediaSources.url, url), isNull(mediaSources.deletedAt))).get();
    if (follow) continue;
    db.insert(mediaSources).values({ id: newMediaSourceId(), kind: "channel", scope: "person", ownerPersonId: personId, label: item.title || "Channel", url, rootKinds: JSON.stringify(["video"]), visibleTo: JSON.stringify([personId]), auto: JSON.stringify({ save: "none", keep_latest: null, remove_watched: false, max_per_check: 1, quality_max_height: null }), paused: true, createdAt: stamp(), hlc: nextHlc(), provenance: provenanceOf(personId) }).run();
  }
  if (!complete) return;
  const present = new Set(channels.map((item) => item.id));
  for (const row of rowsOf(personId, "subscriptions").filter((r) => r.active && !present.has(r.remoteId))) {
    tombstone(row);
    db.update(mediaSources).set({ deletedAt: stamp(), hlc: nextHlc() }).where(and(eq(mediaSources.ownerPersonId, personId), eq(mediaSources.url, channelUrl(row.remoteId)), eq(mediaSources.provenance, provenanceOf(personId)), isNull(mediaSources.deletedAt))).run();
  }
}

/** Videos of one list into one collection. `added` records that sync put the entry there, so only those are ever taken out. */
function applyVideos(personId: string, list: AccountList, items: RemoteItem[], complete: boolean, collectionId: string, playlistId?: string) {
  const key = (videoId: string) => (playlistId ? `${playlistId}:${videoId}` : videoId);
  const known = new Map(rowsOf(personId, list).map((row) => [row.remoteId, row]));
  const videos = items.filter(isVideo);
  for (const item of videos) {
    const mediaItemId = ensureMedia(personId, item);
    const collection = resolveCollection(personId, collectionId);
    if (!collection) return; // the person removed this collection: leave it removed
    const there = collection.items.some((entry) => entry.media_id === mediaItemId);
    const prior = known.get(key(item.id));
    const added = there ? prior?.active === true && prior.added : true;
    if (!there) addItem(collection, mediaItemId);
    saveRow(personId, list, key(item.id), item, { mediaItemId, playlistId: playlistId ?? null, added });
  }
  if (!complete) return;
  const present = new Set(videos.map((item) => key(item.id)));
  for (const row of known.values()) {
    if (!row.active || present.has(row.remoteId) || (playlistId && row.playlistId !== playlistId)) continue;
    tombstone(row);
    const collection = row.added && row.mediaItemId ? resolveCollection(personId, collectionId) : null;
    if (collection) removeItemFrom(collection, row.mediaItemId!);
  }
}

function playlistCollection(personId: string, playlist: RemoteItem): string {
  const prior = rowsOf(personId, "playlists").find((row) => row.remoteId === playlist.id);
  const id = (prior?.active && prior.collectionId) || createCollection(personId, "playlist", playlist.title, "video").id;
  saveRow(personId, "playlists", playlist.id, playlist, { collectionId: id });
  return id;
}

function dropMissingPlaylists(personId: string, present: Set<string>) {
  for (const row of rowsOf(personId, "playlists").filter((r) => r.active && !present.has(r.remoteId))) {
    tombstone(row);
    for (const entry of rowsOf(personId, "playlist").filter((r) => r.playlistId === row.remoteId)) tombstone(entry);
    const collection = row.collectionId ? resolveCollection(personId, row.collectionId) : null;
    if (collection) deleteCollection(collection); // to the trash, so it can be brought back
  }
}

async function read(personId: string, token: string, list: AccountList, playlistId?: string) {
  const result = await listing(token, list, playlistId);
  if (!youtubeAccountStatus(personId).linked) throw new Unlinked();
  return result;
}

export async function syncYouTubeAccount(person: PersonRow): Promise<Record<string, unknown>> {
  if (running) return { status: "busy" };
  running = true;
  try {
    const token = await getYouTubeAccessToken(person.id);
    if (!token) return { status: "relink" };
    const completeness: Record<string, boolean> = {};
    const targets: { list: AccountList; playlist?: RemoteItem }[] = ACCOUNT_LISTS.map((list) => ({ list }));
    for (let i = 0; i < targets.length; i++) {
      const { list, playlist } = targets[i]!;
      const name = playlist ? `playlist:${playlist.id}` : list;
      try {
        const { items, complete } = await read(person.id, token, list, playlist?.id);
        if (list === "subscriptions") applySubscriptions(person.id, items, complete);
        else if (list === "playlists") {
          const playlists = items.filter((item) => item.kind === "playlist");
          for (const item of playlists) playlistCollection(person.id, item);
          if (complete) dropMissingPlaylists(person.id, new Set(playlists.map((item) => item.id)));
          targets.push(...playlists.map((item) => ({ list: "playlist" as const, playlist: item })));
        } else if (playlist) applyVideos(person.id, list, items, complete, playlistCollection(person.id, playlist), playlist.id);
        else applyVideos(person.id, list, items, complete, list);
        completeness[name] = complete;
        saveState(person.id, name, complete, null);
      } catch (error) {
        if (error instanceof Unlinked) return { status: "relink" };
        completeness[name] = false;
        saveState(person.id, name, false, fail(error).error);
        if (!stops(error)) continue;
        if (fail(error).code === "expired") await markYouTubeAccountExpired(person.id);
        return { status: "stopped", completeness, pushes: { stopped: true } };
      }
    }
    return { status: "complete", completeness, pushes: await drainOutbox(person.id, token) };
  } finally { running = false; }
}

function saveState(personId: string, list: string, complete: boolean, error: string | null) {
  const existing = db.select().from(videoAccountSyncState).where(and(eq(videoAccountSyncState.personId, personId), eq(videoAccountSyncState.list, list))).get();
  const values = { personId, list, complete, checkedAt: stamp(), error };
  if (existing) db.update(videoAccountSyncState).set(values).where(and(eq(videoAccountSyncState.personId, personId), eq(videoAccountSyncState.list, list))).run();
  else db.insert(videoAccountSyncState).values(values).run();
}

export function youtubeSyncStatus(person: PersonRow) {
  const completeness = db.select().from(videoAccountSyncState).where(eq(videoAccountSyncState.personId, person.id)).all();
  const pushes = db.select().from(videoAccountOutbox).where(eq(videoAccountOutbox.personId, person.id)).all();
  const videos = db.select().from(videoAccountSync).where(and(eq(videoAccountSync.personId, person.id), eq(videoAccountSync.active, true))).all().filter((row) => row.mediaItemId);
  const items = videos.map((row) => ({ videoId: row.remoteId.slice(row.remoteId.indexOf(":") + 1), channelId: row.channelId, title: row.title, channelTitle: row.channelTitle }));
  return { last_result: completeness.reduce((a, row) => Math.max(a, Date.parse(row.checkedAt ?? "") || 0), 0) || null, completeness, pushes: pushes.map(({ id, action, remoteId, status, error, createdAt, finishedAt }) => ({ id, action, id_remote: remoteId, status, error, created_at: createdAt, finished_at: finishedAt })), videos: filterWebVideos({ person }, items) };
}

export async function enqueueYouTubePush(person: PersonRow, action: PushAction, id: string): Promise<void> {
  db.insert(videoAccountOutbox).values({ id: crypto.randomUUID(), personId: person.id, action, remoteId: id, status: "pending", error: null, createdAt: stamp(), finishedAt: null }).run();
  if (running) return;
  running = true;
  try { const token = await getYouTubeAccessToken(person.id); if (token) await drainOutbox(person.id, token); }
  finally { running = false; }
}

/** A stopped push stays pending for the next run. Any other failure is kept as failed with its reason, never dropped. */
async function drainOutbox(personId: string, token: string) {
  const rows = db.select().from(videoAccountOutbox).where(and(eq(videoAccountOutbox.personId, personId), eq(videoAccountOutbox.status, "pending"))).all();
  for (const row of rows) {
    if (!youtubeAccountStatus(personId).linked) break;
    try {
      await forwardToStack("POST", "/stack/v1/youtube/account/push", { access_token: token, action: row.action, id: row.remoteId, background: true });
      db.update(videoAccountOutbox).set({ status: "sent", finishedAt: stamp(), error: null }).where(eq(videoAccountOutbox.id, row.id)).run();
    } catch (error) {
      const stopped = stops(error);
      db.update(videoAccountOutbox).set({ status: stopped ? "pending" : "failed", error: fail(error).error, finishedAt: stopped ? null : stamp() }).where(eq(videoAccountOutbox.id, row.id)).run();
      if (!stopped) continue;
      if (fail(error).code === "expired") await markYouTubeAccountExpired(personId);
      return { stopped: true, reason: fail(error).error };
    }
  }
  return { stopped: false };
}
