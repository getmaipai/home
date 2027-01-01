// The server's own record of one web video id, from what Home already holds. Never built from client input.
import { and, eq, isNull } from "drizzle-orm";
import { db } from "@/db";
import { mediaItems, mediaSources } from "@/db/schema";
import { getStamps } from "@/lib/filter/stamps";
import { stampAllowed } from "@/lib/filter/stampCompare";
import { sourceChannelId, webVideoOf } from "./webVideos";
import type { WebVideo } from "./webWatch";

/** How many ceilings a rating is over: the larger, the stricter. */
const strictness = (rating: WebVideo["rating"]): number => ([0, 1, 2, 3, 4] as const).filter((ceiling) => !stampAllowed(rating, ceiling)).length;

export function webVideoLookup(id: string): WebVideo | null {
  const found = db.select().from(mediaItems).where(
    and(eq(mediaItems.externalId, id), isNull(mediaItems.deletedAt)),
  ).all().flatMap((row) => {
    const source = db.select().from(mediaSources).where(
      and(eq(mediaSources.id, row.sourceId), isNull(mediaSources.deletedAt)),
    ).get();
    if (source?.kind !== "link" && source?.kind !== "channel") return [];
    const video = webVideoOf(row) ?? {
      videoId: id,
      channelId: sourceChannelId(row.sourceId),
      title: row.title,
      channelTitle: null,
      description: row.description,
      durationS: row.durationS,
      rating: getStamps("media_item", [row.id]).get(row.id) ?? null,
    };
    return [{ ...video, channelTitle: video.channelTitle ?? source.label }];
  });
  // Copies of one id carry their own stamps and details: the strictest rating answers, and gaps are filled from the others.
  const first = found.filter((video) => video.rating).sort((a, b) => strictness(b.rating) - strictness(a.rating))[0] ?? found[0];
  if (!first) return null;
  return {
    ...first,
    channelId: first.channelId ?? found.find((video) => video.channelId)?.channelId ?? null,
    durationS: first.durationS ?? found.find((video) => typeof video.durationS === "number")?.durationS ?? null,
  };
}
