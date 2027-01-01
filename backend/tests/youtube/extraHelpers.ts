import { TestClient } from "../client";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { mediaSources, people } from "@/db/schema";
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
  db.insert(mediaSources).values({ id: "msrc-youtube-test1", kind: "link", scope: "household", label: "Approved", url: "https://youtu.be/aaaaaaaaaaa", visibleTo: JSON.stringify([adult.id]), createdAt: new Date().toISOString(), hlc: "1:0:aaaaaa", provenance: "test" }).run();
  return { adult, child, video: { videoId: "aaaaaaaaaaa", channelId: null, title: "Fixture video", description: "" } satisfies WebVideo };
}
