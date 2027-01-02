// MEDIA-PARITY-02 (Videos): "Remove from history". The History page lists the videos a person has progress on; removing one deletes that person's own
// progress row for it (their place in it and its played mark) and nothing else: the video, its channel, the other people's progress and the playlists
// it is on are untouched.
import { and, eq, inArray, isNull } from "drizzle-orm";
import { db } from "@/db";
import { mediaItems, mediaProgress } from "@/db/schema";
import type { PersonRow } from "@/types";
import { flushProgress } from "@/lib/media/progress";
import type { ActionResult } from "@/lib/media/appHost";
import { filterWebVideos } from "@/lib/media/webWatch";
import { webVideoOf } from "@/lib/media/webVideos";
import { readableItem } from "@/lib/media/access";

export function removeFromHistory(person: PersonRow, args: Record<string, unknown>): ActionResult<{ removed: boolean }> {
  const mediaId = typeof args.media_id === "string" ? args.media_id : "";
  if (!mediaId) return { ok: false, status: 400, error: "Choose a video to remove from your history, then try again." };
  flushProgress(person.id); // a held tick would otherwise write the row back a moment after it is deleted
  const gone = db.delete(mediaProgress).where(and(eq(mediaProgress.personId, person.id), eq(mediaProgress.mediaId, mediaId))).returning({ id: mediaProgress.id }).all();
  return { ok: true, value: { removed: gone.length > 0 } };
}

export function youtubeHistory(person: PersonRow | null, query = "", shared = false) {
  if (!person || shared) return [];
  flushProgress(person.id);
  const q = query.trim().toLocaleLowerCase();
  const rows = db.select({ progress: mediaProgress, item: mediaItems }).from(mediaProgress).innerJoin(mediaItems, eq(mediaProgress.mediaId, mediaItems.id))
    .where(and(eq(mediaProgress.personId, person.id), isNull(mediaItems.deletedAt))).all();
  const candidates = rows.flatMap(({ progress, item }) => {
    if (!readableItem(person, item.id)) return [];
    const web = webVideoOf(item);
    return web ? [{ progress, item, web }] : [];
  });
  const visible = new Set(filterWebVideos({ person, shared }, candidates.map((entry) => entry.web)).map((v) => v.videoId));
  const entries = candidates.filter(({ web, item }) => visible.has(web.videoId) && (!q || `${item.title} ${item.subtitle ?? ""}`.toLocaleLowerCase().includes(q)))
    .sort((a, b) => b.progress.updatedAt.localeCompare(a.progress.updatedAt)).map(({ progress, item, web }) => ({
      id: progress.id, mediaId: item.id, videoId: web.videoId, thumbnail: `/api/media/youtube/thumb/${web.videoId}`, title: item.title, channel: item.subtitle, position: Number((JSON.parse(progress.position) as { seconds?: number }).seconds ?? 0),
      percent: progress.durationS && progress.durationS > 0 ? Math.min(100, Math.round((Number((JSON.parse(progress.position) as { seconds?: number }).seconds ?? 0) / progress.durationS) * 100)) : 0,
      updatedAt: progress.updatedAt,
    }));
  const grouped = new Map<string, typeof entries>();
  for (const entry of entries) {
    const date = new Date(entry.updatedAt);
    const day = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
    grouped.set(day, [...(grouped.get(day) ?? []), entry]);
  }
  return [...grouped].flatMap(([day, videos]) => videos.map((video) => ({ ...video, day })));
}

export function clearYoutubeHistory(person: PersonRow | null, shared = false): ActionResult<{ removed: number }> {
  if (!person || shared) return { ok: false, status: 403, error: "YouTube history is not available on this screen. Sign in on your own device and try again." };
  flushProgress(person.id);
  const youtubeIds = db.select().from(mediaItems).where(isNull(mediaItems.deletedAt)).all().filter((row) => webVideoOf(row)).map((row) => row.id);
  const removed = youtubeIds.length ? db.delete(mediaProgress).where(and(eq(mediaProgress.personId, person.id), inArray(mediaProgress.mediaId, youtubeIds))).returning({ id: mediaProgress.id }).all().length : 0;
  return { ok: true, value: { removed } };
}
