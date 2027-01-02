import { __setYouTubeFetchForTests } from "@/routes/youtube";
import { __setStackClientForTests } from "@/lib/stackEngine";
import { setHouseholdSettingValue } from "@/lib/settings";
import { db } from "@/db";
import { mediaItems, mediaSources } from "@/db/schema";
import { nextHlc } from "@/lib/hlc";
import { TestClient } from "../../client";

export const OPEN = "aaaaaaaaaaa";
export const RELATED = "cccccccccccc".slice(0, 11);

/** An adult with one saved video, and a Stack that is all fixture: nothing here reaches the network. */
export async function adultWithSavedVideo(description = "A short walk.") {
  const adult = new TestClient();
  await adult.post("/api/auth/setup", { displayName: "Sage", secret: "correcthorse" });
  setHouseholdSettingValue("youtube.enabled", true);
  const ownerId = (await (await adult.get("/api/auth/me")).json() as { id: string }).id;
  const stamp = { createdAt: new Date().toISOString(), hlc: nextHlc() };
  db.insert(mediaSources).values({ id: "msrc-parity", kind: "link", scope: "person", ownerPersonId: ownerId, label: "YouTube", url: `https://www.youtube.com/watch?v=${OPEN}`, createdAt: stamp.createdAt, hlc: stamp.hlc, provenance: `person:${ownerId}`, visibleTo: JSON.stringify([ownerId]) }).run();
  db.insert(mediaItems).values({ id: "media-parity", sourceId: "msrc-parity", kind: "video", externalId: OPEN, title: "Garden tour", subtitle: "Fixture channel", description, durationS: 600, bandOk: "child", locRootId: "msrc-parity", locPath: `${OPEN}.mp4`, mediaType: "video/mp4", playable: "original", addedAt: stamp.createdAt, createdAt: stamp.createdAt, hlc: stamp.hlc, provenance: `person:${ownerId}` }).run();
  __setYouTubeFetchForTests((async () => Response.json({ session: "fixture-parity", expires_at: new Date(Date.now() + 60_000).toISOString(), duration: 600, tracks: [{ id: "v720", kind: "video", mime: "video/mp4", codecs: "avc1", height: 720, bytes: 100 }, { id: "en", kind: "subtitle", language: "en", label: "English", bytes: 1 }, { id: "es", kind: "subtitle", language: "es", label: "Spanish (translated)", translated_from: "en", bytes: 1 }] })) as unknown as typeof fetch);
  __setStackClientForTests({ youtubeRelated: async () => ({ items: [{ id: RELATED, type: "video", title: "Planting beans", author: "Other channel" }] }) } as never);
  return adult;
}

export const watch = (client: TestClient) => client.post("/api/plugins/video/data/channels", { scope: "youtube-watch", id: OPEN });
