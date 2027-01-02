// VIDEO-LD-05 (Home side): a viewer's saved moments in a video. A moment is a mark in the person's OWN media-progress row (the same writer the
// podcast bookmarks use, `writeProgress`), so the spec merge rule holds: marks union by `at_s`, and a child's row is written only by the child.
// A reserved label prefix tells a moment from any other mark; removing one writes a tombstone mark that `mergeProgress` lets replace it.
// Nothing here logs the person or the marks (RULES 6a), and nothing reads another person's row.
import type { PersonRow } from "@/types";
import { correctedStamp, getProgress, writeProgress, type Mark } from "@/lib/media/progress";
import { queryItems, readableIn, registerItemView, type ActionResult } from "@/lib/media/appHost";
import { and, eq, isNull } from "drizzle-orm";
import { db } from "@/db";
import { mediaItems, mediaSources } from "@/db/schema";
import { nextHlc } from "@/lib/hlc";
import { newMediaItemId, newMediaSourceId } from "@/lib/id";
import { bandOkAtIngest } from "@/lib/media/band";
import { audienceBand, isAdultBand } from "@/lib/audience";
import { webWatchEntry } from "@/lib/media/webWatch";
import { webVideoLookup } from "@/lib/media/youtubeLookup";
import { knownWebVideo } from "@/lib/media/youtubeBrowse";
import type { WebVideo } from "@/lib/media/webWatch";

export const MOMENT_PREFIX = "video-moment:";
export const MOMENT_GONE_PREFIX = "video-moment:deleted:";
export const MOMENT_CAP = 200;

export type MomentResult = ActionResult<{ at_s: number; label: string }>;

const GONE: MomentResult = { ok: false, status: 404, error: "That video is not available. Go back to Videos and choose another." };
const BAD_TIME: MomentResult = { ok: false, status: 400, error: "That time is not inside this video. Play the video to the place you want, then tap Save moment again." };

const clock = (seconds: number): string => {
  const whole = Math.max(0, Math.floor(seconds));
  const h = Math.floor(whole / 3600);
  const m = Math.floor((whole % 3600) / 60);
  const s = whole % 60;
  return h > 0 ? `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}` : `${m}:${String(s).padStart(2, "0")}`;
};

const isLive = (mark: Mark): boolean => !!mark.label?.startsWith(MOMENT_PREFIX) && !mark.label.startsWith(MOMENT_GONE_PREFIX);

/** The viewer's own moments for one video, earliest first: `[{ at_s, label }]` with the label shown to people. Never another person's. */
export function momentsOf(person: PersonRow, mediaId: string): Array<{ at_s: number; label: string }> {
  const row = getProgress(person.id, mediaId);
  return (row?.marks ?? []).filter(isLive).map((mark) => ({ at_s: mark.at_s, label: mark.label!.slice(MOMENT_PREFIX.length) })).sort((a, b) => a.at_s - b.at_s);
}

function number(value: unknown): number | null {
  const n = typeof value === "number" ? value : typeof value === "string" && value.trim() !== "" ? Number(value) : NaN;
  return Number.isFinite(n) ? n : null;
}

/** The person's own record of a video Home has not saved: its facts only, never a copy, and visible to nobody else. */
/** A card's `yt:<id>` is a video Home has not saved: judged as its watch page judges it, then kept as the person's own record. */
export async function keptMediaId(person: PersonRow, deviceId: string | undefined, raw: unknown): Promise<unknown> {
  if (typeof raw !== "string" || !raw.startsWith("yt:") || !isAdultBand(audienceBand(person))) return raw;
  const video = await webWatchEntry(person, deviceId, raw.slice(3), (id) => webVideoLookup(id) ?? knownWebVideo(id));
  if (!video?.title) return raw;
  return queryItems(person, "video", { where: eq(mediaItems.externalId, video.videoId), all: true })[0]?.id ?? keptVideo(person, video)?.id ?? raw;
}

export function keptVideo(person: PersonRow, video: WebVideo): ReturnType<typeof readableIn> {
  const now = new Date().toISOString();
  const provenance = "youtube:moments";
  let sourceId = db.select({ id: mediaSources.id }).from(mediaSources).where(and(eq(mediaSources.provenance, provenance), eq(mediaSources.ownerPersonId, person.id), isNull(mediaSources.deletedAt))).get()?.id;
  if (!sourceId) {
    sourceId = newMediaSourceId();
    db.insert(mediaSources).values({ id: sourceId, kind: "link", scope: "person", ownerPersonId: person.id, label: "YouTube moments", rootKinds: JSON.stringify(["video"]), visibleTo: JSON.stringify([person.id]), paused: true, createdAt: now, hlc: nextHlc(), provenance }).run();
  }
  const url = `https://www.youtube.com/watch?v=${video.videoId}`;
  const band = bandOkAtIngest({ explicit: false, title: video.title, also: [video.channelTitle ?? ""] }).band;
  const id = newMediaItemId();
  db.insert(mediaItems).values({ id, kind: "video", title: video.title || "YouTube video", subtitle: video.channelTitle ?? null, sourceId, mediaType: "video/web", playable: "unknown", locUrl: url, locatorKind: "none", externalId: video.videoId, external: JSON.stringify({ extractor: "youtube", id: video.videoId, url, channel_id: video.channelId ?? null, channel_name: video.channelTitle ?? null, published_at: null }), durationS: video.durationS ?? null, bandOk: band, advisoryExplicit: false, advisorySource: "platform", addedAt: now, createdAt: now, hlc: nextHlc(), provenance }).run();
  return readableIn(person, "video", id);
}

/** Saves the current time as the caller's own moment. The item must pass the same read gate as the watch page. */
export function addMoment(person: PersonRow, body: Record<string, unknown>, video: WebVideo | null = null): MomentResult {
  let item = typeof body.media_id === "string" ? readableIn(person, "video", body.media_id) : null;
  if (!item && video) {
    const at = number(body.at_s);
    if (at === null || at < 0 || (video.durationS != null && video.durationS > 0 && at > video.durationS)) return BAD_TIME;
    item = queryItems(person, "video", { where: eq(mediaItems.externalId, video.videoId), all: true })[0] ?? keptVideo(person, video);
  }
  if (!item) return GONE;
  const at = number(body.at_s);
  const duration = item.duration_s && item.duration_s > 0 ? item.duration_s : null;
  if (at === null || at < 0 || (duration !== null && at > duration)) return BAD_TIME;
  const whole = Math.floor(at);
  const current = getProgress(person.id, item.id);
  const live = (current?.marks ?? []).filter(isLive);
  if (live.length >= MOMENT_CAP && !live.some((mark) => mark.at_s === whole)) {
    return { ok: false, status: 422, error: `You can keep up to ${MOMENT_CAP} moments in one video. Remove one under the player, then save this one.` };
  }
  const label = clock(whole);
  const outcome = writeProgress(person, item, { position: current?.position ?? { seconds: at }, marks: [{ at_s: whole, label: `${MOMENT_PREFIX}${label}` }], stamp: correctedStamp({ serverNow: new Date() }) }, { immediate: true });
  if (outcome.ok) lastSaved.set(person.id, { mediaId: item.id, at: whole });
  return outcome.ok ? { ok: true, value: { at_s: whole, label } } : { ok: false, status: 422, error: "That moment could not be saved. Try again in a moment." };
}

/** Where each person's last Save moment landed, so the note typed next belongs to it. A restart forgets it. */
const lastSaved = new Map<string, { mediaId: string; at: number }>();
const NOTE_MAX = 120;

export function noteLastMoment(person: PersonRow, body: Record<string, unknown>): MomentResult {
  const note = typeof body.note === "string" ? body.note.replace(/\s+/g, " ").trim().slice(0, NOTE_MAX) : "";
  if (!note) return { ok: false, status: 400, error: "Type a short note first, then add it." };
  const last = lastSaved.get(person.id);
  const item = last ? readableIn(person, "video", last.mediaId) : null;
  const current = item ? getProgress(person.id, item.id) : null;
  if (!last || !item || !current?.marks.some((mark) => mark.at_s === last.at && isLive(mark))) return { ok: false, status: 404, error: "Tap Save moment first, then add your note." };
  const label = `${clock(last.at)} ${note}`;
  const outcome = writeProgress(person, item, { position: current.position, marks: [{ at_s: last.at, label: `${MOMENT_PREFIX}${label}` }], stamp: correctedStamp({ serverNow: new Date() }) }, { immediate: true });
  return outcome.ok ? { ok: true, value: { at_s: last.at, label } } : { ok: false, status: 422, error: "That note could not be saved. Try again in a moment." };
}

/** Removes one of the caller's own moments (a tombstone mark; the merge rule lets it replace the moment at that time). */
export function removeMoment(person: PersonRow, body: Record<string, unknown>): MomentResult {
  const item = typeof body.media_id === "string" ? readableIn(person, "video", body.media_id) : null;
  if (!item) return GONE;
  const at = number(body.at_s);
  if (at === null) return BAD_TIME;
  const current = getProgress(person.id, item.id);
  const mark = current?.marks.find((candidate) => candidate.at_s === at && isLive(candidate));
  if (!current || !mark) return { ok: false, status: 404, error: "That moment is already gone. Pick another one under the player." };
  const outcome = writeProgress(person, item, { position: current.position, marks: [{ at_s: mark.at_s, label: `${MOMENT_GONE_PREFIX}${mark.label!.slice(MOMENT_PREFIX.length)}` }], stamp: correctedStamp({ serverNow: new Date() }) }, { immediate: true });
  return outcome.ok ? { ok: true, value: { at_s: mark.at_s, label: mark.label!.slice(MOMENT_PREFIX.length) } } : { ok: false, status: 422, error: "That moment could not be removed. Try again in a moment." };
}

// The watch item view carries the viewer's own moments (the kit player's `marks` reads the `marks` field). Hub-wide, never per person elsewhere.
registerItemView("video", (person, item, view) => ({ ...view, marks: momentsOf(person, item.id) }));
