import { and, eq, isNull } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import { MediaSegmentsSchema, skipPlan, type MediaSegmentsRecord, type MediaSegment } from "@maipai/spec/media/ts/segments.js";
import { db } from "@/db";
import { podcastSegmentLinks, podcastSegmentRecords, attachments, mediaItems, mediaSources } from "@/db/schema";
import { getStackClient } from "@/lib/stackEngine";
import { autoPrepareEpisode, checkShowNow, episodeWatchStatus, syncShowWatch, watchModeFor } from "./podcastWatch";
import { getHouseholdSettingValue, getSettingValueForPerson, setValue } from "@/lib/settings";
import { mediaBandOf } from "@/lib/media/band";
import { allowedSources } from "./appHost";
import { adLineFor, adStateOf, episodeAdInfo, householdAdTotals, isAcceptedAdRange } from "./podcastAdStats";
import { isOwnerOrAdmin } from "@/lib/access";
import type { PersonRow } from "@/types";
import { BUILTIN_SEGMENT_POLICY, PODCAST_SEGMENT_KINDS, resolveSegmentPolicy, type PodcastSegmentKind, type SegmentPolicy, PODCAST_SEGMENT_PIPELINE_VERSION } from "./podcastSegmentPolicy";
export { BUILTIN_SEGMENT_POLICY, PODCAST_SEGMENT_KINDS, resolveSegmentPolicy } from "./podcastSegmentPolicy";
export type { PodcastSegmentKind, SegmentPolicy } from "./podcastSegmentPolicy";

export function resolvedPodcastPolicies(person: PersonRow, showId: string) {
  return Object.fromEntries(PODCAST_SEGMENT_KINDS.map((kind) => {
    const key = `podcasts.skip.${kind}`;
    const raw = getHouseholdSettingValue(`${key}.shows`);
    let show: SegmentPolicy | undefined;
    try { show = (JSON.parse(typeof raw === "string" ? raw : "{}") as Record<string, SegmentPolicy>)[showId]; } catch { show = undefined; }
    return [kind, resolveSegmentPolicy(kind, { show, person: getSettingValueForPerson(person.id, key) as SegmentPolicy | undefined, household: getHouseholdSettingValue(`${key}.default`) as SegmentPolicy | undefined })];
  })) as Record<PodcastSegmentKind, Exclude<SegmentPolicy, "inherit">>;
}

// SKIP-LOCAL-01: a person's own choices for one episode, kept in their settings: ads not skipped in it (`off`), and single breaks they marked "not an ad" (`rejected`).
const LOCAL_KEY = "podcasts.skip.local";
const LOCAL_KEEP = 200;
export interface LocalSkipChoice { off: boolean; rejected: string[] }
type LocalSkipMap = Record<string, { off?: boolean; rejected?: string[] }>;
function readLocalSkip(person: PersonRow): LocalSkipMap {
  const raw = getSettingValueForPerson(person.id, LOCAL_KEY);
  try { const parsed = JSON.parse(typeof raw === "string" ? raw : "{}") as unknown; return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed as LocalSkipMap : {}; } catch { return {}; }
}
export function localSkipChoice(person: PersonRow, mediaItemId: string): LocalSkipChoice {
  const entry = readLocalSkip(person)[mediaItemId];
  return { off: entry?.off === true, rejected: Array.isArray(entry?.rejected) ? entry.rejected.filter((id): id is string => typeof id === "string") : [] };
}
/** Turns skipping off or on for one episode, or marks one break not an ad (or an ad again). Returns false when the setting could not be written. */
export function setLocalSkip(person: PersonRow, mediaItemId: string, change: { off?: boolean; segmentId?: string; rejected?: boolean }): boolean {
  const map = readLocalSkip(person);
  const entry = map[mediaItemId] ?? {};
  if (typeof change.off === "boolean") { if (change.off) entry.off = true; else delete entry.off; }
  if (change.segmentId) {
    const set = new Set(entry.rejected ?? []);
    if (change.rejected) set.add(change.segmentId); else set.delete(change.segmentId);
    if (set.size) entry.rejected = [...set]; else delete entry.rejected;
  }
  delete map[mediaItemId];
  if (entry.off || entry.rejected?.length) map[mediaItemId] = entry;
  // The newest choices stay: the map is kept to its last LOCAL_KEEP episodes.
  const kept = Object.fromEntries(Object.entries(map).slice(-LOCAL_KEEP));
  return setValue(person, `person:${person.id}`, LOCAL_KEY, JSON.stringify(kept)).ok;
}

export function skipPlanFor(mediaItemId: string, person: PersonRow) {
  const ownLink = db.select().from(podcastSegmentLinks).where(eq(podcastSegmentLinks.mediaItemId, mediaItemId)).get();
  const item = db.select().from(mediaItems).where(eq(mediaItems.id, mediaItemId)).get();
  const file = item?.locFileId ? db.select().from(attachments).where(eq(attachments.id, item.locFileId)).get() : null;
  // A "ready" or "nothing_found" answer without ranges is not a finding: the episode has no saved copy here (or no record to read), so no ads were looked for in it, and it reads as not scanned.
  const unread = (state: string | undefined): string => (!state || state === "ready" || state === "nothing_found" ? "not_processed" : state);
  if (!item || item.kind !== "podcast_episode" || !file || file.origin !== "fetched") return { state: unread(ownLink?.state), reason: ownLink?.reason ?? null, ranges: [] };
  const link = db.select().from(podcastSegmentRecords).where(and(eq(podcastSegmentRecords.sha256, file.sha256), eq(podcastSegmentRecords.pipelineVersion, PODCAST_SEGMENT_PIPELINE_VERSION))).get();
  if (!link || !link.record) return { state: unread(link?.state ?? (ownLink?.sha256 === file.sha256 ? ownLink.state : "not_processed")), reason: link?.reason ?? (ownLink?.sha256 === file.sha256 ? ownLink.reason : null) ?? null, ranges: [] };
  // This plan applies only to bytes with this SHA. If the publisher stream differs from the
  // stored copy, the plan never applies to the live stream.
  let rawRecord: unknown;
  try { rawRecord = JSON.parse(link.record); } catch { return { state: "unavailable", reason: "The saved segment record could not be read. Reprocess this episode.", ranges: [] }; }
  const record = MediaSegmentsSchema.safeParse(rawRecord);
  if (!record.success) return { state: "unavailable", reason: "The Stack returned an invalid segment record. Reprocess this saved episode.", ranges: [] };
  const policies = resolvedPodcastPolicies(person, item.sourceId);
  const local = localSkipChoice(person, mediaItemId);
  const ranges = record.data.segments.map((segment) => ({ id: segment.id, kind: segment.kind, startSec: segment.startSec, endSec: segment.endSec, status: local.rejected.includes(segment.id) ? "rejected" as typeof segment.status : segment.status, source: segment.source, confidence: segment.confidence, ...(segment.groupId ? { groupId: segment.groupId } : {}), mode: local.off ? "mark" as const : policies[segment.kind as PodcastSegmentKind] ?? "off" }));
  return { state: record.data.segments.length ? "ready" : "nothing_found", reason: null, recordId: link.recordId, sourceHash: file.sha256, modes: policies, local, ranges };
}

/** The Player's two package bindings. Marked ranges remain visible, while only skip-mode ranges are automatic jump candidates. */
export function podcastPlayerSkipBindings(plan: ReturnType<typeof skipPlanFor>) {
  const eligible = plan.state === "ready" ? plan.ranges : [];
  const ranges = eligible.filter((range) => range.mode !== "off").map(({ id, kind, startSec, endSec, status }) => ({ id, kind, start_sec: startSec, end_sec: endSec, status }));
  const savedSeconds = eligible.filter((range) => range.mode === "skip" && range.status !== "held" && range.status !== "rejected").reduce((sum, range) => sum + Math.max(0, range.endSec - range.startSec), 0);
  const minutes = Math.max(0, Math.round(savedSeconds / 60));
  const savedLabel = minutes ? `${minutes} minute${minutes === 1 ? "" : "s"} saved` : "";
  return {
    ranges,
    bar: { saved_label: savedLabel, undo_available: false, buttons: [] as Array<{ id: string; label: string; kind: string }> },
  };
}

const heardThisPlay = new Set<string>();
const missedStarts = new Map<string, number>();
export function podcastSkipAction(person: PersonRow, input: { mediaId: string; actionId: string; id?: string; startSec?: number; endSec?: number }) {
  const key = `${person.id}:${input.mediaId}`;
  const plan = skipPlanFor(input.mediaId, person);
  const range = plan.ranges?.find((entry) => entry.id === input.id);
  if (input.actionId === "hear_anyway") {
    if (!range) throw new Error("That range is no longer available.");
    heardThisPlay.add(`${key}:${range.id}`);
    return { ok: true, suppress_id: range.id, player: { refresh: true, announce: "This break will play." } };
  }
  if (input.actionId === "missed") {
    if (mediaBandOf(person) === "child") throw new Error("This action is not available.");
    const start = missedStarts.get(key);
    if (start === undefined) { missedStarts.set(key, Number.isFinite(input.startSec) ? input.startSec! : 0); return { ok: true, needs_end: true }; }
    missedStarts.delete(key);
    const end = Number.isFinite(input.endSec) ? input.endSec! : start;
    if (end <= start) throw new Error("Choose an end after the start.");
    const item = db.select().from(mediaItems).where(eq(mediaItems.id, input.mediaId)).get();
    if (!item) throw new Error("That episode is not available.");
    return reportMissingPodcastAd(start, end).then(() => ({ ok: true, created: true }));
  }
  if (input.actionId === "wrong") {
    if (mediaBandOf(person) === "child") throw new Error("This action is not available.");
    if (!range || !plan.recordId) throw new Error("That range is no longer available.");
    return correctPodcastSegment(input.mediaId, plan.recordId, range.id, true).then(() => ({ ok: true }));
  }
  // The page renderer applies `player` to the Player that sent the action (spec action result, spec-v0.1.491).
  if (input.actionId === "range_select" || input.actionId === "undo") {
    const startSec = range?.startSec ?? input.startSec ?? 0, endSec = range?.endSec ?? input.endSec;
    return { ok: true, player: { seek_to_sec: startSec, ...(endSec !== undefined && endSec > startSec ? { play_once_until_sec: endSec, resume_after: true } : {}), announce: "Playing the skipped break once." } };
  }
  if (input.actionId === "skip_button") return { ok: true, player: { seek_to_sec: range?.endSec ?? input.endSec ?? 0, announce: "Skipped the break.", refresh: true } };
  return { ok: false };
}

/** Non-adults receive only the ranges needed to play or mark segments, without review or record metadata. */
export function playbackSkipPlanFor(mediaItemId: string, person: PersonRow) {
  const plan = skipPlanFor(mediaItemId, person);
  if (mediaBandOf(person) === "adult") return plan;
  return {
    state: plan.state,
    reason: plan.reason,
    modes: plan.modes,
    ranges: plan.ranges.filter((range) => range.status !== "held" && range.status !== "rejected").map(({ startSec, endSec, kind, mode }) => ({ startSec, endSec, kind, mode })),
  };
}

/** Review metadata is adult-only; playback plans remain available to every allowed listener. */
export function segmentReviewFor(mediaItemId: string, person: PersonRow) {
  if (mediaBandOf(person) !== "adult") return null;
  const plan = skipPlanFor(mediaItemId, person);
  if (plan.state !== "ready" && plan.state !== "nothing_found") return { ...plan, segments: [] };
  const link = db.select().from(podcastSegmentLinks).where(eq(podcastSegmentLinks.mediaItemId, mediaItemId)).get();
  if (!link?.record) return { ...plan, segments: [] };
  try {
    const parsed = MediaSegmentsSchema.safeParse(JSON.parse(link.record));
    if (!parsed.success) return { state: "unavailable", reason: "The saved segment record could not be read. Reload this episode.", ranges: [], segments: [] };
    return { ...plan, record_id: link.recordId, updated_at: link.updatedAt, segments: parsed.data.segments.map((segment) => ({ id: segment.id, kind: segment.kind, start: segment.startSec, end: segment.endSec, source: segment.source, confidence: segment.confidence, status: segment.status })) };
  } catch { return { state: "unavailable", reason: "The saved segment record could not be read. Reload this episode.", ranges: [], segments: [] }; }
}

/** AD-STATS-01: `played` is what players really skipped (every person's, summed for the household); `found` is the ad time the Stack detected in saved
 * episodes whether or not anyone listened. The older `this_week`, `this_month` and `household_seconds` are the found time by when each episode was analysed. */
export function podcastSkipSummary(person: PersonRow) {
  const sources = new Map(allowedSources(person).map((source) => [source.id, source.label] as const));
  const episodes = db.select().from(mediaItems).all().filter((row) => row.kind === "podcast_episode" && sources.has(row.sourceId));
  const result: Array<{ id: string; show_id: string; show: string; updated_at: string; ads_skipped: number; seconds_saved: number }> = [];
  for (const item of episodes) {
    const link = db.select().from(podcastSegmentLinks).where(eq(podcastSegmentLinks.mediaItemId, item.id)).get();
    if (!link?.record || link.state !== "ready") continue;
    try {
      const parsed = MediaSegmentsSchema.safeParse(JSON.parse(link.record));
      if (!parsed.success) continue;
      const ads = parsed.data.segments.filter((segment) => isAcceptedAdRange(segment));
      result.push({ id: item.id, show_id: item.sourceId, show: sources.get(item.sourceId)!, updated_at: link.updatedAt, ads_skipped: ads.length, seconds_saved: ads.reduce((sum, segment) => sum + Math.max(0, segment.endSec - segment.startSec), 0) });
    } catch { /* malformed local data contributes no time */ }
  }
  const now = Date.now();
  const played = householdAdTotals(new Set(episodes.map((row) => row.id)), now);
  const showIds = [...new Set([...result.map((row) => row.show_id), ...played.by_show.keys()])];
  const shows = showIds.map((showId) => {
    const rows = result.filter((row) => row.show_id === showId);
    return { show: sources.get(showId) ?? rows[0]?.show ?? "", show_id: showId, ads_skipped: rows.reduce((sum, row) => sum + row.ads_skipped, 0), seconds_saved: rows.reduce((sum, row) => sum + row.seconds_saved, 0), played_seconds: played.by_show.get(showId) ?? 0 };
  });
  const found = { seconds: result.reduce((sum, row) => sum + row.seconds_saved, 0), episodes: result.filter((row) => row.seconds_saved > 0).length };
  const aggregate = { played: { this_week: played.this_week, this_month: played.this_month, all_time: played.all_time, episodes: played.episodes }, found, this_week: result.filter((row) => Date.parse(row.updated_at) >= now - 7 * 86400000).reduce((sum, row) => sum + row.seconds_saved, 0), this_month: result.filter((row) => Date.parse(row.updated_at) >= now - 30 * 86400000).reduce((sum, row) => sum + row.seconds_saved, 0), household_seconds: result.reduce((sum, row) => sum + row.seconds_saved, 0) };
  if (mediaBandOf(person) !== "adult") return { ...aggregate, shows: [], episodes: [] };
  return { ...aggregate, shows, episodes: result };
}

/** "Analyse and skip ads" is offered to an adult for an episode of a followed show that nobody has analysed and that is not being prepared. */
export function canAnalyseEpisode(person: PersonRow, source: { paused: boolean; externalId: string | null }, planState: string, preparing: boolean): boolean {
  return mediaBandOf(person) === "adult" && !source.paused && !!source.externalId && ["not_processed", "queued", "processing", "offline", "unavailable"].includes(planState) && !preparing;
}

export function podcastSkipRowFields(mediaItemId: string, person: PersonRow, durationS: number | null = null): Record<string, string | boolean | number> {
  const item = db.select({ sourceId: mediaItems.sourceId, externalId: mediaItems.externalId }).from(mediaItems).where(eq(mediaItems.id, mediaItemId)).get();
  const source = item ? db.select({ kind: mediaSources.kind, paused: mediaSources.paused }).from(mediaSources).where(eq(mediaSources.id, item.sourceId)).get() : null;
  if (source?.kind !== "feed") return {};
  // AD-STATS-01: how much of the episode is ads (or how much was skipped), and the two buttons the rows' menus offer. Both answer from the saved plan, never the Stack.
  if (mediaBandOf(person) === "adult") autoPrepareEpisode(mediaItemId, { list: true });
  const fullPlan = skipPlanFor(mediaItemId, person) as { state: string; ranges?: Array<{ kind: string; startSec: number; endSec: number; status?: string; mode?: string }> };
  const info = episodeAdInfo(fullPlan, person.id, mediaItemId);
  const watch = episodeWatchStatus(mediaItemId);
  const adFields = {
    ad_line: adLineFor(info, durationS, person), can_play_clean: info.can_play_clean,
    ad_state: adStateOf(fullPlan.state, info, !!watch && watch.phase !== "ready"), ad_count: info.found_count, ad_stage: watch?.stage ?? "", ad_progress: typeof watch?.progress === "number" ? watch.progress : "",
    // A watch that says "ready" while Home holds no plan for the episode (the copy was never taken over) is not work in progress: Clean ads can ask again.
    can_analyse: canAnalyseEpisode(person, { paused: source.paused, externalId: item?.externalId ?? null }, fullPlan.state, !!watch && watch.phase !== "ready"),
  };
  // AD-SKIP-WATCH-01: an episode of a followed show with ad skipping On says where its preparation stands, in calm words.
  if (watch) {
    return {
      ...adFields,
      skip_badge: watch.label, skip_status: watch.label, skip_phase: watch.phase, skip_percent: watch.percent === null ? "" : String(watch.percent),
      skip_help: watch.phase === "failed" ? `${watch.reason ?? "The episode could not be made ready for ad skipping."} It still plays, without skipping.` : watch.phase === "ready" ? "Ads in this episode are found and will be skipped." : watch.phase === "waiting" && watch.reason ? `${watch.reason} It plays now, without skipping.` : "This episode is being made ready for ad skipping. It plays now, without skipping, until it is ready.",
      can_retry_skip: watch.can_retry,
    };
  }
  const plan = skipPlanFor(mediaItemId, person) as { state: string; reason?: string | null; ranges?: Array<{ id?: string; mode?: string; kind?: string; groupId?: string; status?: string }> };
  const skipped = new Set(plan.ranges?.filter((range) => range.mode === "skip" && !["held", "rejected"].includes(range.status ?? "") && ["ad", "sponsor", "bumper"].includes(range.kind ?? "")).map((range) => range.kind === "bumper" && range.groupId ? `bumper:${range.groupId}` : range.id) ?? []).size;
  const mode = plan.ranges?.some((range) => range.mode === "skip") ? "skip" : plan.ranges?.some((range) => range.mode === "mark") ? "mark" : "off";
  const needsReview = mediaBandOf(person) === "adult" && (plan.state === "not_processed" || plan.ranges?.some((range) => range.status === "held"));
  const skip_badge = ["queued", "processing"].includes(plan.state) ? "Processing" : ["offline", "unavailable"].includes(plan.state) ? "Will retry" : needsReview ? "Needs review" : plan.state === "nothing_found" ? "No ads found" : mode === "off" ? "Skipping off" : mode === "mark" ? "Ready" : skipped ? `${skipped} breaks skipped` : "No ads found";
  const skip_help = plan.state === "queued" || plan.state === "processing" ? "Stack is checking this saved episode. Keep listening while it runs." : plan.state === "offline" || plan.state === "unavailable" ? plan.reason ?? "Analysis will be tried again later. Playback is not affected." : plan.state === "not_processed" ? mediaBandOf(person) === "adult" ? "This episode has not been analyzed. Save a copy; an adult admin can add it to the processing queue." : "" : needsReview ? "Some detected ranges need review. Open this episode to confirm them or report a detection as wrong." : plan.state === "nothing_found" ? "Analysis finished without finding ad breaks. Nothing needs fixing." : mode === "off" ? "Break analysis is ready, but skipping is off. Change this in podcast skip settings." : mode === "mark" ? "Analysis is ready. Marked ranges stay visible and will not be skipped." : `${skipped} detected breaks will be skipped during playback.`;
  return { ...adFields, skip_badge, skip_help };
}

/** Called after a copy is saved or an episode arrives. Analysis is the Stack watch's job now (podcastWatch.ts): a show with ad skipping On is
 * registered with the Stack, which downloads and analyses on its own schedule, and Home adopts the finished copy. Off means nothing is analysed.
 * Kept as the one entry point the save and keep-rule paths call: it asks the watch to look again and never submits an analysis itself. */
export async function processPodcastCopy(mediaItemId: string, options: { idle?: boolean } = {}) {
  if (options.idle === false) return { state: "deferred" as const };
  const item = db.select().from(mediaItems).where(eq(mediaItems.id, mediaItemId)).get();
  if (!item || item.kind !== "podcast_episode") return { state: "not_processed" as const };
  const source = db.select().from(mediaSources).where(eq(mediaSources.id, item.sourceId)).get();
  if (!source || source.kind !== "feed" || source.paused || watchModeFor(source.id) !== "on") return { state: "not_processed" as const };
  void syncShowWatch(source.id);
  return { state: "watched" as const };
}

export function queuePodcastRows(sourceId: string) {
  return db.select({ item: mediaItems, link: podcastSegmentLinks }).from(mediaItems).leftJoin(podcastSegmentLinks, eq(podcastSegmentLinks.mediaItemId, mediaItems.id))
    .where(and(eq(mediaItems.sourceId, sourceId), eq(mediaItems.kind, "podcast_episode"), isNull(mediaItems.deletedAt)))
    .all().map(({ item, link }) => {
      const file = item.locFileId ? db.select().from(attachments).where(eq(attachments.id, item.locFileId)).get() : null;
      const shared = file ? db.select().from(podcastSegmentRecords).where(and(eq(podcastSegmentRecords.sha256, file.sha256), eq(podcastSegmentRecords.pipelineVersion, PODCAST_SEGMENT_PIPELINE_VERSION))).get() : null;
      const currentLink = file && link?.sha256 !== file.sha256 ? null : link;
      return { media_id: item.id, watch: episodeWatchStatus(item.id), state: shared?.state ?? currentLink?.state ?? "not_processed", reason: shared?.reason ?? currentLink?.reason ?? null, job_id: shared?.jobId ?? currentLink?.jobId ?? null, sha256: file?.sha256 ?? (link?.sha256.startsWith("pending:") ? null : link?.sha256) ?? null, updated_at: shared?.updatedAt ?? currentLink?.updatedAt ?? null };
    });
}

export function cancelPodcastProcessing(mediaItemId: string) {
  const item = db.select().from(mediaItems).where(eq(mediaItems.id, mediaItemId)).get();
  const link = db.select().from(podcastSegmentLinks).where(eq(podcastSegmentLinks.mediaItemId, mediaItemId)).get();
  if (!item || !link || !["queued", "processing"].includes(link.state)) return false;
  if (link.jobId) void getStackClient().cancelJob(link.jobId).catch(() => undefined);
  db.update(podcastSegmentLinks).set({ state: "not_processed", jobId: null, recordId: null, record: null, reason: null, updatedAt: new Date().toISOString() }).where(and(eq(podcastSegmentLinks.sha256, link.sha256), eq(podcastSegmentLinks.pipelineVersion, link.pipelineVersion))).run();
  if (!link.sha256.startsWith("pending:")) db.update(podcastSegmentRecords).set({ state: "not_processed", jobId: null, recordId: null, record: null, reason: null, updatedAt: new Date().toISOString() }).where(and(eq(podcastSegmentRecords.sha256, link.sha256), eq(podcastSegmentRecords.pipelineVersion, link.pipelineVersion))).run();
  return true;
}

export async function backfillPodcastShow(person: PersonRow, sourceId: string) {
  if (!isOwnerOrAdmin(person) || mediaBandOf(person) !== "adult") throw new Error("Only an adult admin can backfill podcast episodes.");
  const source = db.select().from(mediaSources).where(and(eq(mediaSources.id, sourceId), eq(mediaSources.kind, "feed"), isNull(mediaSources.deletedAt))).get();
  if (!source || source.paused) throw new Error("Follow the show before processing its episodes.");
  if (watchModeFor(sourceId) !== "on") throw new Error("Turn on ad skipping for this show first. Nothing is analysed while it is off.");
  const countValue = Number(getHouseholdSettingValue("podcasts.skip.backfill_latest") ?? 3);
  const count = Math.max(1, Math.min(20, Number.isInteger(countValue) ? countValue : 3));
  // The Stack's watch looks at the newest episodes by itself; this asks it to look right now.
  const checked = await checkShowNow(sourceId);
  if (!checked.ok) throw new Error(checked.error);
  const total = db.select({ id: mediaItems.id }).from(mediaItems).where(and(eq(mediaItems.sourceId, sourceId), eq(mediaItems.kind, "podcast_episode"), isNull(mediaItems.deletedAt))).all().length;
  return { queued: Math.min(count, total) };
}

export function acceptPodcastSegments(mediaItemId: string, sha256: string, recordId: string, value: unknown) {
  const parsed = MediaSegmentsSchema.safeParse(value);
  if (!parsed.success) return { ok: false as const, error: "The Stack returned an invalid segment record. Reprocess this saved episode." };
  if (parsed.data.fileSha256 !== sha256) return { ok: false as const, error: "The Stack returned segments for a different saved copy. Reprocess this episode." };
  const item = db.select().from(mediaItems).where(eq(mediaItems.id, mediaItemId)).get();
  const file = item?.locFileId ? db.select().from(attachments).where(eq(attachments.id, item.locFileId)).get() : null;
  const row = db.select().from(podcastSegmentRecords).where(and(eq(podcastSegmentRecords.sha256, sha256), eq(podcastSegmentRecords.pipelineVersion, PODCAST_SEGMENT_PIPELINE_VERSION))).get();
  if (!item || file && file.sha256 !== sha256 || !row) return { ok: false as const, error: "The saved episode changed during analysis. Reprocess its current copy." };
  if (parsed.data.producedBy.pipelineVersion !== row.pipelineVersion) return { ok: false as const, error: "The Stack returned an outdated segment analysis. Reprocess this saved episode." };
  db.update(podcastSegmentLinks).set({ state: parsed.data.segments.length ? "ready" : "nothing_found", recordId, record: JSON.stringify(parsed.data), reason: null, updatedAt: new Date().toISOString() }).where(eq(podcastSegmentLinks.mediaItemId, mediaItemId)).run();
  db.update(podcastSegmentRecords).set({ state: parsed.data.segments.length ? "ready" : "nothing_found", recordId, record: JSON.stringify(parsed.data), reason: null, updatedAt: new Date().toISOString() }).where(and(eq(podcastSegmentRecords.sha256, sha256), eq(podcastSegmentRecords.pipelineVersion, row.pipelineVersion))).run();
  return { ok: true as const };
}

export async function pollPodcastSegments(mediaItemId: string) {
  const row = db.select().from(podcastSegmentLinks).where(eq(podcastSegmentLinks.mediaItemId, mediaItemId)).get();
  if (!row?.jobId || !["queued", "processing"].includes(row.state)) return row?.state ?? "not_processed";
  try {
    const job = await getStackClient().job(row.jobId);
    if (job.state === "failed" || job.state === "cancelled") {
      db.update(podcastSegmentRecords).set({ state: "failed", reason: job.reason || "Stack segment analysis failed. Playback remains available; retry processing.", updatedAt: new Date().toISOString() }).where(and(eq(podcastSegmentRecords.sha256, row.sha256), eq(podcastSegmentRecords.pipelineVersion, row.pipelineVersion))).run();
      db.update(podcastSegmentLinks).set({ state: "failed", reason: job.reason || "Stack segment analysis failed. Playback remains available; retry processing.", updatedAt: new Date().toISOString() }).where(eq(podcastSegmentLinks.mediaItemId, mediaItemId)).run();
      return "offline";
    }
    if (job.state !== "done") return "processing";
    const result = job.result as ({ record_id?: string; recordId?: string; sha256?: string; record?: unknown; fileSha256?: string } & Record<string, unknown>) | null;
    const record = result?.record ?? result;
    const hash = result?.sha256 ?? result?.fileSha256 ?? (record && typeof record === "object" ? (record as { fileSha256?: string }).fileSha256 : undefined);
    const recordId = result?.record_id ?? result?.recordId ?? row.sha256;
    const version = record && typeof record === "object" ? (record as { producedBy?: { pipelineVersion?: string } }).producedBy?.pipelineVersion : undefined;
    if (version !== row.pipelineVersion || !result || typeof hash !== "string") {
      db.update(podcastSegmentRecords).set({ state: "failed", reason: "Stack returned a malformed or mismatched analysis record. Retry processing.", updatedAt: new Date().toISOString() }).where(and(eq(podcastSegmentRecords.sha256, row.sha256), eq(podcastSegmentRecords.pipelineVersion, row.pipelineVersion))).run();
      db.update(podcastSegmentLinks).set({ state: "failed", reason: "Stack returned a malformed or mismatched analysis record. Retry processing.", updatedAt: new Date().toISOString() }).where(eq(podcastSegmentLinks.mediaItemId, mediaItemId)).run();
      return "failed";
    }
    if (row.sha256.startsWith("pending:")) {
      const stamp = new Date().toISOString();
      db.insert(podcastSegmentRecords).values({ sha256: hash, pipelineVersion: row.pipelineVersion, state: "processing", recordId: null, jobId: row.jobId, record: null, reason: null, updatedAt: stamp }).onConflictDoNothing().run();
      db.update(podcastSegmentLinks).set({ sha256: hash, updatedAt: stamp }).where(eq(podcastSegmentLinks.mediaItemId, mediaItemId)).run();
      db.delete(podcastSegmentRecords).where(and(eq(podcastSegmentRecords.sha256, row.sha256), eq(podcastSegmentRecords.pipelineVersion, row.pipelineVersion))).run();
    } else if (hash !== row.sha256) {
      db.update(podcastSegmentRecords).set({ state: "failed", reason: "Stack analyzed bytes that do not match the submitted saved copy. Retry processing.", updatedAt: new Date().toISOString() }).where(and(eq(podcastSegmentRecords.sha256, row.sha256), eq(podcastSegmentRecords.pipelineVersion, row.pipelineVersion))).run();
      db.update(podcastSegmentLinks).set({ state: "failed", reason: "Stack analyzed bytes that do not match the submitted saved copy. Retry processing.", updatedAt: new Date().toISOString() }).where(eq(podcastSegmentLinks.mediaItemId, mediaItemId)).run();
      return "failed";
    }
    const accepted = acceptPodcastSegments(mediaItemId, hash, recordId, record);
    if (accepted.ok) return db.select().from(podcastSegmentRecords).where(and(eq(podcastSegmentRecords.sha256, hash), eq(podcastSegmentRecords.pipelineVersion, row.pipelineVersion))).get()?.state ?? "failed";
    const reason = accepted.error;
    db.update(podcastSegmentRecords).set({ state: "failed", reason, updatedAt: new Date().toISOString() }).where(and(eq(podcastSegmentRecords.sha256, hash), eq(podcastSegmentRecords.pipelineVersion, row.pipelineVersion))).run();
    db.update(podcastSegmentLinks).set({ state: "failed", reason, updatedAt: new Date().toISOString() }).where(eq(podcastSegmentLinks.mediaItemId, mediaItemId)).run();
    return "failed";
  } catch {
    db.update(podcastSegmentRecords).set({ state: "offline", reason: "Stack is offline while checking segment analysis. Playback remains available; try again later.", updatedAt: new Date().toISOString() }).where(and(eq(podcastSegmentRecords.sha256, row.sha256), eq(podcastSegmentRecords.pipelineVersion, row.pipelineVersion))).run();
    db.update(podcastSegmentLinks).set({ state: "offline", reason: "Stack is offline while checking segment analysis. Playback remains available; try again later.", updatedAt: new Date().toISOString() }).where(eq(podcastSegmentLinks.mediaItemId, mediaItemId)).run();
    return "offline";
  }
}

export async function correctPodcastSegment(mediaItemId: string, recordId: string, segmentId: string, rejected: boolean) {
  // Stack remains authoritative for segment truth; a correction is never rewritten locally.
  const link = db.select().from(podcastSegmentLinks).where(eq(podcastSegmentLinks.mediaItemId, mediaItemId)).get();
  if (!link || link.recordId !== recordId || !link.record) throw new Error("That segment is not part of this saved episode. Refresh the episode and try again.");
  const parsed = MediaSegmentsSchema.safeParse(JSON.parse(link.record));
  if (!parsed.success || !parsed.data.segments.some((segment) => segment.id === segmentId)) throw new Error("That segment is not part of this saved episode. Refresh the episode and try again.");
  const correct = getStackClient().correctMediaSegment;
  if (!correct) throw new Error("This Stack version cannot accept segment corrections. Update Stack and try again.");
  return correct(segmentId, rejected ? "rejected" : "confirmed");
}

export async function reportMissingPodcastAd(startSec: number, endSec: number) {
  if (!Number.isFinite(startSec) || !Number.isFinite(endSec) || startSec < 0 || endSec <= startSec) throw new Error("Choose a valid start and end time for the missed ad.");
  const submit = getStackClient().correctMediaSegment;
  if (!submit) throw new Error("This Stack version cannot accept segment corrections. Update Stack and try again.");
  return submit(`person-${randomUUID()}`, "confirmed", { range: { startSec, endSec } });
}

export type { MediaSegmentsRecord, MediaSegment };
