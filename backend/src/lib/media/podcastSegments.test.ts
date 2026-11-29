import { beforeEach, describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { attachments, mediaItems, mediaSources, people, podcastSegmentLinks, podcastSegmentRecords } from "@/db/schema";
import { __setStackClientForTests } from "@/lib/stackEngine";
import { setHouseholdSettingValue } from "@/lib/settings";
import { resetDb } from "../../../tests/reset-db";
import { newMediaItemId } from "@/lib/id";
import { BUILTIN_SEGMENT_POLICY, PODCAST_SEGMENT_KINDS, resolveSegmentPolicy } from "./podcastSegmentPolicy";
import { acceptPodcastSegments, correctPodcastSegment, playbackSkipPlanFor, pollPodcastSegments, podcastPlayerSkipBindings, podcastSkipAction, podcastSkipSummary, processPodcastCopy, reportMissingPodcastAd, segmentReviewFor, skipPlanFor } from "./podcastSegments";
import type { PersonRow } from "@/types";
import type { MediaSegmentsRecord } from "@maipai/spec/media/ts/segments.js";

describe("podcast segment policy resolution", () => {
  test("resolves show, person, household and built-in layers including bumper worked example", () => {
    const resolve = (show?: "skip" | "mark" | "off" | "inherit") => resolveSegmentPolicy("bumper", { show, person: "off", household: "skip" });
    const cases: Array<[string, "skip" | "mark" | "off"]> = [
      ["show X overrides person", resolve("skip")], ["show Y inherit falls to person", resolve("inherit")],
      ["show unset falls to person", resolve()], ["household ad", resolveSegmentPolicy("ad", { household: "skip" })],
      ["sponsor built-in", resolveSegmentPolicy("sponsor", {})], ["selfpromo built-in", resolveSegmentPolicy("selfpromo", {})],
      ["intro built-in", resolveSegmentPolicy("intro", {})], ["outro built-in", resolveSegmentPolicy("outro", {})],
      ["recap built-in", resolveSegmentPolicy("recap", {})],
    ];
    const expected: Array<"skip" | "mark" | "off"> = ["skip", "off", "off", "skip", "skip", "off", "mark", "mark", "mark"];
    cases.forEach(([label, actual], index) => { expect(actual, label).toBe(expected[index]!); });
    expect(BUILTIN_SEGMENT_POLICY.bumper).toBe("skip");
    expect(PODCAST_SEGMENT_KINDS).toEqual(["ad", "sponsor", "bumper", "selfpromo", "intro", "outro", "recap"]);
  });
});

const record = (sha: string, pipelineVersion = "1"): MediaSegmentsRecord => ({
  fileSha256: sha, durationSec: 100, segments: [{ id: "seg-1", kind: "ad", startSec: 10, endSec: 20, confidence: 0.95, source: "llm", status: "auto" }],
  producedBy: { transcriptRevision: "rev-1", modelId: "fixture", pipelineVersion, createdAt: new Date().toISOString() }, cleanCopy: true,
  created_at: new Date().toISOString(), hlc: "1:0:fixture01", provenance: "stack:media.segments",
});
const stackJob = (id: string, state: "queued" | "running" | "done" | "failed", result: unknown = null) => ({ id, kind: "media.segments", role: null, state, percent: 0, completedBytes: 0, totalBytes: 0, status: state, position: null, input: {}, result, reason: null, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() });
let adult: PersonRow;
let child: PersonRow;
let itemId: string;
let sha = "a".repeat(64);
let jobNo = 0;
let lastRequest: unknown;
let pollResult: ReturnType<typeof stackJob>;
let submitFailure = false;
let missingCorrection: { id: string; status: string; range?: { startSec: number; endSec: number } } | null = null;

beforeEach(async () => {
  resetDb();
  const now = new Date().toISOString();
  adult = db.insert(people).values({ id: "person-adultpodseg", displayName: "Owner", role: "owner", avatarSeed: "owner", source: "local", createdAt: now, updatedAt: now, hlc: "1:0:fixture01" }).returning().get() as PersonRow;
  child = db.insert(people).values({ id: "person-childpodseg", displayName: "Child", role: "child", avatarSeed: "child", source: "local", createdAt: now, updatedAt: now, hlc: "1:0:fixture02" }).returning().get() as PersonRow;
  sha = "a".repeat(64); itemId = newMediaItemId(); jobNo = 0; lastRequest = null; submitFailure = false; missingCorrection = null;
  pollResult = stackJob("segments-1", "running");
  const sourceId = "msrc-podcasttest";
  db.insert(mediaSources).values({ id: sourceId, kind: "feed", scope: "household", ownerPersonId: adult.id, label: "Show X", url: "https://example.test/feed", auto: "{}", paused: false, visibleTo: '"household"', archive: "[]", prune: true, createdAt: new Date().toISOString(), hlc: "1:0:fixture01", provenance: "test" }).run();
  db.insert(mediaItems).values({ id: itemId, kind: "podcast_episode", title: "Episode", sourceId, locFileId: "podcast-file-test", mediaType: "audio/mpeg", playable: "original", chapters: "[]", subtitles: "[]", locatorKind: "file", bandOk: "adult", advisoryExplicit: false, advisorySource: "tag", hidden: false, addedAt: new Date().toISOString(), createdAt: new Date().toISOString(), hlc: "1:0:fixture01", provenance: "test" }).run();
  db.insert(attachments).values({ id: "podcast-file-test", ownerPersonId: adult.id, conversationId: null, turnId: null, mediaType: "audio/mpeg", size: 100, sha256: sha, storagePath: "podcast/file", retention: "kept", provenance: "podcast:manual", origin: "fetched", mediaSourceId: sourceId, deletedAt: null, trashUntil: null, name: null, createdAt: new Date().toISOString(), hlc: "1:0:fixture01" }).run();
  __setStackClientForTests({
    submitJob: async (request: unknown) => { lastRequest = request; jobNo++; if (submitFailure) throw new Error("offline"); return stackJob(`segments-${jobNo}`, "queued") as never; },
    job: async () => pollResult as never,
    correctMediaSegment: async (id: string, status: string, options?: { range?: { startSec: number; endSec: number } }) => { correctionCalls.push([id, status]); if (options?.range) missingCorrection = { id, status, range: options.range }; return { ok: true }; },
  } as never);
});
const correctionCalls: Array<[string, string]> = [];
/** What a finished Stack analysis leaves behind before its record arrives: the shared record row and the episode's link, in "processing". */
const seedAnalysis = (jobId: string | null = null) => {
  const stamp = new Date().toISOString();
  db.insert(podcastSegmentRecords).values({ sha256: sha, pipelineVersion: "1", state: "processing", recordId: null, jobId, record: null, reason: null, updatedAt: stamp }).onConflictDoNothing().run();
  db.insert(podcastSegmentLinks).values({ mediaItemId: itemId, sha256: sha, pipelineVersion: "1", state: "processing", recordId: null, jobId, record: null, reason: null, updatedAt: stamp }).onConflictDoNothing().run();
};

describe("saved podcast segment lifecycle", () => {
  test("player bindings show marked ranges but expose only skip-mode time as saved", () => {
    const bindings = podcastPlayerSkipBindings({ state: "ready", ranges: [
      { id: "ad1", kind: "ad", startSec: 10, endSec: 70, status: "auto", mode: "skip" },
      { id: "sponsor1", kind: "sponsor", startSec: 100, endSec: 150, status: "auto", mode: "skip" },
      { id: "bumper1", kind: "bumper", startSec: 200, endSec: 230, status: "confirmed", mode: "skip" },
      { id: "intro1", kind: "intro", startSec: 0, endSec: 45, status: "auto", mode: "mark" },
    ] } as ReturnType<typeof skipPlanFor>);
    expect(bindings.ranges).toHaveLength(4);
    expect(bindings.ranges[3]).toMatchObject({ id: "intro1", start_sec: 0, end_sec: 45, status: "auto" });
    expect(bindings.bar.saved_label).toBe("2 minutes saved");
  });
  test("a ready link on an episode with no saved copy reads as not scanned, never as no ads", async () => {
    const { skipPlanFor } = await import("./podcastSegments");
    db.insert(podcastSegmentLinks).values({ mediaItemId: itemId, sha256: sha, pipelineVersion: "1", state: "ready", recordId: "rec-x", jobId: null, record: JSON.stringify(record(sha)), reason: null, updatedAt: new Date().toISOString() }).run();
    db.update(mediaItems).set({ locFileId: null }).where(eq(mediaItems.id, itemId)).run();
    expect(skipPlanFor(itemId, adult)).toMatchObject({ state: "not_processed", ranges: [] });
  });

  test("analysis is the Stack watch's job: Off submits nothing, On leaves it to the watch, and Home never submits a segments job itself", async () => {
    expect(await processPodcastCopy(itemId)).toMatchObject({ state: "not_processed" });
    setHouseholdSettingValue("podcasts.skip.mode.shows", JSON.stringify({ "msrc-podcasttest": "on" }));
    expect(await processPodcastCopy(itemId)).toMatchObject({ state: "watched" });
    expect(await processPodcastCopy(itemId, { idle: false })).toMatchObject({ state: "deferred" });
    expect(jobNo).toBe(0);
    expect(lastRequest).toBeNull();
  });
  test("an in-flight job from before the watch still finishes and stores its result on the media item link", async () => {
    seedAnalysis("segments-1");
    pollResult = stackJob("segments-1", "done", { record_id: "record-1", sha256: sha, record: record(sha) });
    expect(await pollPodcastSegments(itemId)).toBe("ready");
    expect(db.select().from(podcastSegmentLinks).where(eq(podcastSegmentLinks.mediaItemId, itemId)).get()).toMatchObject({ state: "ready", recordId: "record-1", sha256: sha, pipelineVersion: "1" });
  });
  test("a failed legacy job keeps a calm reason and playback stays plain", async () => {
    seedAnalysis("segments-2");
    pollResult = stackJob("segments-2", "failed");
    expect(await pollPodcastSegments(itemId)).toBe("offline");
    expect(skipPlanFor(itemId, adult)).toMatchObject({ ranges: [] });
    expect(db.select().from(podcastSegmentLinks).where(eq(podcastSegmentLinks.mediaItemId, itemId)).get()?.reason?.toLowerCase()).toContain("playback remains available");
  });
  test("child receives a playback plan without review data; correction is sent to Stack", async () => {
    seedAnalysis();
    const accepted = acceptPodcastSegments(itemId, sha, "record-1", record(sha));
    expect(accepted.ok).toBe(true);
    const childPlan = skipPlanFor(itemId, child) as Record<string, unknown>;
    expect(childPlan.ranges).toEqual([{ id: "seg-1", kind: "ad", startSec: 10, endSec: 20, status: "auto", source: "llm", confidence: 0.95, mode: "skip" }]);
    expect(childPlan).not.toHaveProperty("record");
    expect(segmentReviewFor(itemId, child)).toBeNull();
    expect(segmentReviewFor(itemId, adult)).toMatchObject({ segments: [{ id: "seg-1", kind: "ad", start: 10, end: 20, source: "llm", status: "auto" }] });
    expect(playbackSkipPlanFor(itemId, child)).toMatchObject({ ranges: [{ startSec: 10, endSec: 20, kind: "ad", mode: "skip" }] });
    expect(playbackSkipPlanFor(itemId, child).ranges[0]).not.toHaveProperty("confidence");
    expect(playbackSkipPlanFor(itemId, child)).not.toHaveProperty("sourceHash");
    expect(podcastSkipSummary(adult)).toMatchObject({ shows: [{ show_id: "msrc-podcasttest", ads_skipped: 1 }] });
    expect(podcastSkipSummary(child)).toMatchObject({ shows: [], episodes: [] });
    correctionCalls.length = 0;
    await correctPodcastSegment(itemId, "record-1", "seg-1", true);
    expect(correctionCalls).toEqual([["seg-1", "rejected"]]);
  });
  test("skip actions answer with player instructions the page renderer applies; a child cannot review", async () => {
    seedAnalysis();
    acceptPodcastSegments(itemId, sha, "record-1", record(sha));
    const undo = await podcastSkipAction(child, { mediaId: itemId, actionId: "undo", id: "seg-1" }) as { player: Record<string, unknown> };
    expect(undo.player).toMatchObject({ seek_to_sec: 10, play_once_until_sec: 20, resume_after: true });
    const press = await podcastSkipAction(child, { mediaId: itemId, actionId: "skip_button", id: "seg-1" }) as { player: Record<string, unknown> };
    expect(press.player).toMatchObject({ seek_to_sec: 20, refresh: true });
    const hear = await podcastSkipAction(child, { mediaId: itemId, actionId: "hear_anyway", id: "seg-1" }) as { player: Record<string, unknown> };
    expect(hear.player).toMatchObject({ refresh: true });
    await expect(Promise.resolve().then(() => podcastSkipAction(child, { mediaId: itemId, actionId: "wrong", id: "seg-1" }))).rejects.toThrow();
    await expect(Promise.resolve().then(() => podcastSkipAction(child, { mediaId: itemId, actionId: "missed", startSec: 5 }))).rejects.toThrow();
  });
  test("a missed ad is submitted to Stack with its source-time range", async () => {
    await reportMissingPodcastAd(32, 48);
    expect(missingCorrection).toMatchObject({ id: expect.stringMatching(/^person-/), status: "confirmed", range: { startSec: 32, endSec: 48 } });
  });
  test("a completed plan follows matching saved-copy SHA, never the publisher stream", async () => {
    seedAnalysis();
    expect(acceptPodcastSegments(itemId, sha, "record-1", record(sha)).ok).toBe(true);
    const secondId = newMediaItemId();
    db.insert(mediaItems).values({ id: secondId, kind: "podcast_episode", title: "Same bytes", sourceId: "msrc-podcasttest", locFileId: "podcast-file-copy-2", mediaType: "audio/mpeg", playable: "original", chapters: "[]", subtitles: "[]", locatorKind: "file", bandOk: "adult", advisoryExplicit: false, advisorySource: "tag", hidden: false, addedAt: new Date().toISOString(), createdAt: new Date().toISOString(), hlc: "1:0:fixture02", provenance: "test" }).run();
    db.insert(attachments).values({ id: "podcast-file-copy-2", ownerPersonId: adult.id, conversationId: null, turnId: null, mediaType: "audio/mpeg", size: 100, sha256: sha, storagePath: "podcast/identical", retention: "kept", provenance: "podcast:manual", origin: "fetched", mediaSourceId: "msrc-podcasttest", deletedAt: null, trashUntil: null, name: null, createdAt: new Date().toISOString(), hlc: "1:0:fixture02" }).run();
    expect(skipPlanFor(secondId, adult)).toMatchObject({ state: "ready", ranges: [{ startSec: 10, endSec: 20 }] });
  });
  test("an episode with no saved copy has no plan to apply to the publisher stream", async () => {
    db.update(mediaItems).set({ locFileId: null, locUrl: "https://publisher.example/episode.mp3" }).where(eq(mediaItems.id, itemId)).run();
    expect(skipPlanFor(itemId, adult)).toMatchObject({ ranges: [] });
  });
});
