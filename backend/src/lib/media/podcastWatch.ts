// AD-SKIP-WATCH-01 (owner-approved 2026-11-28). Home's half of the Stack "watch" service. The Stack downloads, schedules, transcribes and
// detects; Home owns who follows what and who skips what. A show whose ad skipping is On is registered with the Stack by its feed address
// alone (no person, no setting per person). Off registers nothing and analyses nothing. When the Stack says an episode is ready, Home adopts
// the Stack's exact copy into the household file store and stores the segment record by that file hash, so the existing skip plan applies.
// Until then, and whenever skipping is Off, an episode streams live from the publisher with no skipping.
//
// AD-STATS-01: one more way in. An adult may ask for ONE episode of a followed show whose skipping is Off ("Analyse and skip ads"). That marks the
// episode `requested`; while a request is open the show is watched for that episode alone (no backfill, the slowest interval), and the watch is
// deleted again once the copy is adopted. Off still registers nothing by itself.
//
// A Stack that cannot be reached is not an alarm: the wish stays in `podcast_watches` and is retried with a growing pause.
import { and, eq, inArray, isNull } from "drizzle-orm";
import { MediaSegmentsSchema } from "@maipai/spec/media/ts/segments.js";
import { db } from "@/db";
import { attachments, mediaItems, mediaSources, people, podcastSegmentLinks, podcastSegmentRecords, podcastWatchEpisodes, podcastWatches } from "@/db/schema";
import { syncFileReferences } from "@/lib/fileContent";
import { nextHlc } from "@/lib/hlc";
import { trackBackgroundWork } from "@/lib/backgroundWork";
import { getFeed } from "@/lib/shelf/feedStore";
import { getHouseholdSettingValue, getSettingValueForPerson, setHouseholdSettingValue } from "@/lib/settings";
import { getStackClient } from "@/lib/stackEngine";
import { WATCH_INTERVALS, type StackWatchEpisode, type StackWatchEvent, type WatchInterval } from "@/lib/stack/watch";
import type { PersonRow } from "@/types";
import { mediaBandOf } from "./band";
import { createFetchedFileFromResponse, removeFetchedFile } from "./fetchedFiles";
import { PODCAST_SEGMENT_PIPELINE_VERSION } from "./podcastSegmentPolicy";

export type WatchMode = "on" | "off";
const MAX_COPY_BYTES = 400 * 1024 * 1024;

// ---- the mode: On or Off per show, with a household default -----------------------------------------------------------------------

const modeMap = (): Record<string, WatchMode> => {
  const raw = getHouseholdSettingValue("podcasts.skip.mode.shows");
  try {
    const parsed = JSON.parse(typeof raw === "string" ? raw : "{}") as Record<string, unknown>;
    return Object.fromEntries(Object.entries(parsed).filter(([, value]) => value === "on" || value === "off")) as Record<string, WatchMode>;
  } catch { return {}; }
};

/** The show's own choice, or null when it follows the household default. */
export const showModeOverride = (sourceId: string): WatchMode | null => modeMap()[sourceId] ?? null;

/** On or Off for a show: its own choice, else the household's On or Off. The household's `auto` (the default) means nothing is prepared for a show
 * that no one chose it for; a new follow by an adult who skips ads writes the show's own On (see `applyFollowDefault`). */
export function watchModeFor(sourceId: string): WatchMode {
  const own = showModeOverride(sourceId);
  if (own) return own;
  return getHouseholdSettingValue("podcasts.skip.mode") === "on" ? "on" : "off";
}

export function watchIntervalMin(): WatchInterval {
  const value = Number(getHouseholdSettingValue("podcasts.watch.interval_min"));
  return (WATCH_INTERVALS as readonly number[]).includes(value) ? value as WatchInterval : 60;
}

function backfillCount(): number {
  const value = Number(getHouseholdSettingValue("podcasts.skip.backfill_latest") ?? 3);
  return Number.isInteger(value) ? Math.max(0, Math.min(10, value)) : 3;
}

/** Has this adult chosen to skip ads? Their own `ad` choice, else the household's, and only an explicit "skip" counts (the built-in default is not a choice). */
export function adultSkipsAds(person: PersonRow): boolean {
  if (mediaBandOf(person) !== "adult") return false;
  const own = getSettingValueForPerson(person.id, "podcasts.skip.ad");
  if (own === "skip") return true;
  if (own === "mark" || own === "off") return false;
  return getHouseholdSettingValue("podcasts.skip.ad.default") === "skip";
}

/** A new follow: with the household on `auto` and no choice for this show yet, it starts On only when an adult who skips ads follows it. */
export function applyFollowDefault(actor: PersonRow, sourceId: string): WatchMode {
  if (showModeOverride(sourceId)) return watchModeFor(sourceId);
  if (getHouseholdSettingValue("podcasts.skip.mode") !== "auto") return watchModeFor(sourceId);
  const mode: WatchMode = adultSkipsAds(actor) ? "on" : "off";
  if (mode === "on") setShowMode(sourceId, "on");
  return mode;
}

/** Writes the show's own choice (`null` returns it to the household default) and queues the Stack to catch up. */
export function setShowMode(sourceId: string, mode: WatchMode | null): void {
  const next = modeMap();
  if (mode) next[sourceId] = mode; else delete next[sourceId];
  setHouseholdSettingValue("podcasts.skip.mode.shows", JSON.stringify(next));
  queueWatchReconcile();
}

/** Drops a removed show's own choice from the map; the household setting is rewritten only when the show had one. */
export function forgetShowMode(sourceId: string): void {
  const next = modeMap();
  if (!(sourceId in next)) return;
  delete next[sourceId];
  setHouseholdSettingValue("podcasts.skip.mode.shows", JSON.stringify(next));
}

// ---- which shows should be watched -------------------------------------------------------------------------------------------------

interface Wanted { sourceId: string; feedUrl: string; onDemand?: boolean }

function followedFeedShows(): Array<{ sourceId: string; feedUrl: string }> {
  const out: Array<{ sourceId: string; feedUrl: string }> = [];
  for (const row of db.select().from(mediaSources).where(and(eq(mediaSources.kind, "feed"), isNull(mediaSources.deletedAt))).all()) {
    if (row.paused || !row.feedId) continue;
    const feed = getFeed(row.feedId);
    if (feed) out.push({ sourceId: row.id, feedUrl: feed.url });
  }
  return out;
}

// ---- one episode asked for by a person (AD-STATS-01) -------------------------------------------------------------------------------

const DAY_MS = 86_400_000;
/** A request that failed stays a day (so "Try again" is there), any other a week; then it is forgotten and the show's watch can go. */
function requestIsOpen(row: { requested: boolean; state: string; updatedAt: string }): boolean {
  if (!row.requested) return false;
  const age = Date.now() - Date.parse(row.updatedAt);
  return Number.isFinite(age) ? age < (row.state === "failed" ? DAY_MS : 7 * DAY_MS) : false;
}
const openRequests = () => db.select().from(podcastWatchEpisodes).where(eq(podcastWatchEpisodes.requested, true)).all().filter(requestIsOpen);
const requestedSources = (): Set<string> => new Set(openRequests().map((row) => row.sourceId));

/** Forget requests nobody is waiting for any more (they stop holding a watch open). */
function expireRequests(): void {
  for (const row of db.select().from(podcastWatchEpisodes).where(eq(podcastWatchEpisodes.requested, true)).all()) {
    if (!requestIsOpen(row)) db.update(podcastWatchEpisodes).set({ requested: false }).where(and(eq(podcastWatchEpisodes.sourceId, row.sourceId), eq(podcastWatchEpisodes.guid, row.guid))).run();
  }
}

const wantedNow = (): Wanted[] => {
  const asked = requestedSources();
  const out: Wanted[] = [];
  for (const show of followedFeedShows()) {
    if (watchModeFor(show.sourceId) === "on") out.push({ ...show, onDemand: false });
    else if (asked.has(show.sourceId)) out.push({ ...show, onDemand: true });
  }
  return out;
};

const CALM_WAIT = "The Stack is not answering just now. This will start by itself when it is back.";
const now = () => new Date().toISOString();

function stackWatchApi() {
  const client = getStackClient();
  if (!client.registerWatch || !client.watchStatus || !client.deleteWatch) throw new Error("This Stack does not prepare episodes yet. Update the Stack to use it.");
  return client as typeof client & Required<Pick<typeof client, "registerWatch" | "watchStatus" | "deleteWatch">>;
}

// ---- reconcile: make the Stack's list of watches match what Home wants -------------------------------------------------------------

let reconciling: Promise<ReconcileResult> | null = null;
let reconcileAgain = false;
const nextTry = new Map<string, number>();
export interface ReconcileResult { registered: number; deleted: number; waiting: number }

const pauseMs = (attempts: number): number => Math.min(15 * 60_000, 30_000 * 2 ** Math.max(0, attempts - 1));

/** Make the watches match the shows: register the ones that should be watched, delete the ones that should not. One run at a time; a request that
 * arrives meanwhile runs again straight after. Calls the Stack only when there is something to do. */
export function reconcileWatches(opts: { force?: boolean } = {}): Promise<ReconcileResult> {
  if (reconciling) { reconcileAgain = true; return reconciling; }
  reconciling = trackBackgroundWork((async () => {
    let result = await reconcileOnce(opts.force === true);
    while (reconcileAgain) { reconcileAgain = false; result = await reconcileOnce(true); }
    return result;
  })().finally(() => { reconciling = null; }));
  return reconciling;
}

/** Fire and forget: used where a person follows, unfollows, pauses or changes a show's mode. Never throws, never delays the request. */
export function queueWatchReconcile(): void {
  void trackBackgroundWork(new Promise<void>((resolve) => {
    setTimeout(() => { void reconcileWatches({ force: true }).catch(() => undefined).finally(resolve); }, 0);
  }));
}

async function reconcileOnce(force: boolean): Promise<ReconcileResult> {
  const result: ReconcileResult = { registered: 0, deleted: 0, waiting: 0 };
  expireRequests();
  const wanted = new Map(wantedNow().map((show) => [show.feedUrl, show]));
  const stamp = now();
  // A show watched only because a person asked for one episode looks at nothing else: no backfill, the slowest interval.
  const intervalOf = (show: Wanted): WatchInterval => show.onDemand ? 1440 : watchIntervalMin();
  const backfillOf = (show: Wanted): number => show.onDemand ? 0 : backfillCount();
  const rows = db.select().from(podcastWatches).all();
  for (const row of rows) if (row.want === "on" && !wanted.has(row.feedUrl)) db.update(podcastWatches).set({ want: "off", attempts: 0, updatedAt: stamp }).where(eq(podcastWatches.feedUrl, row.feedUrl)).run();
  for (const [feedUrl, show] of wanted) {
    const row = rows.find((entry) => entry.feedUrl === feedUrl);
    const interval = intervalOf(show), backfill = backfillOf(show);
    if (!row) db.insert(podcastWatches).values({ feedUrl, sourceId: show.sourceId, want: "on", intervalMin: interval, backfill, updatedAt: stamp }).run();
    else if (row.want !== "on" || row.intervalMin !== interval || row.sourceId !== show.sourceId || row.backfill !== backfill) {
      db.update(podcastWatches).set({ want: "on", sourceId: show.sourceId, intervalMin: interval, backfill, attempts: 0, ...(row.want !== "on" || row.backfill !== backfill ? { registeredInterval: null } : {}), updatedAt: stamp }).where(eq(podcastWatches.feedUrl, feedUrl)).run();
    }
  }
  for (const row of db.select().from(podcastWatches).all()) {
    const due = row.want === "on" ? row.registeredInterval !== row.intervalMin || !row.stackWatchId : true;
    if (!due) continue;
    if (!force && (nextTry.get(row.feedUrl) ?? 0) > Date.now()) { result.waiting++; continue; }
    try {
      const api = stackWatchApi();
      if (row.want === "on") {
        const watch = await api.registerWatch({ feedUrl: row.feedUrl, intervalMin: row.intervalMin as WatchInterval, backfill: row.backfill });
        db.update(podcastWatches).set({ stackWatchId: watch.id, registeredInterval: row.intervalMin, attempts: 0, lastError: null, updatedAt: now() }).where(eq(podcastWatches.feedUrl, row.feedUrl)).run();
        nextTry.delete(row.feedUrl);
        result.registered++;
      } else {
        const id = row.stackWatchId ?? (await api.watchStatus(row.feedUrl))?.watch.id ?? null;
        if (id) await api.deleteWatch(id);
        if (row.sourceId) db.delete(podcastWatchEpisodes).where(eq(podcastWatchEpisodes.sourceId, row.sourceId)).run();
        db.delete(podcastWatches).where(eq(podcastWatches.feedUrl, row.feedUrl)).run();
        nextTry.delete(row.feedUrl);
        result.deleted++;
      }
    } catch (error) {
      const attempts = row.attempts + 1;
      db.update(podcastWatches).set({ attempts, lastError: error instanceof Error && /does not prepare/.test(error.message) ? error.message : CALM_WAIT, updatedAt: now() }).where(eq(podcastWatches.feedUrl, row.feedUrl)).run();
      nextTry.set(row.feedUrl, Date.now() + pauseMs(attempts));
      result.waiting++;
    }
  }
  return result;
}

/** Test-only: forget the pauses between tries and the in-flight guards. */
export function __resetPodcastWatchForTests(): void { nextTry.clear(); reconcileAgain = false; syncing.clear(); adopting.clear(); }

// ---- sync: read what the Stack says about each watched episode ----------------------------------------------------------------------

const itemFor = (sourceId: string, guid: string, enclosureUrl?: string | null) =>
  db.select().from(mediaItems).where(and(eq(mediaItems.sourceId, sourceId), eq(mediaItems.externalId, guid), isNull(mediaItems.deletedAt))).get()
  ?? (enclosureUrl ? db.select().from(mediaItems).where(and(eq(mediaItems.sourceId, sourceId), eq(mediaItems.locUrl, enclosureUrl), isNull(mediaItems.deletedAt))).get() : undefined);

function storeEpisode(sourceId: string, episode: Pick<StackWatchEpisode, "guid" | "state"> & Partial<StackWatchEpisode>): void {
  const item = itemFor(sourceId, episode.guid, episode.enclosureUrl);
  const prior = db.select().from(podcastWatchEpisodes).where(and(eq(podcastWatchEpisodes.sourceId, sourceId), eq(podcastWatchEpisodes.guid, episode.guid))).get();
  const sha = episode.fileSha256 ?? prior?.fileSha256 ?? null;
  const values = {
    mediaItemId: item?.id ?? prior?.mediaItemId ?? null, enclosureUrl: episode.enclosureUrl ?? prior?.enclosureUrl ?? null, state: episode.state,
    percent: episode.percent === undefined || episode.percent === null ? null : Math.max(0, Math.min(100, Math.round(episode.percent))),
    fileSha256: sha, reason: episode.reason ?? null, fixAction: episode.fix?.action ?? null,
    // A copy adopted for this exact file stays adopted; a retry (state back to a running one) starts over.
    adopted: prior?.adopted === true && prior.fileSha256 === sha && episode.state === "ready", updatedAt: now(),
  };
  if (prior) db.update(podcastWatchEpisodes).set(values).where(and(eq(podcastWatchEpisodes.sourceId, sourceId), eq(podcastWatchEpisodes.guid, episode.guid))).run();
  else db.insert(podcastWatchEpisodes).values({ sourceId, guid: episode.guid, ...values }).run();
}

const syncing = new Map<string, Promise<void>>();

/** Read the Stack's view of one show's watch and adopt every ready episode. Safe to call often; one run per show at a time. */
export function syncShowWatch(sourceId: string): Promise<void> {
  const running = syncing.get(sourceId);
  if (running) return running;
  const run = trackBackgroundWork(syncOnce(sourceId).catch(() => undefined).finally(() => { syncing.delete(sourceId); }));
  syncing.set(sourceId, run);
  return run;
}

async function syncOnce(sourceId: string): Promise<void> {
  const row = db.select().from(podcastWatches).where(and(eq(podcastWatches.sourceId, sourceId), eq(podcastWatches.want, "on"))).get();
  if (!row?.stackWatchId) return;
  let status;
  try { status = await stackWatchApi().watchStatus(row.feedUrl); }
  catch { db.update(podcastWatches).set({ lastError: CALM_WAIT, updatedAt: now() }).where(eq(podcastWatches.feedUrl, row.feedUrl)).run(); return; }
  if (!status) {
    // The Stack has no watch for this address (it was reset): register again on the next reconcile.
    db.update(podcastWatches).set({ stackWatchId: null, registeredInterval: null, updatedAt: now() }).where(eq(podcastWatches.feedUrl, row.feedUrl)).run();
    queueWatchReconcile();
    return;
  }
  db.update(podcastWatches).set({ stackWatchId: status.watch.id, lastSyncAt: now(), lastError: null, attempts: 0, updatedAt: now() }).where(eq(podcastWatches.feedUrl, row.feedUrl)).run();
  for (const episode of status.episodes) storeEpisode(sourceId, episode);
  // An episode a person asked for that the Stack left aside as an older one is started now (the Stack accepts that since its retry takes skipped episodes), so an
  // ask made before, or while the Stack was away, never waits for ever.
  const client = getStackClient();
  if (client.retryWatchEpisode) {
    const asked = db.select().from(podcastWatchEpisodes).where(and(eq(podcastWatchEpisodes.sourceId, sourceId), eq(podcastWatchEpisodes.requested, true), eq(podcastWatchEpisodes.state, "skipped"))).all();
    for (const entry of asked) {
      try {
        await client.retryWatchEpisode(status.watch.id, entry.guid);
        db.update(podcastWatchEpisodes).set({ state: "queued", percent: null, reason: null, fixAction: null, adopted: false, updatedAt: now() }).where(and(eq(podcastWatchEpisodes.sourceId, sourceId), eq(podcastWatchEpisodes.guid, entry.guid))).run();
      } catch { /* an older Stack refuses; the ask stays and is tried again at the next sync */ }
    }
  }
  await adoptReadyEpisodes(sourceId);
}

export async function syncAllWatches(): Promise<void> {
  const rows = db.select().from(podcastWatches).where(eq(podcastWatches.want, "on")).all();
  for (const row of rows) if (row.sourceId) await syncShowWatch(row.sourceId);
}

/** A `watch.episode` or `watch.checked` frame from the Stack's event feed: record the change at once, and read the whole watch when something finished or is new. */
export async function applyWatchEvent(event: StackWatchEvent): Promise<void> {
  const row = db.select().from(podcastWatches).where(and(eq(podcastWatches.feedUrl, event.data.feedUrl), eq(podcastWatches.want, "on"))).get();
  if (!row?.sourceId) return;
  if (event.type === "watch.checked") { if ((event.data.newEpisodes ?? 0) > 0) await syncShowWatch(row.sourceId); return; }
  const { guid, state, percent, fileSha256, reason } = event.data;
  const prior = db.select().from(podcastWatchEpisodes).where(and(eq(podcastWatchEpisodes.sourceId, row.sourceId), eq(podcastWatchEpisodes.guid, guid))).get();
  if (!prior || state === "ready" || state === "failed") { await syncShowWatch(row.sourceId); return; }
  storeEpisode(row.sourceId, { guid, state, percent, fileSha256, reason, fix: prior.fixAction ? { label: "Try again", action: prior.fixAction } : null });
}

// ---- adopt: the Stack's copy becomes the household's copy ---------------------------------------------------------------------------

const adopting = new Set<string>();

async function adoptReadyEpisodes(sourceId: string): Promise<void> {
  const ready = db.select().from(podcastWatchEpisodes).where(and(eq(podcastWatchEpisodes.sourceId, sourceId), eq(podcastWatchEpisodes.state, "ready"), eq(podcastWatchEpisodes.adopted, false))).all();
  for (const row of ready) await adoptEpisode(sourceId, row.guid);
}

/** Put the Stack's copy of a ready episode in the household file store (origin fetched, so the skip plan by file hash applies) and store its segment record.
 * Returns what happened; "waiting" means Home does not have the episode yet or the Stack has no record yet, and the next sync tries again. */
export async function adoptEpisode(sourceId: string, guid: string): Promise<"adopted" | "kept_own_copy" | "waiting" | "failed"> {
  const key = `${sourceId}:${guid}`;
  if (adopting.has(key)) return "waiting";
  adopting.add(key);
  try {
    const row = db.select().from(podcastWatchEpisodes).where(and(eq(podcastWatchEpisodes.sourceId, sourceId), eq(podcastWatchEpisodes.guid, guid))).get();
    const sha = row?.fileSha256;
    if (!row || row.state !== "ready" || !sha) return "waiting";
    const item = itemFor(sourceId, guid, row.enclosureUrl);
    const source = db.select().from(mediaSources).where(and(eq(mediaSources.id, sourceId), isNull(mediaSources.deletedAt))).get();
    if (!item || !source || source.paused || (watchModeFor(sourceId) !== "on" && !requestIsOpen(row))) return "waiting";
    const mark = (set: Partial<typeof podcastWatchEpisodes.$inferInsert>) => db.update(podcastWatchEpisodes).set({ mediaItemId: item.id, updatedAt: now(), ...set }).where(and(eq(podcastWatchEpisodes.sourceId, sourceId), eq(podcastWatchEpisodes.guid, guid))).run();
    const client = getStackClient();
    if (!client.fetchSegmentSource || !client.segmentRecord) return "waiting";
    let file = item.locFileId ? db.select().from(attachments).where(eq(attachments.id, item.locFileId)).get() : undefined;
    if (!(file && file.sha256 === sha && file.origin === "fetched")) {
      // A copy a person saved on purpose stays theirs; only an automatic copy (or none) is replaced by the Stack's.
      if (file && file.provenance !== "podcast:auto") { mark({ adopted: true, requested: false }); return "kept_own_copy"; }
      const owner = source.ownerPersonId ? db.select().from(people).where(eq(people.id, source.ownerPersonId)).get() : undefined;
      if (!owner) return "waiting";
      const response = await client.fetchSegmentSource(sha);
      const header = (response.headers.get("content-type") ?? "").split(";")[0]!.trim().toLowerCase();
      const mediaType = /^(audio|video)\//.test(header) ? header : item.mediaType;
      const stored = await createFetchedFileFromResponse(owner, { mediaType, mediaSourceId: source.id, note: "podcast:auto" }, response, MAX_COPY_BYTES);
      if (!stored.ok) { mark({ state: "failed", reason: stored.status === 403 ? "There is no room to keep this episode for ad skipping. Free some space, then try again." : "Home could not keep this episode's copy. Try again.", fixAction: "retry" }); return "failed"; }
      if (stored.value.sha256 !== sha) {
        if (!db.select({ id: mediaItems.id }).from(mediaItems).where(eq(mediaItems.locFileId, stored.value.id)).get()) removeFetchedFile(stored.value.id);
        mark({ state: "failed", reason: "The copy did not match what the Stack checked. Try again.", fixAction: "retry" });
        return "failed";
      }
      const current = db.select().from(mediaItems).where(eq(mediaItems.id, item.id)).get();
      if (!current || current.deletedAt || (current.locFileId && current.locFileId !== item.locFileId)) return "waiting";
      const previous = item.locFileId;
      db.update(mediaItems).set({ locFileId: stored.value.id, size: stored.value.size, fingerprint: sha, mediaType, hlc: nextHlc() }).where(eq(mediaItems.id, item.id)).run();
      syncFileReferences(stored.value.id);
      if (previous && previous !== stored.value.id && !db.select({ id: mediaItems.id }).from(mediaItems).where(eq(mediaItems.locFileId, previous)).get()) removeFetchedFile(previous);
      file = db.select().from(attachments).where(eq(attachments.id, stored.value.id)).get();
    }
    const record = await client.segmentRecord(sha);
    if (!record) return "waiting";
    const accepted = storeSegmentRecord(item.id, sha, record);
    if (!accepted.ok) { mark({ state: "failed", reason: accepted.error, fixAction: "retry" }); return "failed"; }
    // The person's request is answered; with the show's skipping Off, the watch opened for it can now be closed.
    mark({ adopted: true, requested: false });
    if (row.requested && watchModeFor(sourceId) !== "on") queueWatchReconcile();
    return "adopted";
  } catch {
    return "waiting";
  } finally {
    adopting.delete(key);
  }
}

/** Store the Stack's segment record under the copy's file hash and link it to the episode, as the skip plan reads it. */
function storeSegmentRecord(mediaItemId: string, sha: string, value: unknown): { ok: true } | { ok: false; error: string } {
  const parsed = MediaSegmentsSchema.safeParse(value);
  if (!parsed.success || parsed.data.fileSha256 !== sha) return { ok: false, error: "The Stack's ad analysis could not be read. Try again." };
  if (parsed.data.producedBy.pipelineVersion !== PODCAST_SEGMENT_PIPELINE_VERSION) return { ok: false, error: "The Stack's ad analysis is from a different version than Home reads. Update Home and the Stack, then try again." };
  const stamp = now();
  const state = parsed.data.segments.length ? "ready" : "nothing_found";
  const record = JSON.stringify(parsed.data);
  db.insert(podcastSegmentRecords).values({ sha256: sha, pipelineVersion: PODCAST_SEGMENT_PIPELINE_VERSION, state, recordId: sha, jobId: null, record, reason: null, updatedAt: stamp })
    .onConflictDoUpdate({ target: [podcastSegmentRecords.sha256, podcastSegmentRecords.pipelineVersion], set: { state, recordId: sha, record, reason: null, updatedAt: stamp } }).run();
  db.insert(podcastSegmentLinks).values({ mediaItemId, sha256: sha, pipelineVersion: PODCAST_SEGMENT_PIPELINE_VERSION, state, recordId: sha, jobId: null, record, reason: null, updatedAt: stamp })
    .onConflictDoUpdate({ target: podcastSegmentLinks.mediaItemId, set: { sha256: sha, pipelineVersion: PODCAST_SEGMENT_PIPELINE_VERSION, state, recordId: sha, jobId: null, record, reason: null, updatedAt: stamp } }).run();
  return { ok: true };
}

// ---- what a screen shows ------------------------------------------------------------------------------------------------------------

export type WatchPhase = "waiting" | "downloading" | "listening" | "finding" | "ready" | "failed";
/** `stage` is the step in plain words (Waiting, Downloading, Transcribing, Finding ads) and `progress` how far along the whole job is (0 to 100, null when unknown): the broom's ring. */
export interface EpisodeWatchStatus { phase: WatchPhase; label: string; percent: number | null; can_retry: boolean; reason: string | null; stage?: string; progress?: number | null }

/** Downloading is the first quarter, transcribing the next 60%, finding ads the last 15%. */
const STAGE_SPAN: Record<string, readonly [string, number, number]> = { waiting: ["Waiting", 0, 0], downloading: ["Downloading", 0, 25], listening: ["Transcribing", 25, 85], finding: ["Finding ads", 85, 100] };
function withStage(status: EpisodeWatchStatus): EpisodeWatchStatus {
  const span = STAGE_SPAN[status.phase];
  if (!span) return status;
  const [stage, from, to] = span;
  const progress = status.phase === "waiting" ? 0 : status.percent === null ? (status.phase === "finding" ? from : null) : Math.round(from + (to - from) * Math.min(100, Math.max(0, status.percent)) / 100);
  return { ...status, stage, progress };
}

const withPercent = (text: string, percent: number | null | undefined) => (percent === null || percent === undefined ? text : `${text} ${percent}%`);

/** Calm wording for one episode of a followed show with ad skipping On; null for anything else (Off, not followed, not one of the newest episodes). */
export function statusOfRow(row: { state: string; percent: number | null; reason: string | null; fixAction: string | null; adopted: boolean; requested?: boolean }): EpisodeWatchStatus | null {
  const status = statusOfRowRaw(row);
  return status ? withStage(status) : null;
}
function statusOfRowRaw(row: { state: string; percent: number | null; reason: string | null; fixAction: string | null; adopted: boolean; requested?: boolean }): EpisodeWatchStatus | null {
  switch (row.state) {
    // An episode a person asked for that the Stack has listed but not started yet is simply waiting.
    case "skipped": return row.requested ? { phase: "waiting", label: "Waiting", percent: null, can_retry: false, reason: null } : null;
    case "queued": return { phase: "waiting", label: "Waiting", percent: null, can_retry: false, reason: null };
    case "downloading": return { phase: "downloading", label: withPercent("Downloading", row.percent), percent: row.percent, can_retry: false, reason: null };
    case "transcribing": return { phase: "listening", label: withPercent("Listening for ads", row.percent), percent: row.percent, can_retry: false, reason: null };
    case "detecting": return { phase: "finding", label: "Finding ads", percent: row.percent, can_retry: false, reason: null };
    case "ready": return row.adopted ? { phase: "ready", label: "Ready", percent: 100, can_retry: false, reason: null } : { phase: "finding", label: "Finding ads", percent: null, can_retry: false, reason: null };
    case "failed": return { phase: "failed", label: "Couldn't finish", percent: null, can_retry: true, reason: row.reason };
    default: return null;
  }
}

/** The status of one episode, for rows, the episode page, Downloads and the mini player. */
export function episodeWatchStatus(mediaItemId: string): EpisodeWatchStatus | null {
  const row = db.select().from(podcastWatchEpisodes).where(eq(podcastWatchEpisodes.mediaItemId, mediaItemId)).get();
  if (!row || (watchModeFor(row.sourceId) !== "on" && !requestIsOpen(row))) return null;
  const source = db.select({ paused: mediaSources.paused, deletedAt: mediaSources.deletedAt }).from(mediaSources).where(eq(mediaSources.id, row.sourceId)).get();
  if (!source || source.paused || source.deletedAt) return null;
  return statusOfRow(row);
}

/** One line per show for Settings: whether ad skipping is prepared, and a calm note when the Stack could not be told yet. */
export function showWatchState(sourceId: string): { mode: WatchMode; own: WatchMode | null; note: string | null; episodes: number; ready: number } {
  const row = db.select().from(podcastWatches).where(eq(podcastWatches.sourceId, sourceId)).get();
  const eps = db.select().from(podcastWatchEpisodes).where(eq(podcastWatchEpisodes.sourceId, sourceId)).all();
  return { mode: watchModeFor(sourceId), own: showModeOverride(sourceId), note: row?.lastError ?? null, episodes: eps.length, ready: eps.filter((entry) => entry.state === "ready" && entry.adopted).length };
}

/** Episodes of followed On shows that are still getting ready, or could not finish (the Downloads page's "Getting ready" list). */
export function episodesInProgress(sourceIds: readonly string[]): string[] {
  if (!sourceIds.length) return [];
  return db.select().from(podcastWatchEpisodes).where(and(inArray(podcastWatchEpisodes.sourceId, [...sourceIds]), inArray(podcastWatchEpisodes.state, ["queued", "downloading", "transcribing", "detecting", "failed", "skipped"]))).all()
    .filter((row) => row.mediaItemId && (row.state === "skipped" ? requestIsOpen(row) : watchModeFor(row.sourceId) === "on" || requestIsOpen(row))).map((row) => row.mediaItemId!);
}

/** "Try again" on a failed episode: the Stack requeues it and Home reads the new state. */
export async function retryWatchEpisode(mediaItemId: string): Promise<{ ok: true } | { ok: false; error: string }> {
  const row = db.select().from(podcastWatchEpisodes).where(eq(podcastWatchEpisodes.mediaItemId, mediaItemId)).get();
  const watch = row ? db.select().from(podcastWatches).where(eq(podcastWatches.sourceId, row.sourceId)).get() : undefined;
  if (!row || !watch?.stackWatchId || row.state !== "failed") return { ok: false, error: "That episode is not waiting for a retry." };
  const client = getStackClient();
  if (!client.retryWatchEpisode) return { ok: false, error: "This Stack cannot retry an episode yet. Update the Stack and try again." };
  try { await client.retryWatchEpisode(watch.stackWatchId, row.guid); }
  catch { return { ok: false, error: "The Stack is not answering just now. Try again in a minute." }; }
  db.update(podcastWatchEpisodes).set({ state: "queued", percent: null, reason: null, fixAction: null, adopted: false, updatedAt: now() }).where(and(eq(podcastWatchEpisodes.sourceId, row.sourceId), eq(podcastWatchEpisodes.guid, row.guid))).run();
  void syncShowWatch(row.sourceId);
  return { ok: true };
}

/** AD-STATS-01: "Analyse and skip ads" for one episode of a followed show. Marks the episode as asked for, opens the watch for it if the show's skipping is
 * Off, and asks the Stack to take that one episode. A Stack that is away is not an error: the wish stays and is retried by the loop. */
export async function requestEpisodeAnalysis(mediaItemId: string): Promise<{ ok: true; waiting: boolean } | { ok: false; error: string }> {
  const item = db.select().from(mediaItems).where(and(eq(mediaItems.id, mediaItemId), isNull(mediaItems.deletedAt))).get();
  if (!item || item.kind !== "podcast_episode") return { ok: false, error: "That episode is not available." };
  const source = db.select().from(mediaSources).where(and(eq(mediaSources.id, item.sourceId), isNull(mediaSources.deletedAt))).get();
  if (!source || source.kind !== "feed" || source.paused || !source.feedId) return { ok: false, error: "Follow this show first, then ads can be found in its episodes." };
  if (!item.externalId) return { ok: false, error: "This episode has no identifier from its publisher, so ads cannot be found in it." };
  const guid = item.externalId;
  const prior = db.select().from(podcastWatchEpisodes).where(and(eq(podcastWatchEpisodes.sourceId, source.id), eq(podcastWatchEpisodes.guid, guid))).get();
  if (prior?.adopted && prior.state === "ready") return { ok: true, waiting: false };
  const stamp = now();
  if (prior) db.update(podcastWatchEpisodes).set({ requested: true, mediaItemId: item.id, updatedAt: stamp }).where(and(eq(podcastWatchEpisodes.sourceId, source.id), eq(podcastWatchEpisodes.guid, guid))).run();
  else db.insert(podcastWatchEpisodes).values({ sourceId: source.id, guid, mediaItemId: item.id, enclosureUrl: item.locUrl ?? null, state: "queued", percent: null, adopted: false, requested: true, updatedAt: stamp }).run();
  await reconcileWatches({ force: true });
  const watch = db.select().from(podcastWatches).where(and(eq(podcastWatches.sourceId, source.id), eq(podcastWatches.want, "on"))).get();
  if (!watch?.stackWatchId) return { ok: true, waiting: true };
  const client = getStackClient();
  try {
    // The Stack lists the feed's episodes at its own check; ask it to look now, read what it listed, and take this one if it left it aside.
    await client.checkWatch?.(watch.stackWatchId);
    await syncShowWatch(source.id);
    const listed = db.select().from(podcastWatchEpisodes).where(and(eq(podcastWatchEpisodes.sourceId, source.id), eq(podcastWatchEpisodes.guid, guid))).get();
    if (listed && (listed.state === "skipped" || listed.state === "failed") && client.retryWatchEpisode) {
      await client.retryWatchEpisode(watch.stackWatchId, guid);
      db.update(podcastWatchEpisodes).set({ state: "queued", percent: null, reason: null, fixAction: null, adopted: false, updatedAt: now() }).where(and(eq(podcastWatchEpisodes.sourceId, source.id), eq(podcastWatchEpisodes.guid, guid))).run();
    }
  } catch { return { ok: true, waiting: true }; }
  void syncShowWatch(source.id);
  return { ok: true, waiting: false };
}

/** "Check now" for a show (the admin's backfill button): the watch looks for new episodes at once. */
export async function checkShowNow(sourceId: string): Promise<{ ok: true } | { ok: false; error: string }> {
  await reconcileWatches({ force: true });
  const watch = db.select().from(podcastWatches).where(and(eq(podcastWatches.sourceId, sourceId), eq(podcastWatches.want, "on"))).get();
  if (!watch?.stackWatchId) return { ok: false, error: watch ? CALM_WAIT : "Turn on ad skipping for this show first." };
  const client = getStackClient();
  try { await client.checkWatch?.(watch.stackWatchId); } catch { return { ok: false, error: "The Stack is not answering just now. Try again in a minute." }; }
  void syncShowWatch(sourceId);
  return { ok: true };
}

// ---- the running loop (started once by index.ts) -----------------------------------------------------------------------------------

/** Keeps the Stack's watches matching the shows, reads their progress, and listens to the Stack's event feed for faster updates. Returns a stopper. */
export function startPodcastWatchSync(opts: { tickMs?: number } = {}): () => void {
  const tickMs = opts.tickMs ?? 20_000;
  let stopped = false;
  const controller = new AbortController();
  let ticks = 0;
  const tick = async () => {
    ticks++;
    await reconcileWatches().catch(() => undefined);
    const busy = db.select({ id: podcastWatchEpisodes.guid }).from(podcastWatchEpisodes).where(inArray(podcastWatchEpisodes.state, ["queued", "downloading", "transcribing", "detecting"])).limit(1).all().length > 0;
    // Progress comes by events; this is the safety net, quick while something runs and slow otherwise.
    if (busy || ticks % 15 === 1) await syncAllWatches().catch(() => undefined);
  };
  const timer = setInterval(() => { void tick(); }, tickMs);
  (timer as { unref?: () => void }).unref?.();
  void tick();
  const listen = async () => {
    let pause = 5_000;
    while (!stopped) {
      try {
        const client = getStackClient();
        if (client.watchEvents && db.select({ f: podcastWatches.feedUrl }).from(podcastWatches).where(eq(podcastWatches.want, "on")).limit(1).all().length) {
          await client.watchEvents((event) => { void applyWatchEvent(event).catch(() => undefined); }, { signal: controller.signal });
          pause = 5_000;
        }
      } catch { pause = Math.min(pause * 2, 120_000); }
      await new Promise<void>((resolve) => { const t = setTimeout(resolve, stopped ? 0 : pause); (t as { unref?: () => void }).unref?.(); });
    }
  };
  void listen();
  return () => { stopped = true; controller.abort(); clearInterval(timer); };
}
