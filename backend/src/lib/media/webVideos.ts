import { and, eq, isNull } from "drizzle-orm";
import { db } from "@/db";
import { mediaItems } from "@/db/schema";
import type { MediaItemRow } from "./model";
import type { WebVideo } from "./webWatch";
import { getStamp } from "@/lib/filter/stamps";

function externalOf(row: MediaItemRow): Record<string, unknown> | null {
  try { return row.external ? JSON.parse(row.external) as Record<string, unknown> : null; } catch { return null; }
}

export function webVideoOf(row: MediaItemRow): WebVideo | null {
  const external = externalOf(row);
  if (!external || external.extractor !== "youtube" || !row.externalId) return null;
  const rating = getStamp("media_item", row.id);
  return { videoId: row.externalId, channelId: typeof external.channel_id === "string" ? external.channel_id : null,
    title: row.title, channelTitle: row.subtitle, description: row.description, durationS: row.durationS, rating };
}

export function webVideoOfItem(item: { id: string; title: string; subtitle?: string | null; description?: string | null; duration_s?: number | null; external?: Record<string, unknown> | null }): WebVideo | null {
  const external = item.external;
  if (!external || external.extractor !== "youtube" || typeof external.id !== "string") return null;
  return { videoId: external.id, channelId: typeof external.channel_id === "string" ? external.channel_id : null, title: item.title,
    channelTitle: item.subtitle ?? null, description: item.description ?? null, durationS: item.duration_s ?? null,
    rating: getStamp("media_item", item.id) };
}

export function lookupWebVideo(videoId: string): WebVideo | null {
  const row = db.select().from(mediaItems).where(and(eq(mediaItems.externalId, videoId), isNull(mediaItems.deletedAt))).all()
    .find((candidate) => webVideoOf(candidate) !== null && getStamp("media_item", candidate.id) !== null) ?? db.select().from(mediaItems).where(and(eq(mediaItems.externalId, videoId), isNull(mediaItems.deletedAt))).all().find((candidate) => webVideoOf(candidate) !== null);
  return row ? webVideoOf(row) : null;
}

export function lookupWebVideoItem(videoId: string): MediaItemRow | null {
  return db.select().from(mediaItems).where(and(eq(mediaItems.externalId, videoId), isNull(mediaItems.deletedAt))).all()
    .find((candidate) => webVideoOf(candidate) !== null) ?? null;
}

export function storedItemIsYoutube(mediaId: string): boolean {
  const row = db.select().from(mediaItems).where(and(eq(mediaItems.id, mediaId), isNull(mediaItems.deletedAt))).get();
  return row !== undefined && webVideoOf(row) !== null;
}

export function storedWebVideo(mediaId: string): WebVideo | null {
  const row = db.select().from(mediaItems).where(and(eq(mediaItems.id, mediaId), isNull(mediaItems.deletedAt))).get();
  return row ? webVideoOf(row) : null;
}

