// The insight scopes the media app pages read: the watch page's worth, study and clips rows, and the same three for any
// library item. Returns null for a scope that is not ours, and [] whenever the viewer is refused.
import type { PersonRow } from "@/types";
import { webWatchEntry, onSharedScreen } from "@/lib/media/webWatch";
import { webVideoLookup } from "@/lib/media/youtubeLookup";
import { transcriptFor } from "@/lib/media/youtubeExtras";
import { studyRows, clipsRows, type InsightSource } from "./mediaInsights";
import { promotionRows, worthWithPromotion } from "./promotion";
import { knownPaidPromotion, knownSegments } from "./filler";
import { librarySource } from "./library";
import { thumbOf } from "@/lib/media/youtubeBrowse";

const KINDS: Record<string, string> = { "youtube-worth": "worth", "youtube-study": "study", "youtube-clips": "clips" };

function read(person: PersonRow, kind: unknown, key: string, source: InsightSource): Promise<unknown[]> {
  if (kind === "worth") return worthWithPromotion(person, key, source, { segments: knownSegments(key), paidDisclosure: knownPaidPromotion(key) });
  if (kind === "study") return studyRows(person, source);
  // A library item has no YouTube picture; a YouTube one shows its video's, through the picture proxy.
  if (kind === "clips") return clipsRows(person, source).then((rows) => key.startsWith("youtube:") ? rows.map((row) => ({ ...row, thumbnail: thumbOf(key.slice("youtube:".length)) })) : rows);
  return Promise.resolve([]);
}

export async function insightPageRead(person: PersonRow, deviceId: string | undefined, body: Record<string, unknown>): Promise<unknown[] | null> {
  const scope = typeof body.scope === "string" ? body.scope : "";
  if (scope !== "item-insight" && !Object.hasOwn(KINDS, scope)) return null;
  if (onSharedScreen(deviceId)) return [];
  const id = typeof body.id === "string" ? body.id : "";
  if (scope === "item-insight") {
    const source = librarySource(person, id);
    return source ? read(person, body.kind, `library:${id}`, source) : [];
  }
  const video = await webWatchEntry(person, deviceId, id, webVideoLookup);
  if (!video) return [];
  const fetched = await transcriptFor(person, video);
  if (!fetched) return KINDS[scope] === "worth" && knownPaidPromotion(`youtube:${id}`)
    ? promotionRows(person, `youtube:${id}`, { title: video.title, description: video.description ?? undefined, duration: 0, cues: [] }, { paidDisclosure: true })
    : [];
  return read(person, KINDS[scope], `youtube:${id}`, { title: video.title, description: video.description ?? undefined, duration: fetched.duration, cues: fetched.cues });
}
