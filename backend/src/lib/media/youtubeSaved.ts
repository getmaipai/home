import { and, eq, isNotNull, isNull } from "drizzle-orm";
import { db } from "@/db";
import { mediaItems, mediaSources } from "@/db/schema";
import { nextHlc } from "@/lib/hlc";
import { newMediaItemId, newMediaSourceId } from "@/lib/id";
import { getStackClient, isRemoteStackSelected } from "@/lib/stackEngine";
import { StackError } from "@/lib/stack/errors";
import { trackBackgroundWork } from "@/lib/backgroundWork";
import type { PersonRow } from "@/types";
import { isAdultBand } from "@/lib/audience";
import { audienceBand } from "@/lib/audience";
import { bandOkAtIngest } from "./band";
import { createFetchedFileFromPath } from "./fetchedFiles";
import { itemFromRow, MediaItem, itemToRow, sourceFromRow } from "./model";
import { archivePath } from "./sources";

const HOSTS = new Set(["youtube.com", "www.youtube.com", "m.youtube.com", "youtu.be"]);
const CHANNEL_ID = /^UC[A-Za-z0-9_-]{22}$/;
const VIDEO_ID = /^[A-Za-z0-9_-]{11}$/;
const WALL_MISSING = "The AI engine needs an update before Home can save videos.";
const now = () => new Date().toISOString();

export function youtubeUrl(value: string, kind: "link" | "channel"): { url: string; id: string | null } | null {
  let parsed: URL;
  try { parsed = new URL(value.trim()); } catch { return null; }
  if (parsed.protocol !== "https:" || !HOSTS.has(parsed.hostname.toLowerCase()) || parsed.username || parsed.password) return null;
  const pieces = parsed.pathname.split("/").filter(Boolean);
  if (kind === "link") {
    const id = parsed.hostname === "youtu.be" ? pieces[0] : pieces[0] === "watch" ? parsed.searchParams.get("v") : ["shorts", "live"].includes(pieces[0] ?? "") ? pieces[1] : null;
    if (!id || !VIDEO_ID.test(id)) return null;
    return { url: parsed.toString(), id };
  }
  const id = pieces[0] === "channel" ? pieces[1] ?? null : null;
  if (id && !CHANNEL_ID.test(id)) return null;
  return { url: id ? `https://www.youtube.com/channel/${id}` : parsed.toString(), id };
}

function adult(actor: PersonRow): boolean { return isAdultBand(audienceBand(actor)) && actor.role !== "guest"; }
function wall(client: ReturnType<typeof getStackClient>): Promise<boolean> {
  if (!client.privacy) return Promise.resolve(false);
  return client.privacy().then((data) => (data.rows ?? []).some((row) => row.id === "youtube-read"), () => false);
}
function allowedSource(row: typeof mediaSources.$inferSelect, actor: PersonRow): boolean {
  return row.kind === "channel" && row.scope === "person" && row.ownerPersonId === actor.id && JSON.parse(row.visibleTo).includes(actor.id);
}

export function createYouTubeSource(actor: PersonRow, input: { url: string; kind: "link" | "channel"; person_id?: string; label?: string; auto?: Record<string, unknown> }) {
  if (!adult(actor)) return { ok: false as const, status: 403, error: "An adult can add saved videos or followed channels." };
  const normalized = youtubeUrl(input.url, input.kind);
  if (!normalized) return { ok: false as const, status: 400, error: "Paste an https link from YouTube." };
  const follower = input.person_id ?? actor.id;
  const stamp = now();
  const id = newMediaSourceId();
  const auto = { save: "video", keep_latest: null, remove_watched: false, max_per_check: 2, quality_max_height: null, ...(input.auto ?? {}) };
  db.insert(mediaSources).values({ id, kind: input.kind, scope: "person", ownerPersonId: follower, label: input.label?.trim() || (input.kind === "channel" ? "Followed channel" : "Saved video"), url: normalized.url, auto: JSON.stringify(auto), pollMinutes: 60, visibleTo: JSON.stringify([follower]), createdAt: stamp, hlc: nextHlc(), provenance: `person:${actor.id}` }).run();
  return { ok: true as const, source: sourceFromRow(db.select().from(mediaSources).where(eq(mediaSources.id, id)).get()!) };
}

export function listYouTubeSources(actor: PersonRow) {
  return db.select().from(mediaSources).where(and(isNull(mediaSources.deletedAt))).all().filter((row) => (row.kind === "channel" || row.kind === "link") && (row.ownerPersonId === actor.id || row.provenance === `person:${actor.id}`)).map(sourceFromRow);
}

export function updateYouTubeSource(actor: PersonRow, id: string, patch: { paused?: boolean; auto?: Record<string, unknown> }) {
  if (!adult(actor)) return { ok: false as const, status: 403, error: "An adult can change followed channels." };
  const row = db.select().from(mediaSources).where(and(eq(mediaSources.id, id), isNull(mediaSources.deletedAt))).get();
  if (!row || !["link", "channel"].includes(row.kind) || (row.ownerPersonId !== actor.id && row.provenance !== `person:${actor.id}`)) return { ok: false as const, status: 404, error: "That follow is not available." };
  db.update(mediaSources).set({ ...(patch.paused === undefined ? {} : { paused: patch.paused }), ...(patch.auto ? { auto: JSON.stringify(patch.auto) } : {}), hlc: nextHlc() }).where(eq(mediaSources.id, id)).run();
  return { ok: true as const, source: sourceFromRow(db.select().from(mediaSources).where(eq(mediaSources.id, id)).get()!) };
}

export function removeYouTubeSource(actor: PersonRow, id: string) {
  if (!adult(actor)) return { ok: false as const, status: 403, error: "An adult can remove followed channels." };
  const row = db.select().from(mediaSources).where(and(eq(mediaSources.id, id), isNull(mediaSources.deletedAt))).get();
  if (!row || !["link", "channel"].includes(row.kind) || (row.ownerPersonId !== actor.id && row.provenance !== `person:${actor.id}`)) return { ok: false as const, status: 404, error: "That follow is not available." };
  db.update(mediaSources).set({ deletedAt: now(), trashUntil: new Date(Date.now() + 30 * 864e5).toISOString(), hlc: nextHlc() }).where(eq(mediaSources.id, id)).run();
  return { ok: true as const, removed: true };
}

export interface SavedVideoDeps { client?: ReturnType<typeof getStackClient>; isRemote?: () => boolean; wall?: (client: ReturnType<typeof getStackClient>) => Promise<boolean>; }
export async function fetchSavedVideo(actor: PersonRow, sourceId: string, url: string, personInitiated: boolean, deps: SavedVideoDeps = {}) {
  const parsed = youtubeUrl(url, "link");
  if (!parsed) return { state: "failed" as const, error: "Paste an https link from YouTube." };
  const videoId = parsed.id!;
  const client = deps.client ?? getStackClient();
  if ((deps.isRemote ?? isRemoteStackSelected)()) return { state: "failed" as const, error: "Saved videos need an AI engine on this device." };
  if (!(await (deps.wall ?? wall)(client))) return { state: "failed" as const, error: WALL_MISSING };
  const source = db.select().from(mediaSources).where(eq(mediaSources.id, sourceId)).get();
  if (!source) return { state: "failed" as const, error: "That saved-video source is no longer here." };
  const held = db.select().from(mediaItems).where(and(eq(mediaItems.kind, "video"), isNotNull(mediaItems.externalId), eq(mediaItems.externalId, videoId), isNull(mediaItems.deletedAt))).all();
  const existing = held.find((row) => row.locFileId);
  if (existing?.locFileId) {
    const id = newMediaItemId();
    db.insert(mediaItems).values({ ...existing, id, sourceId, hlc: nextHlc(), createdAt: now() }).run();
    return { state: "done" as const, item_id: id, deduplicated: true };
  }
  const auto = JSON.parse(source.auto) as { quality_max_height?: number | null };
  const quality = Math.min(1080, Math.max(144, auto.quality_max_height ?? 1080));
  let job;
  try { job = await client.submitJob({ kind: "media.fetch", input: { url: parsed.url, kind: "video", quality: String(quality), playlist: false, person_initiated: personInitiated } }); }
  catch (error) { return quietResult(source.id, error); }
  const deadline = Date.now() + 20 * 60_000;
  while (["queued", "running", "paused", "stalled"].includes(job.state)) {
    if (Date.now() >= deadline) return { state: "failed" as const, error: "The save took too long. Try again later." };
    await new Promise((resolve) => setTimeout(resolve, 250));
    try { job = await client.job(job.id); } catch (error) { return quietResult(source.id, error); }
  }
  if (job.state !== "done") return quietResult(source.id, new Error("The save did not finish."));
  const result = job.result as { items?: Array<{ id?: string; title?: string; channel_id?: string; channel?: string; upload_date?: string; path?: string; size_bytes?: number; ext?: string }> } | null;
  const entry = result?.items?.[0];
  if (!entry?.path) return { state: "failed" as const, error: "Home could not find the saved video file." };
  const file = await createFetchedFileFromPath(actor, { mediaType: entry.ext === "webm" ? "video/webm" : "video/mp4", mediaSourceId: source.id, note: personInitiated ? "youtube:manual" : "youtube:auto" }, entry.path);
  if (!file.ok) return { state: "failed" as const, error: file.error };
  const band = bandOkAtIngest({ explicit: false, title: entry.title ?? "Saved video", also: [entry.channel ?? ""] });
  const id = newMediaItemId();
  const item = MediaItem.parse({ id, kind: "video", title: entry.title ?? "Saved video", subtitle: entry.channel ?? null, description: null, source_id: source.id, parent_id: null, location: { file_id: file.value.id }, media_type: file.value.media_type, duration_s: null, size: file.value.size, width: null, height: null, video_codec: null, audio_codec: null, playable: "yes", artwork: null, previews: null, chapters: [], subtitles: [], series: null, season: null, episode: null, artist: null, album: null, album_artist: null, track_no: null, disc_no: null, year: null, genre: null, author: null, narrator: null, series_index: null, locator_kind: "none", external: { service: "youtube", id: entry.id ?? videoId, channel_id: entry.channel_id ?? null, channel_title: entry.channel ?? null, published_at: entry.upload_date ?? null }, advisory: { explicit: false, source: "unknown" }, band_ok: band.band, verified_by_person_id: null, added_at: now(), fingerprint: null, hidden: false, deleted_at: null, trash_until: null, created_at: now(), hlc: nextHlc(), provenance: `person:${actor.id}` });
  db.insert(mediaItems).values(itemToRow(item)).run();
  return { state: "done" as const, item_id: id };
}

function quietResult(sourceId: string, error: unknown) {
  if (error instanceof StackError && ["media_quiet_mode", "rate_limited", "login_wall"].includes(error.refusalKind ?? error.reason ?? "")) {
    db.update(mediaSources).set({ lastStatus: "quiet", backoffUntil: now(), hlc: nextHlc() }).where(eq(mediaSources.id, sourceId)).run();
  }
  return { state: "failed" as const, error: error instanceof Error ? error.message : "Home could not save that video." };
}

let queue: Promise<unknown> = Promise.resolve();
export function enqueueSavedVideo(actor: PersonRow, sourceId: string, url: string, personInitiated: boolean) {
  const run = queue.then(() => fetchSavedVideo(actor, sourceId, url, personInitiated));
  queue = trackBackgroundWork(run.catch(() => undefined));
  return run;
}

export function isChildSavedVideoReadable(actor: PersonRow, itemId: string) {
  const row = db.select().from(mediaItems).where(eq(mediaItems.id, itemId)).get();
  if (!row) return null;
  const source = db.select().from(mediaSources).where(eq(mediaSources.id, row.sourceId)).get();
  if (!source || row.bandOk !== "child" || !JSON.parse(source.visibleTo).includes(actor.id)) return null;
  return itemFromRow(row);
}
