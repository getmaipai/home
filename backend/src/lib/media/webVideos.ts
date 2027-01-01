import { and, eq, isNull } from "drizzle-orm";
import { db } from "@/db";
import { mediaItems, mediaSources } from "@/db/schema";
import type { MediaItemRow } from "./model";
import { webVideoJudge, type WebVideo } from "./webWatch";
import { audienceBand, isAdultBand } from "@/lib/audience";
import type { PersonRow } from "@/types";
import { getStamp } from "@/lib/filter/stamps";
import { registerWebFileGate } from "@/lib/access";
import { speakerAgeBand } from "@/lib/ageBand";
import { isWebFileProvenance } from "@/lib/libraryProvenance";

function externalOf(row: MediaItemRow): Record<string, unknown> | null {
  try { return row.external ? JSON.parse(row.external) as Record<string, unknown> : null; } catch { return null; }
}

/** The channel a followed channel source names, for an item that does not record its own. */
export function sourceChannelId(sourceId: string): string | null {
  const source = db.select({ kind: mediaSources.kind, url: mediaSources.url }).from(mediaSources).where(eq(mediaSources.id, sourceId)).get();
  if (source?.kind !== "channel" || !source.url) return null;
  try {
    const [first, second] = new URL(source.url).pathname.split("/").filter(Boolean);
    return first === "channel" ? (second ?? null) : null;
  } catch { return null; }
}

export function webVideoOf(row: MediaItemRow): WebVideo | null {
  const external = externalOf(row);
  // `video_id` is the shape a linked account's sync writes (lib/youtubeSync.ts).
  if (!external || (external.extractor !== "youtube" && typeof external.video_id !== "string") || !row.externalId) return null;
  const rating = getStamp("media_item", row.id);
  return { videoId: row.externalId, channelId: typeof external.channel_id === "string" ? external.channel_id : sourceChannelId(row.sourceId),
    title: row.title, channelTitle: row.subtitle, description: row.description, durationS: row.durationS, rating };
}

/** Whether `person` may see an item in a list or search: anything that is not a web video, or one the gate passes. */
export function webItemGate(person: PersonRow): (item: Parameters<typeof webVideoOfItem>[0]) => boolean {
  let judge: ((video: WebVideo) => boolean) | undefined;
  return (item) => {
    const web = webVideoOfItem(item);
    return !web || (judge ??= webVideoJudge({ person }))(web);
  };
}

export { isWebFileProvenance };

/** The gate for a saved copy's bytes and record. A copy no item describes any more is an adult's only. */
export function webFileAllowed(actor: PersonRow, fileId: string): boolean {
  const videos = db.select().from(mediaItems).where(eq(mediaItems.locFileId, fileId)).all().flatMap((row) => webVideoOf(row) ?? []);
  if (videos.length === 0) return isAdultBand(audienceBand(actor));
  // Copies of one file are rated one by one; a rating on any of them is the file's.
  const rated = videos.filter((video) => video.rating);
  return (rated.length ? rated : videos).every(webVideoJudge({ person: actor }));
}

registerWebFileGate((actor, fileId) => (fileId ? webFileAllowed(actor, fileId) : speakerAgeBand(actor, new Date()) === "adult"));

export function webVideoOfItem(item: { id: string; title: string; subtitle?: string | null; description?: string | null; duration_s?: number | null; external?: Record<string, unknown> | null }): WebVideo | null {
  const external = item.external;
  if (!external || external.extractor !== "youtube" || typeof external.id !== "string") return null;
  const sourceId = (item as { source_id?: string }).source_id;
  return { videoId: external.id, channelId: typeof external.channel_id === "string" ? external.channel_id : sourceId ? sourceChannelId(sourceId) : null, title: item.title,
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

