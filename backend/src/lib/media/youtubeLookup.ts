// The server's own record of one web video id, from what Home already holds. Never built from client input.
import { and, eq, isNull } from "drizzle-orm";
import { db } from "@/db";
import { mediaItems, mediaSources } from "@/db/schema";
import { getStamps } from "@/lib/filter/stamps";
import type { WebVideo } from "./webWatch";

export function webVideoLookup(id: string): WebVideo | null {
  const rows = db.select().from(mediaItems).where(
    and(eq(mediaItems.externalId, id), isNull(mediaItems.deletedAt)),
  ).all();
  for (const row of rows) {
    const source = db.select().from(mediaSources).where(
      and(eq(mediaSources.id, row.sourceId), isNull(mediaSources.deletedAt)),
    ).get();
    if (source?.kind !== "link" && source?.kind !== "channel") continue;
    let channelId: string | null = null;
    if (source.kind === "channel" && source.url) {
      try {
        channelId =
          new URL(source.url).pathname.split("/").filter(Boolean).at(-1) ??
            null;
      } catch {
        channelId = null;
      }
    }
    const rating = getStamps("media_item", [row.id]).get(row.id) ?? null;
    return {
      videoId: id,
      channelId,
      title: row.title,
      channelTitle: source.label,
      description: row.description,
      rating,
    };
  }
  return null;
}
