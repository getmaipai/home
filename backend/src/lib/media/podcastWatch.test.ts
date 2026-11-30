// AD-SKIP-WATCH-01: Home's half of the Stack watch service, against a scripted fake Stack client (no network, no Stack).
import { storedTranscriptForItem } from "@/lib/transcripts/store";
import { beforeEach, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { attachments, mediaItems, mediaSources, people, podcastWatchEpisodes, podcastWatches } from "@/db/schema";
import { resetDb } from "../../../tests/reset-db";
import { __drainBackgroundWorkForTests } from "@/lib/backgroundWork";
import { __setStackClientForTests } from "@/lib/stackEngine";
import { StackError } from "@/lib/stack/errors";
import { getHouseholdSettingValue, setHouseholdSettingValue, setValue } from "@/lib/settings";
import { createFeed } from "@/lib/shelf/feedStore";
import { newMediaItemId } from "@/lib/id";
import type { PersonRow } from "@/types";
import type { MediaSegment, MediaSegmentsRecord } from "@maipai/spec/media/ts/segments.js";
import type { StackWatch, StackWatchEpisode } from "@/lib/stack/watch";
import { skipPlanFor, podcastSkipRowFields, podcastSkipSummary, setLocalSkip, localSkipChoice } from "./podcastSegments";
import { adLineFor, episodeAdInfo, plainLength, clockLength, recordAdSkip } from "./podcastAdStats";
import { podcastAdSkips } from "@/db/schema";
import { withEpisodeFields } from "./podcastParity";
import {
  requestEpisodeAnalysis, autoPrepareEpisode, adoptEpisode, applyFollowDefault, applyWatchEvent, episodeWatchStatus, episodesInProgress, reconcileWatches, retryWatchEpisode, setShowMode, showWatchState, statusOfRow,
  syncShowWatch, watchIntervalMin, watchModeFor, __resetPodcastWatchForTests, NOT_LISTED_WAIT, WAIT_QUIET_MS,
} from "./podcastWatch";

let sourceThrows = false;
let lastRetryOpts: { enclosureUrl?: string; title?: string } | undefined;
let sourceError = "the Stack no longer has the file";
const FEED = "https://pod.example.com/feed.xml";
const BYTES = new Uint8Array(2048).map((_, i) => (i * 13) % 251);
const SHA = createHash("sha256").update(BYTES).digest("hex");
const SOURCE = "msrc-watchshow";

let owner: PersonRow;
let child: PersonRow;
let itemId: string;
let reachable: boolean;
let calls: string[];
let watches: Map<string, StackWatch>;
let episodes: StackWatchEpisode[];
/** Episodes the Stack knows but leaves out of its list: older than the newest 50 of the feed. The real Stack lists such an episode only once it was asked to work on it. */
let unlisted: StackWatchEpisode[];
/** False plays a Stack from before its list also carried the asked-for older episodes. */
let listsAsked: boolean;
let hasRecord: boolean;
let transcriptWords: Array<{ start: number; end: number; text: string }> | null = null;
let sourceBytes: Uint8Array;
let extraSegments: MediaSegment[] = [];

const record = (sha: string): MediaSegmentsRecord => ({
  fileSha256: sha, durationSec: 100, segments: [{ id: "seg-1", kind: "ad", startSec: 10, endSec: 20, confidence: 0.95, source: "llm", status: "auto" }, ...extraSegments],
  producedBy: { transcriptRevision: "rev-1", modelId: "fixture", pipelineVersion: "1", createdAt: new Date().toISOString() }, cleanCopy: true,
  created_at: new Date().toISOString(), hlc: "1:0:fixture01", provenance: "stack:media.segments",
});
const down = () => new StackError("unreachable", "the Stack is not running: the socket refused");
const watchRow = () => db.select().from(podcastWatches).where(eq(podcastWatches.feedUrl, FEED)).get();
const episodeRow = (guid = "ep1") => db.select().from(podcastWatchEpisodes).where(eq(podcastWatchEpisodes.guid, guid)).get();
const ready = (over: Partial<StackWatchEpisode> = {}): StackWatchEpisode => ({ guid: "ep1", enclosureUrl: "https://pod.example.com/ep1.mp3", state: "ready", percent: 100, fileSha256: SHA, ...over });

beforeEach(async () => {
  await __drainBackgroundWorkForTests();
  resetDb();
  const stamp = new Date().toISOString();
  owner = db.insert(people).values({ id: "person-watchowner", displayName: "Owner", role: "owner", avatarSeed: "owner", source: "local", createdAt: stamp, updatedAt: stamp, hlc: "1:0:fixture01" }).returning().get() as PersonRow;
  child = db.insert(people).values({ id: "person-watchchild", displayName: "Child", role: "child", avatarSeed: "child", source: "local", createdAt: stamp, updatedAt: stamp, hlc: "1:0:fixture02" }).returning().get() as PersonRow;
  const feed = createFeed({ url: FEED, title: "Show", publisher: "pod.example.com", band: "adult", pollIntervalS: 3600, provenance: `person:${owner.id}`, nowIso: stamp, purpose: "podcast" });
  db.insert(mediaSources).values({ id: SOURCE, kind: "feed", scope: "household", ownerPersonId: owner.id, label: "Show", feedId: feed.id, auto: "{}", paused: false, visibleTo: '"household"', archive: "[]", prune: true, createdAt: stamp, hlc: "1:0:fixture03", provenance: "test" } as never).run();
  itemId = newMediaItemId();
  db.insert(mediaItems).values({ id: itemId, kind: "podcast_episode", title: "Episode 1", sourceId: SOURCE, externalId: "ep1", locUrl: "https://pod.example.com/ep1.mp3", mediaType: "audio/mpeg", playable: "original", chapters: "[]", subtitles: "[]", locatorKind: "url", bandOk: "adult", advisoryExplicit: false, addedAt: stamp, createdAt: stamp, hlc: "1:0:fixture04", provenance: "test" } as never).run();
  extraSegments = [];
  sourceThrows = false;
  sourceError = "the Stack no longer has the file";
  reachable = true; calls = []; watches = new Map(); episodes = []; unlisted = []; listsAsked = true; hasRecord = true; transcriptWords = null; sourceBytes = BYTES;
  __setStackClientForTests({
    registerWatch: async (body: { feedUrl: string; intervalMin?: number; backfill?: number }) => {
      calls.push(`register ${body.feedUrl} every ${body.intervalMin} newest ${body.backfill}`);
      if (!reachable) throw down();
      const watch = { id: "watch-1", feedUrl: body.feedUrl, intervalMin: body.intervalMin ?? 60, enabled: true, state: "idle" as const };
      watches.set(body.feedUrl, watch);
      return watch;
    },
    watchStatus: async (feedUrl: string) => { calls.push(`status ${feedUrl}`); if (!reachable) throw down(); const watch = watches.get(feedUrl); return watch ? { watch, episodes } : null; },
    deleteWatch: async (id: string) => { calls.push(`delete ${id}`); if (!reachable) throw down(); for (const [url, watch] of watches) if (watch.id === id) watches.delete(url); },
    checkWatch: async (id: string) => { calls.push(`check ${id}`); },
    // As the real Stack answers: 404 for an episode it does not know, 409 for one that is already waiting, running or finished.
    retryWatchEpisode: async (id: string, guid: string, opts?: { enclosureUrl?: string; title?: string }) => {
      calls.push(`retry ${id} ${guid}`);
      lastRetryOpts = opts;
      if (!reachable) throw down();
      const hidden = unlisted.find((entry) => entry.guid === guid);
      const known = episodes.find((entry) => entry.guid === guid) ?? hidden;
      if (!known) throw new StackError("unexpected", "No such episode on this watch.", { status: 404 });
      if (known.state !== "failed" && known.state !== "skipped") throw new StackError("unexpected", "Only an episode that failed or was left aside can be started again.", { status: 409 });
      const queued = { ...known, state: "queued" as const, reason: null, fix: null };
      if (!hidden) episodes = episodes.map((entry) => (entry.guid === guid ? queued : entry));
      else { unlisted = unlisted.filter((entry) => entry.guid !== guid); if (listsAsked) episodes = [...episodes, queued]; else unlisted.push(queued); }
    },
    fetchSegmentSource: async (sha: string) => { calls.push(`source ${sha.slice(0, 6)}`); if (sourceThrows) throw new Error(sourceError); return new Response(sourceBytes, { headers: { "content-type": "audio/mpeg" } }); },
    segmentRecord: async (sha: string) => { calls.push(`record ${sha.slice(0, 6)}`); return hasRecord ? record(sha) : null; },
    segmentTranscript: async () => transcriptWords,
  } as never);
});

describe("which shows are On", () => {
  test("nothing is prepared by default, the household can turn it on, and a show's own choice wins", () => {
    expect(watchModeFor(SOURCE)).toBe("off");
    setHouseholdSettingValue("podcasts.skip.mode", "on");
    expect(watchModeFor(SOURCE)).toBe("on");
    setShowMode(SOURCE, "off");
    expect(watchModeFor(SOURCE)).toBe("off");
    setShowMode(SOURCE, null);
    expect(watchModeFor(SOURCE)).toBe("on");
  });
  test("a new follow starts On only for an adult who chose to skip ads, and the choice is kept for that show", () => {
    expect(applyFollowDefault(owner, SOURCE)).toBe("off");
    setValue(owner, `person:${owner.id}`, "podcasts.skip.ad", "skip");
    expect(applyFollowDefault(owner, SOURCE)).toBe("on");
    expect(getHouseholdSettingValue("podcasts.skip.mode.shows")).toContain(SOURCE);
    setShowMode(SOURCE, null);
    expect(applyFollowDefault(child, SOURCE)).toBe("off");
  });
  test("an adult who has not chosen to skip ads (the built-in default is not a choice) does not turn a follow On", () => {
    setValue(owner, `person:${owner.id}`, "podcasts.skip.ad", "mark");
    expect(applyFollowDefault(owner, SOURCE)).toBe("off");
  });
  test("the check interval is one of 30, 60, 360 or 1440 minutes", () => {
    expect(watchIntervalMin()).toBe(60);
    setHouseholdSettingValue("podcasts.watch.interval_min", "360");
    expect(watchIntervalMin()).toBe(360);
  });
});

describe("registering and deleting the Stack's watch", () => {
  test("Off registers nothing and never calls the Stack", async () => {
    await reconcileWatches({ force: true });
    expect(calls).toEqual([]);
    expect(watchRow()).toBeUndefined();
  });
  test("On registers the feed address with the household interval and the backfill count", async () => {
    setHouseholdSettingValue("podcasts.watch.interval_min", "30");
    setShowMode(SOURCE, "on");
    await reconcileWatches({ force: true });
    expect(calls).toContain(`register ${FEED} every 30 newest 3`);
    expect(watchRow()).toMatchObject({ want: "on", stackWatchId: "watch-1", registeredInterval: 30, attempts: 0, lastError: null });
  });
  test("changing the interval registers again; an unchanged wish does not call the Stack", async () => {
    setShowMode(SOURCE, "on");
    await reconcileWatches({ force: true });
    calls.length = 0;
    await reconcileWatches({ force: true });
    expect(calls).toEqual([]);
    setHouseholdSettingValue("podcasts.watch.interval_min", "1440");
    await reconcileWatches({ force: true });
    expect(calls).toEqual([`register ${FEED} every 1440 newest 3`]);
  });
  test("switching to Off, pausing, or unfollowing deletes the watch and forgets its episodes", async () => {
    setShowMode(SOURCE, "on");
    await reconcileWatches({ force: true });
    await syncShowWatch(SOURCE);
    episodes = [{ guid: "ep1", state: "queued" }];
    await syncShowWatch(SOURCE);
    expect(episodeRow()).toBeDefined();
    calls.length = 0;
    setShowMode(SOURCE, "off");
    await reconcileWatches({ force: true });
    expect(calls).toEqual(["delete watch-1"]);
    expect(watchRow()).toBeUndefined();
    expect(episodeRow()).toBeUndefined();
    setShowMode(SOURCE, "on");
    await reconcileWatches({ force: true });
    calls.length = 0;
    db.update(mediaSources).set({ paused: true }).where(eq(mediaSources.id, SOURCE)).run();
    await reconcileWatches({ force: true });
    expect(calls).toEqual(["delete watch-1"]);
    db.update(mediaSources).set({ paused: false }).where(eq(mediaSources.id, SOURCE)).run();
    await reconcileWatches({ force: true });
    calls.length = 0;
    db.update(mediaSources).set({ deletedAt: new Date().toISOString() }).where(eq(mediaSources.id, SOURCE)).run();
    await reconcileWatches({ force: true });
    expect(calls).toEqual(["delete watch-1"]);
  });
  test("a Stack that is not reachable is told later, with calm wording and no alarm", async () => {
    reachable = false;
    setShowMode(SOURCE, "on");
    await reconcileWatches({ force: true });
    const row = watchRow()!;
    expect(row).toMatchObject({ want: "on", stackWatchId: null, attempts: 1 });
    expect(row.lastError).toBe("The Stack is not answering just now. This will start by itself when it is back.");
    expect(`${row.lastError}`.toLowerCase()).not.toContain("offline");
    // The pause between tries holds a polite reconcile back; a forced one (a follow, a setting) goes straight away.
    calls.length = 0;
    await reconcileWatches();
    expect(calls).toEqual([]);
    reachable = true;
    await reconcileWatches({ force: true });
    expect(watchRow()).toMatchObject({ stackWatchId: "watch-1", attempts: 0, lastError: null });
  });
  test("a delete that cannot reach the Stack stays wanted until it can", async () => {
    setShowMode(SOURCE, "on");
    await reconcileWatches({ force: true });
    reachable = false;
    setShowMode(SOURCE, "off");
    await reconcileWatches({ force: true });
    expect(watchRow()).toMatchObject({ want: "off", attempts: 1 });
    reachable = true;
    await reconcileWatches({ force: true });
    expect(watchRow()).toBeUndefined();
    expect(watches.size).toBe(0);
  });
  test("an older Stack without watches says so plainly instead of failing the follow", async () => {
    __setStackClientForTests({} as never);
    setShowMode(SOURCE, "on");
    await reconcileWatches({ force: true });
    expect(watchRow()?.lastError).toContain("Update the Stack");
  });
});

describe("progress and adopting the Stack's copy", () => {
  beforeEach(async () => { setShowMode(SOURCE, "on"); await reconcileWatches({ force: true }); });

  test("each Stack state reads in calm words, only for a followed show with skipping On", async () => {
    const cases: Array<[StackWatchEpisode, string]> = [
      [{ guid: "ep1", state: "queued" }, "Starting"],
      [{ guid: "ep1", state: "downloading", percent: 42 }, "Downloading 42%"],
      [{ guid: "ep1", state: "transcribing", percent: 63 }, "Listening for ads 63%"],
      [{ guid: "ep1", state: "detecting", percent: 80 }, "Finding ads"],
      [{ guid: "ep1", state: "failed", reason: "The episode could not be downloaded.", fix: { label: "Try again", action: "retry" } }, "Couldn't finish"],
    ];
    for (const [episode, label] of cases) {
      episodes = [episode];
      await syncShowWatch(SOURCE);
      expect(episodeWatchStatus(itemId)?.label).toBe(label);
    }
    expect(episodeWatchStatus(itemId)).toMatchObject({ phase: "failed", can_retry: true, reason: "The episode could not be downloaded." });
    episodes = [{ guid: "ep1", state: "skipped" }];
    await syncShowWatch(SOURCE);
    expect(episodeWatchStatus(itemId)).toBeNull();
    setShowMode(SOURCE, "off");
    expect(episodeWatchStatus(itemId)).toBeNull();
  });

  test("rows carry the status in their fields and on the meta line until the episode is ready", async () => {
    episodes = [{ guid: "ep1", state: "transcribing", percent: 63 }];
    await syncShowWatch(SOURCE);
    expect(podcastSkipRowFields(itemId, owner)).toMatchObject({ skip_status: "Listening for ads 63%", skip_phase: "listening", skip_percent: "63", can_retry_skip: false });
    const item = { id: itemId, location: { url: "https://pod.example.com/ep1.mp3" }, external: { published_at: new Date().toISOString() }, added_at: new Date().toISOString() };
    const [row] = withEpisodeFields(owner, [item as never], [{ id: itemId, meta: "Nov 27 · Show" } as never]);
    expect((row as unknown as { meta: string }).meta).toBe("Nov 27 · Show · Listening for ads 63%");
    expect(episodesInProgress([SOURCE])).toEqual([itemId]);
  });

  test("a ready episode becomes the household's copy with that file hash, and the existing skip plan applies", async () => {
    episodes = [ready()];
    await syncShowWatch(SOURCE);
    const item = db.select().from(mediaItems).where(eq(mediaItems.id, itemId)).get()!;
    const file = db.select().from(attachments).where(eq(attachments.id, item.locFileId!)).get()!;
    expect(file).toMatchObject({ sha256: SHA, origin: "fetched", provenance: "podcast:auto", mediaType: "audio/mpeg" });
    expect(skipPlanFor(itemId, owner)).toMatchObject({ state: "ready", sourceHash: SHA, ranges: [{ id: "seg-1", kind: "ad", startSec: 10, endSec: 20, mode: "skip" }] });
    expect(episodeRow()).toMatchObject({ adopted: true, state: "ready", mediaItemId: itemId });
    expect(episodeWatchStatus(itemId)).toMatchObject({ phase: "ready", label: "Ready" });
    expect(episodesInProgress([SOURCE])).toEqual([]);
    // A second sync does not fetch the copy again.
    calls.length = 0;
    await syncShowWatch(SOURCE);
    expect(calls.filter((call) => call.startsWith("source"))).toEqual([]);
  });

  test("until it is ready, and when the show is Off, the episode streams live with no skipping", async () => {
    episodes = [{ guid: "ep1", state: "transcribing", percent: 10 }];
    await syncShowWatch(SOURCE);
    expect(db.select().from(mediaItems).where(eq(mediaItems.id, itemId)).get()?.locFileId).toBeNull();
    expect(skipPlanFor(itemId, owner)).toMatchObject({ ranges: [] });
    episodes = [ready()];
    setShowMode(SOURCE, "off");
    await reconcileWatches({ force: true });
    expect(await adoptEpisode(SOURCE, "ep1")).toBe("waiting");
    expect(db.select().from(mediaItems).where(eq(mediaItems.id, itemId)).get()?.locFileId).toBeNull();
  });

  test("a ready episode waits when the Stack has no record yet, then finishes on the next look", async () => {
    hasRecord = false;
    episodes = [ready()];
    await syncShowWatch(SOURCE);
    expect(episodeRow()).toMatchObject({ adopted: false });
    expect(episodeWatchStatus(itemId)?.label).toBe("Finding ads");
    hasRecord = true;
    await syncShowWatch(SOURCE);
    expect(episodeWatchStatus(itemId)?.label).toBe("Ready");
  });

  test("the transcript the Stack still holds is kept with the person's data when the episode is adopted", async () => {
    transcriptWords = [{ start: 0, end: 3, text: "Welcome to the show." }, { start: 3, end: 6, text: "Brought to you by a sponsor." }];
    episodes = [ready()];
    await syncShowWatch(SOURCE);
    const kept = storedTranscriptForItem(itemId);
    expect(kept?.segments.map((segment) => segment.text)).toEqual(["Welcome to the show.", "Brought to you by a sponsor."]);
    expect(kept?.provenance.source_kind).toBe("generated");
  });

  test("an adoption does not fail when the Stack no longer holds the transcript", async () => {
    transcriptWords = null;
    episodes = [ready()];
    await syncShowWatch(SOURCE);
    expect(storedTranscriptForItem(itemId)).toBeNull();
    expect(episodeWatchStatus(itemId)?.label).toBe("Ready");
  });

  test("a person's own choices for one episode: skipping off marks every break, a break marked not an ad stops being skipped, and both can be undone", async () => {
    episodes = [ready()];
    await syncShowWatch(SOURCE);
    expect(skipPlanFor(itemId, owner)).toMatchObject({ ranges: [{ id: "seg-1", mode: "skip", status: "auto" }] });
    expect(setLocalSkip(owner, itemId, { off: true })).toBe(true);
    expect(localSkipChoice(owner, itemId)).toEqual({ off: true, rejected: [] });
    expect(skipPlanFor(itemId, owner)).toMatchObject({ local: { off: true }, ranges: [{ id: "seg-1", mode: "mark" }] });
    expect(setLocalSkip(owner, itemId, { off: false })).toBe(true);
    expect(setLocalSkip(owner, itemId, { segmentId: "seg-1", rejected: true })).toBe(true);
    expect(skipPlanFor(itemId, owner)).toMatchObject({ ranges: [{ id: "seg-1", mode: "skip", status: "rejected" }] });
    expect(setLocalSkip(owner, itemId, { segmentId: "seg-1", rejected: false })).toBe(true);
    expect(skipPlanFor(itemId, owner)).toMatchObject({ ranges: [{ id: "seg-1", status: "auto" }] });
    expect(localSkipChoice(owner, itemId)).toEqual({ off: false, rejected: [] });
  });

  test("a copy that does not match the file hash is refused and can be tried again", async () => {
    sourceBytes = BYTES.map((value) => (value + 1) % 256);
    episodes = [ready()];
    await syncShowWatch(SOURCE);
    expect(db.select().from(mediaItems).where(eq(mediaItems.id, itemId)).get()?.locFileId).toBeNull();
    expect(episodeWatchStatus(itemId)).toMatchObject({ phase: "failed", can_retry: true });
  });

  test("a copy a person saved on purpose is never replaced", async () => {
    db.insert(attachments).values({ id: "file-manual", ownerPersonId: owner.id, conversationId: null, turnId: null, mediaType: "audio/mpeg", size: 10, sha256: "b".repeat(64), storagePath: "podcast/manual", retention: "kept", provenance: "podcast:manual", origin: "fetched", mediaSourceId: SOURCE, createdAt: new Date().toISOString(), hlc: "1:0:fixture05" } as never).run();
    db.update(mediaItems).set({ locFileId: "file-manual", locUrl: null }).where(eq(mediaItems.id, itemId)).run();
    episodes = [ready()];
    await syncShowWatch(SOURCE);
    expect(db.select().from(mediaItems).where(eq(mediaItems.id, itemId)).get()?.locFileId).toBe("file-manual");
    expect(calls.filter((call) => call.startsWith("source"))).toEqual([]);
  });

  test("Clean ads on a finished episode whose copy is gone takes the Stack's analysis over again", async () => {
    episodes = [ready()];
    await syncShowWatch(SOURCE);
    expect(episodeRow()).toMatchObject({ adopted: true });
    // The copy vanished (a duplicate episode was merged away): the plan reads as not scanned, and asking again must bring it back.
    db.update(mediaItems).set({ locFileId: null }).where(eq(mediaItems.id, itemId)).run();
    expect(await requestEpisodeAnalysis(itemId)).toMatchObject({ ok: true });
    expect(db.select().from(mediaItems).where(eq(mediaItems.id, itemId)).get()?.locFileId).not.toBeNull();
    expect(episodeRow()).toMatchObject({ adopted: true, requested: false });
  });

  test("opening an episode of a show with ads skipping On starts its preparation; Off does nothing", async () => {
    setShowMode(SOURCE, "off");
    autoPrepareEpisode(itemId);
    await __drainBackgroundWorkForTests();
    expect(episodeRow()).toBeUndefined();
    setShowMode(SOURCE, "on");
    __resetPodcastWatchForTests();
    episodes = [ready()];
    autoPrepareEpisode(itemId);
    await new Promise((resolve) => setTimeout(resolve, 50));
    await __drainBackgroundWorkForTests();
    expect(episodeRow()).toMatchObject({ adopted: true });
  });

  test("rows in a list start at most three preparations at a time", async () => {
    setShowMode(SOURCE, "on");
    const stamp = new Date().toISOString();
    for (const guid of ["o1", "o2", "o3"]) db.insert(podcastWatchEpisodes).values({ sourceId: SOURCE, guid, mediaItemId: null, enclosureUrl: null, state: "queued", percent: null, adopted: false, requested: true, updatedAt: stamp }).run();
    autoPrepareEpisode(itemId, { list: true });
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(episodeRow("ep1")).toBeUndefined();
  });

  test("a finished episode Home cannot take over three times in a row says Couldn't finish, not Cleaning for ever", async () => {
    sourceThrows = true;
    episodes = [ready()];
    for (let i = 0; i < 3; i += 1) await syncShowWatch(SOURCE);
    expect(episodeRow()).toMatchObject({ state: "failed", fixAction: "retry" });
    expect(episodeRow()?.reason).toContain("no longer has the file");
    expect(episodeWatchStatus(itemId)).toMatchObject({ phase: "failed", can_retry: true });
  });

  test("when the Stack says it removed the audio, Home asks it once to run the episode again", async () => {
    sourceThrows = true;
    sourceError = "No stored copy for that file. Analyse it first, or it may have been removed to make room";
    episodes = [ready()];
    for (let i = 0; i < 4; i += 1) await syncShowWatch(SOURCE);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(calls.filter((call) => call.startsWith("retry")).length).toBe(1);
  });

  test("asking for one episode sends its own address and title, so the Stack can take one the feed no longer lists", async () => {
    setShowMode(SOURCE, "on");
    __resetPodcastWatchForTests();
    episodes = [];
    await requestEpisodeAnalysis(itemId);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(lastRetryOpts).toEqual({ enclosureUrl: "https://pod.example.com/ep1.mp3", title: "Episode 1" });
  });

  test("an episode Home does not have yet is adopted once its feed has been read", async () => {
    db.update(mediaItems).set({ deletedAt: new Date().toISOString() }).where(eq(mediaItems.id, itemId)).run();
    episodes = [ready()];
    await syncShowWatch(SOURCE);
    expect(episodeRow()).toMatchObject({ adopted: false, mediaItemId: null });
    db.update(mediaItems).set({ deletedAt: null }).where(eq(mediaItems.id, itemId)).run();
    await syncShowWatch(SOURCE);
    expect(episodeRow()).toMatchObject({ adopted: true, mediaItemId: itemId });
  });

  test("events update a row at once and a finished or unknown episode triggers a full read", async () => {
    episodes = [{ guid: "ep1", state: "downloading", percent: 5 }];
    await syncShowWatch(SOURCE);
    calls.length = 0;
    await applyWatchEvent({ type: "watch.episode", data: { watchId: "watch-1", feedUrl: FEED, guid: "ep1", state: "downloading", percent: 40 } });
    expect(episodeRow()).toMatchObject({ state: "downloading", percent: 40 });
    expect(calls).toEqual([]);
    episodes = [ready()];
    await applyWatchEvent({ type: "watch.episode", data: { watchId: "watch-1", feedUrl: FEED, guid: "ep1", state: "ready", fileSha256: SHA } });
    expect(episodeRow()).toMatchObject({ adopted: true });
    // A watch we did not ask for (another address, or Off) is ignored.
    calls.length = 0;
    await applyWatchEvent({ type: "watch.checked", data: { watchId: "w", feedUrl: "https://other.example/feed", newEpisodes: 2 } });
    expect(calls).toEqual([]);
  });

  test("Try again asks the Stack to requeue a failed episode and shows it waiting", async () => {
    episodes = [{ guid: "ep1", state: "failed", reason: "x", fix: { label: "Try again", action: "retry" } }];
    await syncShowWatch(SOURCE);
    expect(await retryWatchEpisode(itemId)).toEqual({ ok: true });
    expect(calls).toContain("retry watch-1 ep1");
    expect(episodes[0]!.state).toBe("queued");
    expect(episodeWatchStatus(itemId)?.label).toBe("Starting");
    expect(await retryWatchEpisode(itemId)).toMatchObject({ ok: false });
  });

  test("a watch the Stack lost (a reset) is registered again", async () => {
    watches.clear();
    await syncShowWatch(SOURCE);
    await reconcileWatches({ force: true });
    expect(watchRow()).toMatchObject({ stackWatchId: "watch-1" });
    expect(calls.filter((call) => call.startsWith("register")).length).toBe(2);
  });

  test("the settings line names the show's mode and a calm note while the Stack cannot be told", async () => {
    expect(showWatchState(SOURCE)).toMatchObject({ mode: "on", own: "on", note: null });
    reachable = false;
    db.update(podcastWatches).set({ registeredInterval: null }).where(eq(podcastWatches.feedUrl, FEED)).run();
    await reconcileWatches({ force: true });
    expect(showWatchState(SOURCE).note).toContain("This will start by itself");
  });
});

describe("status wording", () => {
  test("every state has calm words and nothing says offline", () => {
    const base = { percent: null, reason: null, fixAction: null, adopted: false };
    const labels = ["queued", "downloading", "transcribing", "detecting", "ready", "failed", "skipped"].map((state) => statusOfRow({ ...base, state })?.label ?? null);
    expect(labels).toEqual(["Starting", "Downloading", "Listening for ads", "Finding ads", "Finding ads", "Couldn't finish", null]);
    expect(labels.join(" ").toLowerCase()).not.toContain("offline");
  });
});

// ---- an older episode: the live fault of 2026-11-28 ---------------------------------------------------------------------------------
// A feed of 300 episodes, ad skipping On, the asked-for episode at place 200. The Stack listed the newest 50 only, so Home never saw the episode in the list, kept its
// own row at "queued", and never asked the Stack to start it: the broom said Waiting for ever.

describe("an older episode the Stack's list does not show", () => {
  const newest: StackWatchEpisode[] = [{ guid: "new1", state: "ready", fileSha256: "a".repeat(64) }, { guid: "new2", state: "skipped" }];
  const aged = (minutes: number) => db.update(podcastWatchEpisodes).set({ updatedAt: new Date(Date.now() - minutes * 60_000).toISOString() }).where(eq(podcastWatchEpisodes.guid, "ep1")).run();
  beforeEach(async () => { setShowMode(SOURCE, "on"); await reconcileWatches({ force: true }); await __drainBackgroundWorkForTests(); episodes = [...newest]; unlisted = [{ guid: "ep1", state: "skipped" }]; calls.length = 0; });

  test("asking for it starts it in the Stack although the list never showed it", async () => {
    expect(await requestEpisodeAnalysis(itemId)).toEqual({ ok: true, waiting: false });
    await __drainBackgroundWorkForTests();
    expect(calls.filter((call) => call.startsWith("retry"))).toEqual(["retry watch-1 ep1"]);
    expect(episodes.find((entry) => entry.guid === "ep1")?.state).toBe("queued");
    expect(episodeRow()).toMatchObject({ requested: true, state: "queued", mediaItemId: itemId });
    expect(episodeWatchStatus(itemId)).toMatchObject({ phase: "waiting", label: "Starting", reason: null });
  });

  test("a row an earlier Home left at queued, with nothing behind it in the Stack, is started at the next read", async () => {
    db.insert(podcastWatchEpisodes).values({ sourceId: SOURCE, guid: "ep1", mediaItemId: itemId, enclosureUrl: "https://pod.example.com/ep1.mp3", state: "queued", percent: null, adopted: false, requested: true, updatedAt: new Date(Date.now() - 3_600_000).toISOString() }).run();
    await syncShowWatch(SOURCE);
    expect(calls).toContain("retry watch-1 ep1");
    expect(episodes.find((entry) => entry.guid === "ep1")?.state).toBe("queued");
    // The Stack has it now: the next reads do not ask again.
    __resetPodcastWatchForTests(); calls.length = 0;
    await syncShowWatch(SOURCE);
    expect(calls.filter((call) => call.startsWith("retry"))).toEqual([]);
  });

  test("it is followed to the end: progress, the ready copy and the skip plan, with a Stack that lists it and with one that never does", async () => {
    for (const lists of [true, false]) {
      listsAsked = lists; episodes = [...newest]; unlisted = [{ guid: "ep1", state: "skipped" }];
      db.delete(podcastWatchEpisodes).run(); __resetPodcastWatchForTests();
      await requestEpisodeAnalysis(itemId);
      await __drainBackgroundWorkForTests();
      await applyWatchEvent({ type: "watch.episode", data: { watchId: "watch-1", feedUrl: FEED, guid: "ep1", state: "transcribing", percent: 40 } });
      expect(episodeWatchStatus(itemId)?.label).toBe("Listening for ads 40%");
      const done = ready({ enclosureUrl: "https://pod.example.com/ep1.mp3" });
      if (lists) episodes = episodes.map((entry) => (entry.guid === "ep1" ? done : entry)); else unlisted = [done];
      await applyWatchEvent({ type: "watch.episode", data: { watchId: "watch-1", feedUrl: FEED, guid: "ep1", state: "ready", percent: 100, fileSha256: SHA } });
      await __drainBackgroundWorkForTests();
      expect(episodeRow()).toMatchObject({ state: "ready", adopted: true, requested: false, fileSha256: SHA });
      expect(skipPlanFor(itemId, owner)).toMatchObject({ state: "ready", sourceHash: SHA });
    }
  });

  test("a failure of an episode the list does not show still arrives, with its reason and Try again", async () => {
    listsAsked = false;
    await requestEpisodeAnalysis(itemId);
    await __drainBackgroundWorkForTests();
    unlisted = [{ guid: "ep1", state: "failed", reason: "The speech detector file (Silero VAD) is missing on this computer." }];
    await applyWatchEvent({ type: "watch.episode", data: { watchId: "watch-1", feedUrl: FEED, guid: "ep1", state: "failed", reason: "The speech detector file (Silero VAD) is missing on this computer." } });
    expect(episodeWatchStatus(itemId)).toMatchObject({ phase: "failed", can_retry: true, reason: "The speech detector file (Silero VAD) is missing on this computer." });
    expect(await retryWatchEpisode(itemId)).toEqual({ ok: true });
  });

  test("an episode the Stack has not read from the feed yet keeps being asked for, and says so once the wait has lasted", async () => {
    unlisted = [];
    expect(await requestEpisodeAnalysis(itemId)).toEqual({ ok: true, waiting: true });
    await __drainBackgroundWorkForTests();
    expect(episodeRow()).toMatchObject({ requested: true, state: "skipped", reason: NOT_LISTED_WAIT });
    expect(episodeWatchStatus(itemId)).toMatchObject({ phase: "waiting", label: "Starting", reason: null });
    expect(episodesInProgress([SOURCE])).toEqual([itemId]);
    aged(WAIT_QUIET_MS / 60_000 + 1);
    expect(episodeWatchStatus(itemId)?.reason).toBe(NOT_LISTED_WAIT);
    expect(podcastSkipRowFields(itemId, owner).skip_help).toBe(`${NOT_LISTED_WAIT} It plays now, without skipping.`);
    // Asked again no more than once a minute; then the Stack has read the feed and takes it.
    calls.length = 0;
    await syncShowWatch(SOURCE);
    expect(calls.filter((call) => call.startsWith("retry"))).toEqual([]);
    __resetPodcastWatchForTests();
    unlisted = [{ guid: "ep1", state: "skipped" }];
    await syncShowWatch(SOURCE);
    expect(episodeRow()).toMatchObject({ state: "queued", reason: null });
    expect(episodeWatchStatus(itemId)?.reason).toBeNull();
  });

  test("an ask the Stack already has is left alone, and a Stack that went away is said at once", async () => {
    await requestEpisodeAnalysis(itemId);
    await __drainBackgroundWorkForTests();
    expect(await requestEpisodeAnalysis(itemId)).toEqual({ ok: true, waiting: false });
    expect(episodeRow()).toMatchObject({ state: "queued", reason: null });
    expect(calls.filter((call) => call.startsWith("retry"))).toEqual(["retry watch-1 ep1"]);
    await __drainBackgroundWorkForTests();
    reachable = false;
    await syncShowWatch(SOURCE);
    expect(episodeWatchStatus(itemId)?.reason).toBe("The Stack is not answering just now. This will start by itself when it is back.");
    reachable = true;
    await syncShowWatch(SOURCE);
    expect(episodeWatchStatus(itemId)?.reason).toBeNull();
  });

  test("Waiting says why once it has lasted: the Stack's own reason at once, another episode running, or how long it has been", async () => {
    await requestEpisodeAnalysis(itemId);
    await __drainBackgroundWorkForTests();
    const stamp = episodeRow()!.updatedAt;
    await syncShowWatch(SOURCE);
    // A read that changes nothing leaves the time of the last change alone: that time is how long the episode has waited.
    expect(episodeRow()!.updatedAt).toBe(stamp);
    episodes = episodes.map((entry) => (entry.guid === "ep1" ? { ...entry, reason: "The Stack's media queue is full, so this episode has not started yet. It starts by itself when there is room." } : entry));
    await syncShowWatch(SOURCE);
    expect(episodeWatchStatus(itemId)?.reason).toMatch(/media queue is full/);
    episodes = episodes.map((entry) => (entry.guid === "ep1" ? { ...entry, reason: null } : entry));
    await syncShowWatch(SOURCE);
    expect(episodeWatchStatus(itemId)?.reason).toBeNull();
    aged(12);
    expect(episodeWatchStatus(itemId)?.reason).toMatch(/in the Stack's queue for 12 minutes without starting/);
    episodes = [...episodes, { guid: "new3", state: "transcribing", percent: 10 }];
    await syncShowWatch(SOURCE);
    aged(12);
    expect(episodeWatchStatus(itemId)?.reason).toMatch(/one episode at a time and another one is running/);
  });
});

// ---- AD-STATS-01: one episode on demand, and the ad numbers ------------------------------------------------------------------------

describe("Analyse and skip ads for one episode (the show's skipping is Off)", () => {
  test("Off registers nothing by itself; asking registers the show for that episode alone and asks the Stack to take it", async () => {
    await reconcileWatches({ force: true });
    expect(calls).toEqual([]);
    episodes = [{ guid: "ep1", state: "skipped" }];
    expect(await requestEpisodeAnalysis(itemId)).toEqual({ ok: true, waiting: false });
    await __drainBackgroundWorkForTests();
    expect(calls).toContain(`register ${FEED} every 1440 newest 0`);
    expect(calls).toContain("check watch-1");
    expect(calls).toContain("retry watch-1 ep1");
    expect(episodeRow()).toMatchObject({ requested: true, state: "queued", mediaItemId: itemId });
    expect(episodeWatchStatus(itemId)).toMatchObject({ phase: "waiting", label: "Starting" });
    expect(episodesInProgress([SOURCE])).toEqual([itemId]);
    expect(podcastSkipRowFields(itemId, owner)).toMatchObject({ skip_status: "Starting", can_analyse: false });
  });

  test("the ready copy is adopted, the plan applies, the request is closed and the watch is deleted again", async () => {
    episodes = [{ guid: "ep1", state: "skipped" }];
    await requestEpisodeAnalysis(itemId);
    await __drainBackgroundWorkForTests();
    episodes = [{ guid: "ep1", state: "transcribing", percent: 30 }];
    await syncShowWatch(SOURCE);
    expect(episodeWatchStatus(itemId)?.label).toBe("Listening for ads 30%");
    episodes = [ready()];
    await syncShowWatch(SOURCE);
    expect(skipPlanFor(itemId, owner)).toMatchObject({ state: "ready", sourceHash: SHA });
    expect(episodeRow()).toMatchObject({ adopted: true, requested: false });
    await reconcileWatches({ force: true });
    expect(calls).toContain("delete watch-1");
    expect(watchRow()).toBeUndefined();
    expect(watchModeFor(SOURCE)).toBe("off");
  });

  test("other episodes of an Off show are not analysed, and the watch asks for none of them", async () => {
    episodes = [{ guid: "ep1", state: "skipped" }, { guid: "ep2", state: "skipped" }];
    await requestEpisodeAnalysis(itemId);
    expect(watchRow()).toMatchObject({ backfill: 0, intervalMin: 1440 });
    expect(calls.filter((call) => call.startsWith("retry"))).toEqual(["retry watch-1 ep1"]);
  });

  test("a Stack that is not answering is calm: the wish stays and starts by itself later", async () => {
    reachable = false;
    expect(await requestEpisodeAnalysis(itemId)).toEqual({ ok: true, waiting: true });
    expect(episodeRow()).toMatchObject({ requested: true });
    expect(watchRow()).toMatchObject({ want: "on", stackWatchId: null });
    reachable = true;
    episodes = [{ guid: "ep1", state: "skipped" }];
    await reconcileWatches({ force: true });
    expect(watchRow()).toMatchObject({ stackWatchId: "watch-1" });
  });

  test("a failed request can be tried again and is forgotten after a day", async () => {
    episodes = [{ guid: "ep1", state: "failed", reason: "The episode could not be downloaded.", fix: { label: "Try again", action: "retry" } }];
    await requestEpisodeAnalysis(itemId);
    db.update(podcastWatchEpisodes).set({ state: "failed", reason: "The episode could not be downloaded." }).run();
    expect(episodeWatchStatus(itemId)).toMatchObject({ phase: "failed", can_retry: true });
    db.update(podcastWatchEpisodes).set({ updatedAt: new Date(Date.now() - 2 * 86_400_000).toISOString() }).run();
    expect(episodeWatchStatus(itemId)).toBeNull();
    await reconcileWatches({ force: true });
    expect(watchRow()).toBeUndefined();
  });

  test("an unfollowed show, or an episode with no publisher id, is refused in plain words", async () => {
    db.update(mediaSources).set({ paused: true }).where(eq(mediaSources.id, SOURCE)).run();
    expect(await requestEpisodeAnalysis(itemId)).toMatchObject({ ok: false, error: expect.stringContaining("Follow this show") });
    db.update(mediaSources).set({ paused: false }).where(eq(mediaSources.id, SOURCE)).run();
    db.update(mediaItems).set({ externalId: null }).where(eq(mediaItems.id, itemId)).run();
    expect(await requestEpisodeAnalysis(itemId)).toMatchObject({ ok: false });
  });

  test("the row offers Analyse only for an adult, only when nothing is prepared or running, and Play without ads once ads are found", async () => {
    expect(podcastSkipRowFields(itemId, owner)).toMatchObject({ can_analyse: true, can_play_clean: false, ad_line: "" });
    expect(podcastSkipRowFields(itemId, child)).toMatchObject({ can_analyse: false });
    episodes = [{ guid: "ep1", state: "skipped" }];
    await requestEpisodeAnalysis(itemId);
    await __drainBackgroundWorkForTests();
    episodes = [ready()];
    await syncShowWatch(SOURCE);
    // The person's ad setting is Mark (not Skip), so ads are found but nothing is skipped by itself.
    setValue(owner, `person:${owner.id}`, "podcasts.skip.ad", "mark");
    const fields = podcastSkipRowFields(itemId, owner, 38 * 60);
    expect(fields).toMatchObject({ can_play_clean: true, can_analyse: false, ad_line: "38 min, 10 sec of ads" });
    const item = { id: itemId, location: { url: "https://pod.example.com/ep1.mp3" }, external: { published_at: new Date().toISOString() }, added_at: new Date().toISOString() };
    const [row] = withEpisodeFields(owner, [item as never], [{ id: itemId, meta: "Nov 27 · Show" } as never]);
    expect((row as unknown as { meta: string }).meta).toContain("Nov 27 · Show · ");
  });
});

describe("what was skipped and what was found", () => {
  beforeEach(async () => { setShowMode(SOURCE, "on"); await reconcileWatches({ force: true }); });
  const adopt = async () => { episodes = [ready()]; await syncShowWatch(SOURCE); };
  const seg = (over: Partial<MediaSegment>): MediaSegment => ({ id: "x", kind: "ad", startSec: 40, endSec: 70, confidence: 0.9, source: "llm", status: "auto", ...over } as MediaSegment);

  test("only accepted ad, sponsor and bumper ranges count as found; held, rejected and other kinds do not", async () => {
    extraSegments = [seg({ id: "s2", kind: "sponsor", startSec: 30, endSec: 45 }), seg({ id: "s3", kind: "bumper", startSec: 50, endSec: 55 }), seg({ id: "s4", kind: "ad", startSec: 60, endSec: 90, status: "held" }), seg({ id: "s5", kind: "ad", startSec: 95, endSec: 99, status: "rejected" }), seg({ id: "s6", kind: "intro", startSec: 0, endSec: 8 })];
    await adopt();
    const info = episodeAdInfo(skipPlanFor(itemId, owner), owner.id, itemId);
    expect(info).toMatchObject({ found_seconds: 10 + 15 + 5, skipped_seconds: 0 });
  });

  test("a break the player skipped is counted once, from the plan's own length, and Undo gives it back", async () => {
    await adopt();
    const plan = () => skipPlanFor(itemId, owner);
    expect(recordAdSkip(plan(), owner, itemId, { startSec: 10.2 })).toEqual({ skipped_seconds: 10 });
    expect(recordAdSkip(plan(), owner, itemId, { startSec: 10 })).toEqual({ skipped_seconds: 10 });
    expect(recordAdSkip(plan(), owner, itemId, { startSec: 300 })).toEqual({ skipped_seconds: 10 });
    expect(db.select().from(podcastAdSkips).all()).toHaveLength(1);
    expect(recordAdSkip(plan(), owner, itemId, { startSec: 10, endSec: 20, undo: true })).toEqual({ skipped_seconds: 0 });
  });

  test("a held range is never counted even when the browser says it skipped it", async () => {
    extraSegments = [seg({ id: "h", kind: "ad", startSec: 60, endSec: 90, status: "held" })];
    await adopt();
    expect(recordAdSkip(skipPlanFor(itemId, owner), owner, itemId, { startSec: 60 })).toEqual({ skipped_seconds: 0 });
  });

  test("the household total is summed over people and split into this week, this month and all time", async () => {
    await adopt();
    recordAdSkip(skipPlanFor(itemId, owner), owner, itemId, { startSec: 10 });
    recordAdSkip(skipPlanFor(itemId, child), child, itemId, { startSec: 10 });
    const old = new Date(Date.now() - 20 * 86_400_000).toISOString();
    db.update(podcastAdSkips).set({ skippedAt: old }).where(eq(podcastAdSkips.personId, child.id)).run();
    const summary = podcastSkipSummary(owner);
    expect(summary.played).toEqual({ this_week: 10, this_month: 20, all_time: 20, episodes: 1 });
    expect(summary.found).toEqual({ seconds: 10, episodes: 1 });
    expect(summary.shows[0]).toMatchObject({ show_id: SOURCE, played_seconds: 20 });
    // A child never gets the list of shows or episodes (this adult show is not theirs to see either).
    expect(podcastSkipSummary(child)).toMatchObject({ shows: [], episodes: [] });
  });

  test("the words: skipped, will be skipped, and how much of the length is ads", () => {
    const info = (over: Partial<ReturnType<typeof episodeAdInfo>>) => ({ found_seconds: 420, found_count: 2, will_skip_seconds: 0, skipped_seconds: 0, can_play_clean: true, ...over });
    expect(adLineFor(info({}), 38 * 60, owner)).toBe("38 min, 7 min of ads");
    expect(adLineFor(info({ skipped_seconds: 372 }), 38 * 60, owner)).toBe("Skipped 6:12 of ads");
    expect(adLineFor(info({ will_skip_seconds: 420, can_play_clean: false }), 38 * 60, owner)).toBe("7 min of ads will be skipped");
    expect(adLineFor(info({ found_seconds: 0, can_play_clean: false }), 38 * 60, owner)).toBe("");
    expect(plainLength(3840)).toBe("1 hr 4 min");
    expect(clockLength(3849)).toBe("1:04:09");
    setValue(owner, `person:${owner.id}`, "person.locale", "es");
    expect(adLineFor(info({}), 38 * 60, owner)).toBe("38 min, 7 min de anuncios");
    expect(adLineFor(info({ skipped_seconds: 372 }), 38 * 60, owner)).toBe("Omitidos 6:12 de anuncios");
  });
});

describe("the Stack's segment record", () => {
  test("the Stack's own `route` note is left off, so the shared record parses", async () => {
    const { MediaSegmentsSchema } = await import("@maipai/spec/media/ts/segments.js");
    const { sharedSegmentRecord } = await import("./podcastWatch");
    const sha = "a".repeat(64);
    const base = { fileSha256: sha, durationSec: 60, segments: [], producedBy: { transcriptRevision: "stt-current", modelId: "chat-current", pipelineVersion: "1", createdAt: "2026-11-29T05:00:00.000Z" }, created_at: "2026-11-29T05:00:00.000Z", hlc: "1:0:aaaaaa", provenance: "stack" };
    expect(MediaSegmentsSchema.safeParse({ ...base, route: "direct" }).success).toBe(false);
    expect(MediaSegmentsSchema.safeParse(sharedSegmentRecord({ ...base, route: "direct" })).success).toBe(true);
    expect(sharedSegmentRecord(null)).toBeNull();
  });
});
