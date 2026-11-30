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
import { StackError } from "@/lib/stack/errors";
import { WATCH_INTERVALS, type StackWatchEpisode, type StackWatchEvent, type WatchInterval } from "@/lib/stack/watch";
import type { PersonRow } from "@/types";
import { mediaBandOf } from "./band";
import { createFetchedFileFromResponse, removeFetchedFile } from "./fetchedFiles";
import { PODCAST_SEGMENT_PIPELINE_VERSION } from "./podcastSegmentPolicy";
import { insertTranscript, storedTranscriptForItem } from "@/lib/transcripts/store";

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
export function __resetPodcastWatchForTests(): void { nextTry.clear(); autoAsked.clear(); adoptThrows.clear(); rescanAsked.clear(); reconcileAgain = false; syncing.clear(); adopting.clear(); lastAsk.clear(); }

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
    // The Stack's note on an episode it left aside ("an older episode") is not shown anywhere; a waiting row's reason is why it has not started.
    fileSha256: sha, reason: episode.state === "skipped" ? null : episode.reason ?? null, fixAction: episode.fix?.action ?? null,
    // A copy adopted for this exact file stays adopted; a retry (state back to a running one) starts over.
    adopted: prior?.adopted === true && prior.fileSha256 === sha && episode.state === "ready",
  };
  // `updatedAt` is when the row last changed, not when it was last read: it is how long an episode has been waiting, and when a request grows old.
  const same = prior && prior.state === values.state && prior.percent === values.percent && prior.fileSha256 === values.fileSha256 && prior.reason === values.reason
    && prior.fixAction === values.fixAction && prior.adopted === values.adopted && prior.mediaItemId === values.mediaItemId && prior.enclosureUrl === values.enclosureUrl;
  if (same) return;
  if (prior) db.update(podcastWatchEpisodes).set({ ...values, updatedAt: now() }).where(and(eq(podcastWatchEpisodes.sourceId, sourceId), eq(podcastWatchEpisodes.guid, episode.guid))).run();
  else db.insert(podcastWatchEpisodes).values({ sourceId, guid: episode.guid, ...values, updatedAt: now() }).run();
}

// ---- an asked-for episode the Stack has not taken yet -------------------------------------------------------------------------------
// In Home's table `skipped` on an asked-for row means "the Stack has not taken it yet"; `queued` means the Stack said it is in its queue. The Stack lists a
// feed's newest episodes and whatever it was asked to work on, so an older episode is not in its list until it has accepted the ask: Home asks until it does.

const ASK_AGAIN_MS = 60_000;
const lastAsk = new Map<string, number>();
export const NOT_LISTED_WAIT = "The Stack has not found this episode in the show's feed yet. Home asks again every minute. If this stays, the publisher may have removed the episode from the feed.";
const OLD_STACK_WAIT = "This Stack cannot start one chosen episode yet. Update the Stack, then choose it again.";

/** Ask the Stack to take one asked-for episode now. Never throws. `started`: it is in the Stack's queue. `underway`: the Stack already has it waiting, running or
 * finished (its events and the next read say which). Anything else leaves the ask open with the reason on the row, and the loop asks again. */
async function askStackToStart(stackWatchId: string, sourceId: string, guid: string, opts: { force?: boolean } = {}): Promise<"started" | "underway" | "not_listed" | "away" | "paused"> {
  const where = and(eq(podcastWatchEpisodes.sourceId, sourceId), eq(podcastWatchEpisodes.guid, guid));
  // A reason alone never moves `updatedAt`: that stays the moment the wait began.
  const note = (reason: string) => { db.update(podcastWatchEpisodes).set({ reason }).where(where).run(); };
  const client = getStackClient();
  if (!client.retryWatchEpisode) { note(OLD_STACK_WAIT); return "away"; }
  const key = `${sourceId}:${guid}`;
  if (!opts.force && Date.now() - (lastAsk.get(key) ?? 0) < ASK_AGAIN_MS) return "paused";
  lastAsk.set(key, Date.now());
  try {
    // Its own details go along, so an episode older than the feed window the Stack lists (and so unknown to it) is added and queued there.
    const own = db.select().from(podcastWatchEpisodes).where(where).get();
    const title = own?.mediaItemId ? db.select({ title: mediaItems.title }).from(mediaItems).where(eq(mediaItems.id, own.mediaItemId)).get()?.title : undefined;
    await client.retryWatchEpisode(stackWatchId, guid, { ...(own?.enclosureUrl ? { enclosureUrl: own.enclosureUrl } : {}), ...(title ? { title } : {}) });
    db.update(podcastWatchEpisodes).set({ state: "queued", percent: null, reason: null, fixAction: null, adopted: false, updatedAt: now() }).where(where).run();
    return "started";
  } catch (error) {
    const status = error instanceof StackError ? error.status : undefined;
    if (status === 409) { db.update(podcastWatchEpisodes).set({ reason: null }).where(and(where, inArray(podcastWatchEpisodes.reason, [NOT_LISTED_WAIT, CALM_WAIT, OLD_STACK_WAIT]))).run(); return "underway"; }
    if (status === 404) { note(NOT_LISTED_WAIT); return "not_listed"; }
    note(CALM_WAIT);
    return "away";
  }
}

/** Every open ask of a show that the Stack's list does not show as taken (not listed at all, or listed as left aside) is asked for again. */
async function startAskedEpisodes(sourceId: string, stackWatchId: string, listed: ReadonlyMap<string, string>, opts: { force?: boolean } = {}): Promise<void> {
  for (const entry of openRequests()) {
    if (entry.sourceId !== sourceId || (entry.state !== "queued" && entry.state !== "skipped")) continue;
    const seen = listed.get(entry.guid);
    if (seen && seen !== "skipped") continue;
    await askStackToStart(stackWatchId, sourceId, entry.guid, opts);
  }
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
  // An episode a person asked for is started unless the Stack's own list shows it taken. The list is the feed's newest episodes plus what the Stack was asked
  // to work on, so an older episode is missing from it until the ask is accepted: judging by Home's own row ("queued") left such an ask waiting for ever.
  await startAskedEpisodes(sourceId, status.watch.id, new Map(status.episodes.map((episode) => [episode.guid, episode.state])));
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
  if (!prior) { await syncShowWatch(row.sourceId); return; }
  // The event itself is recorded first, a finished one too: an older episode may be missing from the list the full read returns, and its end must still arrive.
  storeEpisode(row.sourceId, { guid, state, percent, fileSha256, reason, fix: state === "failed" ? { label: "Try again", action: "retry" } : null });
  if (state === "ready" || state === "failed") await syncShowWatch(row.sourceId);
}

// ---- adopt: the Stack's copy becomes the household's copy ---------------------------------------------------------------------------

const adopting = new Set<string>();
/** How many times in a row taking over a finished episode threw; after three the episode says so (Couldn't finish, Try again) instead of reading Cleaning for ever. */
const adoptThrows = new Map<string, number>();
const ADOPT_THROWS_BEFORE_FAILED = 3;
const rescanAsked = new Set<string>();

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
    await keepTranscript(item.id, sha, source.ownerPersonId);
    // The person's request is answered; with the show's skipping Off, the watch opened for it can now be closed.
    adoptThrows.delete(key);
    mark({ adopted: true, requested: false });
    if (row.requested && watchModeFor(sourceId) !== "on") queueWatchReconcile();
    return "adopted";
  } catch (error) {
    const count = (adoptThrows.get(key) ?? 0) + 1;
    adoptThrows.set(key, count);
    const detail = error instanceof Error ? error.message.slice(0, 120) : "unknown";
    console.error(JSON.stringify({ component: "podcast-watch", event: "adopt_failed", source: sourceId, guid, attempt: count, message: detail }));
    if (count >= ADOPT_THROWS_BEFORE_FAILED) {
      adoptThrows.delete(key);
      db.update(podcastWatchEpisodes).set({ state: "failed", reason: `Home could not take this episode's finished scan from the Stack (${detail}). Try again.`, fixAction: "retry", updatedAt: now() }).where(and(eq(podcastWatchEpisodes.sourceId, sourceId), eq(podcastWatchEpisodes.guid, guid))).run();
      // The Stack removed the audio to make room: it re-downloads for a retry, so ask once by itself instead of leaving Try again to the person.
      const row = db.select().from(podcastWatchEpisodes).where(and(eq(podcastWatchEpisodes.sourceId, sourceId), eq(podcastWatchEpisodes.guid, guid))).get();
      if (/No stored copy/i.test(detail) && row?.mediaItemId && !rescanAsked.has(key)) { rescanAsked.add(key); void retryWatchEpisode(row.mediaItemId); }
      return "failed";
    }
    return "waiting";
  } finally {
    adopting.delete(key);
  }
}

/** The Stack notes which egress route fetched the episode (`route`) on the record it keeps; that is the Stack's own bookkeeping, not part of the shared segment record, so it is left off. */
export function sharedSegmentRecord(value: unknown): unknown {
  if (!value || typeof value !== "object" || Array.isArray(value)) return value;
  const { route: _stackRoute, ...shared } = value as Record<string, unknown>;
  return shared;
}

/** TRANSCRIPT-HANDOFF-01: the Stack holds the words it heard in memory for a while after an analysis; Home keeps them with the person's data, so the Transcript button has the text. Never fails an adoption. */
async function keepTranscript(mediaItemId: string, sha: string, ownerPersonId: string | null): Promise<void> {
  try {
    if (storedTranscriptForItem(mediaItemId)) return;
    const client = getStackClient();
    if (!client.segmentTranscript || !ownerPersonId) return;
    const owner = db.select().from(people).where(eq(people.id, ownerPersonId)).get();
    const words = await client.segmentTranscript(sha);
    if (!owner || !words || words.length === 0) return;
    insertTranscript(owner, { itemId: mediaItemId, language: "en", segments: words.map((word, index) => ({ id: `s${index + 1}`, start: word.start, end: word.end, text: word.text })), provenance: { engine: "stack-stt", model_id: "parakeet-tdt-0.6b-v2", source_kind: "generated" } });
  } catch { /* the transcript is a convenience; the ad analysis already stands */ }
}

/** Store the Stack's segment record under the copy's file hash and link it to the episode, as the skip plan reads it. */
function storeSegmentRecord(mediaItemId: string, sha: string, value: unknown): { ok: true } | { ok: false; error: string } {
  const parsed = MediaSegmentsSchema.safeParse(sharedSegmentRecord(value));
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
/** `stage` is the step in plain words (Starting, Downloading, Transcribing, Finding ads) and `progress` how far along the whole job is (0 to 100, null when unknown): the broom's ring. */
export interface EpisodeWatchStatus { phase: WatchPhase; label: string; percent: number | null; can_retry: boolean; reason: string | null; stage?: string; progress?: number | null }

/** Downloading is the first quarter, transcribing the next 60%, finding ads the last 15%. */
const STAGE_SPAN: Record<string, readonly [string, number, number]> = { waiting: ["Starting", 0, 0], downloading: ["Downloading", 0, 25], listening: ["Transcribing", 25, 85], finding: ["Finding ads", 85, 100] };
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
    case "skipped": return row.requested ? { phase: "waiting", label: "Starting", percent: null, can_retry: false, reason: null } : null;
    case "queued": return { phase: "waiting", label: "Starting", percent: null, can_retry: false, reason: null };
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
  const status = statusOfRow(row);
  // "Waiting" alone is not an answer once it has lasted: a wait says why, from what Home knows.
  return status?.phase === "waiting" ? { ...status, reason: waitingReason(row) } : status;
}

/** A wait is normal for this long (the Stack looks every 30 seconds and Home reads it every 20); after that the row says why. */
export const WAIT_QUIET_MS = 3 * 60_000;
const minutesWords = (ms: number): string => { const minutes = Math.max(1, Math.round(ms / 60_000)); return minutes >= 120 ? `${Math.round(minutes / 60)} hours` : minutes === 1 ? "1 minute" : `${minutes} minutes`; };

/** Why an episode is still waiting, or null while the wait is young and nothing is known to be in the way. The Stack's own reason for a queued episode (its
 * queue is full) and "the Stack is not answering" are said at once; the rest only after the quiet time, so an ordinary start never shows a warning. */
export function waitingReason(row: { sourceId: string; guid: string; state: string; reason: string | null; updatedAt: string }): string | null {
  const watch = db.select().from(podcastWatches).where(eq(podcastWatches.sourceId, row.sourceId)).get();
  if (watch?.lastError) return watch.lastError;
  if (row.reason && row.reason !== NOT_LISTED_WAIT) return row.reason;
  const waited = Date.now() - Date.parse(row.updatedAt);
  if (!Number.isFinite(waited) || waited < WAIT_QUIET_MS) return null;
  if (row.reason) return row.reason;
  if (!watch?.stackWatchId) return "Home has not been able to tell the Stack about this show yet. It keeps trying, and the episode starts by itself after that.";
  const running = db.select({ guid: podcastWatchEpisodes.guid, sourceId: podcastWatchEpisodes.sourceId }).from(podcastWatchEpisodes).where(inArray(podcastWatchEpisodes.state, ["downloading", "transcribing", "detecting"])).all()
    .some((other) => other.guid !== row.guid || other.sourceId !== row.sourceId);
  if (running) return "The Stack prepares one episode at a time and another one is running. This one starts by itself when that one is done.";
  return row.state === "skipped"
    ? `The Stack has not taken this episode yet, ${minutesWords(waited)} after it was asked. Home asks again every minute; nothing is lost.`
    : `This episode has been in the Stack's queue for ${minutesWords(waited)} without starting. The Stack may be busy with other work or its speech engine may be off; it starts by itself when the Stack is free.`;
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
  // Adopted and ready is finished only while Home still holds the copy the plan was made for. When the copy is gone (a duplicate episode was merged away, the file was
  // removed) the plan reads as not scanned and Clean ads must bring the copy back, so the episode is taken over again.
  const held = item.locFileId ? db.select().from(attachments).where(eq(attachments.id, item.locFileId)).get() : undefined;
  const copyIntact = !!held && held.origin === "fetched" && held.sha256 === prior?.fileSha256;
  if (prior?.adopted && prior.state === "ready" && copyIntact) return { ok: true, waiting: false };
  const stamp = now();
  if (prior) db.update(podcastWatchEpisodes).set({ requested: true, mediaItemId: item.id, updatedAt: stamp, ...(prior.adopted && prior.state === "ready" ? { adopted: false } : {}) }).where(and(eq(podcastWatchEpisodes.sourceId, source.id), eq(podcastWatchEpisodes.guid, guid))).run();
  // Not "queued": the Stack has not taken it yet, and saying so is what keeps Home asking until it has.
  else db.insert(podcastWatchEpisodes).values({ sourceId: source.id, guid, mediaItemId: item.id, enclosureUrl: item.locUrl ?? null, state: "skipped", percent: null, adopted: false, requested: true, updatedAt: stamp }).run();
  // The Stack already has the finished analysis: take it over now rather than at the next sync.
  if (prior?.state === "ready" && !copyIntact) { await reconcileWatches({ force: true }); const taken = await adoptEpisode(source.id, guid); return { ok: true, waiting: taken === "waiting" }; }
  await reconcileWatches({ force: true });
  const watch = db.select().from(podcastWatches).where(and(eq(podcastWatches.sourceId, source.id), eq(podcastWatches.want, "on"))).get();
  if (!watch?.stackWatchId) return { ok: true, waiting: true };
  const client = getStackClient();
  try {
    // The Stack lists the feed's episodes at its own check; ask it to look now, read what it listed, and take this one if it left it aside.
    await client.checkWatch?.(watch.stackWatchId);
  } catch { return { ok: true, waiting: true }; }
  // The read asks for every open ask the Stack's list does not show as taken. A read already under way began before this ask was written, so this one is asked
  // for by name as well: left aside, failed before, or (a row from before this rule) marked queued with nothing behind it. An ask the Stack already has answers "underway".
  await syncShowWatch(source.id);
  const listed = db.select().from(podcastWatchEpisodes).where(and(eq(podcastWatchEpisodes.sourceId, source.id), eq(podcastWatchEpisodes.guid, guid))).get();
  let outcome: Awaited<ReturnType<typeof askStackToStart>> = "underway";
  if (listed && (listed.state === "skipped" || listed.state === "failed")) outcome = await askStackToStart(watch.stackWatchId, source.id, guid, { force: true });
  void syncShowWatch(source.id);
  return { ok: true, waiting: outcome === "away" || outcome === "not_listed" };
}

const autoAsked = new Map<string, number>();
/** A person opens or plays an episode of a show whose ad skipping is On: start its preparation without a click. Only an episode nothing has started for (or whose copy is gone)
 * is asked for, at most once in 15 minutes, and a failed one waits for the person's own "Try again". */
export function autoPrepareEpisode(mediaItemId: string, opts: { list?: boolean } = {}): void {
  const last = autoAsked.get(mediaItemId);
  if (last !== undefined && Date.now() - last < 15 * 60_000) return;
  const item = db.select().from(mediaItems).where(and(eq(mediaItems.id, mediaItemId), isNull(mediaItems.deletedAt))).get();
  if (!item || item.kind !== "podcast_episode" || !item.externalId) return;
  const source = db.select().from(mediaSources).where(and(eq(mediaSources.id, item.sourceId), isNull(mediaSources.deletedAt))).get();
  if (!source || source.kind !== "feed" || source.paused || !source.feedId || watchModeFor(source.id) !== "on") return;
  const prior = db.select().from(podcastWatchEpisodes).where(and(eq(podcastWatchEpisodes.sourceId, source.id), eq(podcastWatchEpisodes.guid, item.externalId))).get();
  // Someone already asked for it (a person's click or an earlier view): the Stack has it, and asking again would restart its waiting clock.
  if (prior?.requested) return;
  if (prior && prior.state !== "skipped" && !(prior.state === "ready" && !prior.adopted)) {
    if (prior.state !== "ready") return;
    const held = item.locFileId ? db.select().from(attachments).where(eq(attachments.id, item.locFileId)).get() : undefined;
    if (held && held.origin === "fetched" && held.sha256 === prior.fileSha256) return;
  }
  // Rows in a list: a show's page can list hundreds of episodes, so only a few are prepared at a time (the next ones start on a later view).
  if (opts.list) {
    const open = db.select().from(podcastWatchEpisodes).where(and(eq(podcastWatchEpisodes.sourceId, source.id), eq(podcastWatchEpisodes.requested, true))).all().filter((row) => !["ready", "failed"].includes(row.state));
    if (open.length >= 3) return;
  }
  autoAsked.set(mediaItemId, Date.now());
  void requestEpisodeAnalysis(mediaItemId).catch(() => undefined);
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
    const busy = db.select({ id: podcastWatchEpisodes.guid }).from(podcastWatchEpisodes).where(inArray(podcastWatchEpisodes.state, ["queued", "downloading", "transcribing", "detecting"])).limit(1).all().length > 0
      || openRequests().some((row) => row.state === "skipped");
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
