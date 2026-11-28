// AD-SKIP-WATCH-01: Home's half of the Stack watch service, against a scripted fake Stack client (no network, no Stack).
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
import type { MediaSegmentsRecord } from "@maipai/spec/media/ts/segments.js";
import type { StackWatch, StackWatchEpisode } from "@/lib/stack/watch";
import { skipPlanFor, podcastSkipRowFields } from "./podcastSegments";
import { withEpisodeFields } from "./podcastParity";
import {
  adoptEpisode, applyFollowDefault, applyWatchEvent, episodeWatchStatus, episodesInProgress, reconcileWatches, retryWatchEpisode, setShowMode, showWatchState, statusOfRow,
  syncShowWatch, watchIntervalMin, watchModeFor,
} from "./podcastWatch";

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
let hasRecord: boolean;
let sourceBytes: Uint8Array;

const record = (sha: string): MediaSegmentsRecord => ({
  fileSha256: sha, durationSec: 100, segments: [{ id: "seg-1", kind: "ad", startSec: 10, endSec: 20, confidence: 0.95, source: "llm", status: "auto" }],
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
  reachable = true; calls = []; watches = new Map(); episodes = []; hasRecord = true; sourceBytes = BYTES;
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
    retryWatchEpisode: async (id: string, guid: string) => { calls.push(`retry ${id} ${guid}`); },
    fetchSegmentSource: async (sha: string) => { calls.push(`source ${sha.slice(0, 6)}`); return new Response(sourceBytes, { headers: { "content-type": "audio/mpeg" } }); },
    segmentRecord: async (sha: string) => { calls.push(`record ${sha.slice(0, 6)}`); return hasRecord ? record(sha) : null; },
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
      [{ guid: "ep1", state: "queued" }, "Waiting"],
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
    episodes = [{ guid: "ep1", state: "queued" }];
    expect(await retryWatchEpisode(itemId)).toEqual({ ok: true });
    expect(calls).toContain("retry watch-1 ep1");
    expect(episodeWatchStatus(itemId)?.label).toBe("Waiting");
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
    expect(labels).toEqual(["Waiting", "Downloading", "Listening for ads", "Finding ads", "Finding ads", "Couldn't finish", null]);
    expect(labels.join(" ").toLowerCase()).not.toContain("offline");
  });
});
