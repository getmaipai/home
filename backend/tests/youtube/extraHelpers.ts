import { TestClient } from "../client";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { mediaItems, mediaSources, people } from "@/db/schema";
import type { PersonRow } from "@/types";
import type { WebVideo } from "@/lib/media/webWatch";

export async function setupVideoPeople() {
  const owner = new TestClient();
  await owner.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
  const add = async (displayName: string, role: string) => {
    const response = await owner.post("/api/people", { displayName, role, secret: "0000" });
    const { id } = await response.json() as { id: string };
    return db.select().from(people).where(eq(people.id, id)).get() as PersonRow;
  };
  const adult = await add("Pippa", "adult");
  const child = await add("Sprout", "child");
  db.insert(mediaSources).values({ id: "msrc-youtubetest1", kind: "link", scope: "household", label: "Approved", url: "https://youtu.be/aaaaaaaaaaa", visibleTo: JSON.stringify([adult.id]), createdAt: new Date().toISOString(), hlc: "1:0:aaaaaa", provenance: "test" }).run();
  return { adult, child, video: { videoId: "aaaaaaaaaaa", channelId: null, title: "Fixture video", description: "" } satisfies WebVideo };
}

export function seedSavedVideo(videoId = "aaaaaaaaaaa", description = "Fixture description", durationS = 60): string {
  const id = "media-youtube0001";
  const now = new Date().toISOString();
  db.insert(mediaItems).values({ id, sourceId: "msrc-youtubetest1", kind: "video", title: "Fixture video", description, locUrl: "https://fixture.invalid/media", mediaType: "video/mp4", durationS, playable: "original", external: JSON.stringify({ extractor: "youtube", id: videoId, url: `https://www.youtube.com/watch?v=${videoId}`, channel_id: null, channel_name: "Fixture channel", published_at: null }), externalId: videoId, bandOk: "child", addedAt: now, createdAt: now, hlc: "1:0:aaaaaa", provenance: "test" }).run();
  return id;
}
