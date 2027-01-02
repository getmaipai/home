import { __resetMusicJobsForTests } from "@/lib/music/store";
import { installFakeLoraStack } from "./helpers/fakeLoraStack";
import { careCards, savedTemplates, musicJobs } from "@/db/schema";
import { tmpdir } from "node:os";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { db } from "@/db";
import { cacheDir, dataDir } from "@/lib/paths";
import { __resetSharedShelfStoreForTests } from "@/lib/shelf/shelfStore";
import { resetChatActivityForTests } from "@/lib/jobs/householdQueue";
import { __resetEffortLevelsForTests } from "@/lib/effortLevels";
import { __resetSettingsCacheForTests, setHouseholdSettingValue } from "@/lib/settings";
import { quietHoursAwayFromNow } from "./support/quietHours";
import { __resetDeviceCommandsForTests } from "@/lib/deviceCommands";
import { __resetRobotSelfTestsForTests } from "@/lib/robotSelfTestRuns";
import { __resetCommandsCacheForTests } from "@/lib/commands";
import { __resetRingForTests } from "@/lib/phrasingRing";
import { __resetDigestForTests } from "@/lib/sceneDigest";
import { __resetShapesForTests } from "@/lib/responseShape";
import { __resetTurnActivityForTests } from "@/lib/turnActivity";
import { __resetOutputNotificationsForTests } from "@/lib/turnShared";
import { __clearPendingSummaryRefreshesForTests } from "@/lib/summaryRefresh";
import { __clearTokenCountCacheForTests } from "@/lib/tokenCount";
import { __clearPendingConversationTitlesForTests } from "@/lib/conversationTitle";
import { __resetPackageCachesForTests } from "@/lib/plugins";
import { __resetServiceHealthForTests } from "@/lib/serviceHealth";
import { __resetSkillCacheForTests } from "@/lib/skills";
import { __resetPackageQuietWindowsForTests } from "@/lib/packageHost";
import { __resetRateLimiterForTests } from "@/lib/rateLimiter";
import { forgetAlbumCovers } from "@/lib/media/albumCoverStore";
import { __resetPodcastWatchForTests } from "@/lib/media/podcastWatch";
import { __forgetStackOutagesForTests } from "@/lib/stackEngine";
import { __forgetMissingCodingPieceForTests } from "@/lib/stackCodingPieces";
import { isolateQueueProvidersForTests } from "@/lib/jobs/householdQueue";
import { dropMusicStatusCache } from "@/lib/music/ready";
import {
  people,
  plates,
  unattendedUsage,
  linkedAccounts,
  trackerRows,
  trackers,
  goalReviews,
  inferredLikes,
  urgentEvents, urgentContexts, urgentKindConfig,
  diaryEntries,
  goals,
  mailLocalRules,
  podcastSegmentLinks,
  podcastSegmentRecords,
  podcastWatchEpisodes,
  podcastAdSkips,
  podcastWatches,
  podcastShowKeys,
  alarms,
  worldPlaces,
  quickTimers,
  personCredentials,
  sessions,
  personApiTokens,
  apiKeys,
  gitConnections,
  codingSessions, codingProjects, codingWorktrees, codingPullRequests, codingComputers, computerAccess, computerAudit, computerAuditUnlock,
  codingMessages,
  codingEvents,
  codingTokenUsage,
  memoryRecords,
  memoryEmbeddings,
  pendingEmbeddings,
  pendingMemoryWork,
  episodes,
  episodeEmbeddings,
  pendingEpisodeEmbeddings,
  memoryConsolidationCursor,
  idSequences,
  settingsValues,
  settingsChanges,
  notificationHolds,
  cameraAlertRules,
  safetyAlarms,
  scheduledJobs,
  jobs,
  modelDownloadJobs,
  conversationTurns,
  shares,
  attachments,
  fileBlobRemovals,
  fileContents,
  fileReferences,
  pictureJobs,
  kidUsage,
  videoJobs,
  radioRecordings,
  videoFavorites,
  podcastShowRates,
  creations,
  adultMarkLog,
  loraPeople,
  mediaCollections,
  serviceWalls,
  mediaSubjects,
  activityDismissals,
  mediaProductions,
  filmRuns,
  productionDocuments,
  mediaProgress,
  mediaWatchDays,
  mediaWatchSessions,
  mediaItems,
  contentRatings,
  transcripts,
  musicArtistProfiles,
  musicSongFacts,
  musicDjLines,
  musicAlbumCovers,
  mediaSources,
  newsInterests,
  newsSaves,
  newsReads,
  newsSearchRecents,
  referenceSaves,
  artifacts,
  conversations,
  chatFolders,
  songStyles,
  madeArtists,
  madeAlbums,
  madeRevisions,
  chatFolderShares,
  clonedVoices,
  feeds,
  commands,
  notificationDeliveries,
  issues,
  packageStatus,
  packageInstalls,
  storeIndexState,
  lists,
  hubIdentity,
  hubEndpoints,
  deviceTokens,
  robotCredentials,
  robotPasswordReveals,
  devices,
  passkeyCredentials,
  totpSecrets,
  biometricPrints,
  thingMemory,
  placeViews,
  placeLandmarks,
  deviceStates,
  relationships,
  entities,
  openQuestions,
  replyConstraints,
  replyFeedback,
  grants,
  integrations,
  scheduledTasks,
  approvals,
  routingEmbeddings,
  backupHealth,
  backupTargets,
  receivedBackups,
  nasMounts,
  appUpdateState,
  projects,
  setupState,
  toolAudit,
  toolUndo,
  videoAccountOutbox,
  videoAccountSyncState,
  videoAccountSync,
} from "@/db/schema";

// All test files in one `bun test` run share the same imported `@/db`
// module (Bun's module cache is process-wide, not per-file), so every
// test file clears the tables itself rather than trying to isolate
// per-file databases. Order matters: memoryRecords and sessions/
// personCredentials all reference people, so they're deleted first.
//
// idSequences (lib/memoryId.ts's mem/ent/ep counters) is cleared too: a
// code review (2026-09-04) found it wasn't, so the counters kept
// incrementing across every describe block in a `bun test` run despite
// this function's own comment claiming full per-file isolation. No test
// currently asserts a specific id value (only the id *pattern*), so this
// was silent; clearing it now means a future test that does assert a
// specific id (e.g. the first record created is "mem1-...") won't have a
// hidden dependency on what ran before it in the same process.
// Found the hard way (2026-09-06): calling this outside `bun test` (a
// one-off `bun run` verification script, not the test runner) skips
// bunfig.toml's own preload.ts entirely, so MAIPAI_DATA_DIR is never
// pointed at a throwaway directory - `dataDir` (lib/paths.ts) silently
// falls back to the real household's own data/hub.db, and this function
// wiped it in full: every person, session, and setting gone,
// indistinguishable from a factory reset, with a real household's local
// dev instance sent back to first-run setup. This is the one guard
// standing between "a test file's beforeEach" and "delete a real
// household forever" - refuses to run unless the resolved dataDir is
// unmistakably the disposable one tests/preload.ts creates.
function assertDisposableTestDataDir(): void {
  if (!dataDir.startsWith(tmpdir()) || !dataDir.includes("maipai-home-test-")) {
    throw new Error(
      `resetDb() refused to run: dataDir (${dataDir}) doesn't look like a disposable test directory. ` +
        `This almost always means it was invoked outside 'bun test' (e.g. a one-off 'bun run' script), ` +
        `so MAIPAI_DATA_DIR was never set - proceeding would delete a real household's data.`,
    );
  }
}

export function resetDb(): void {
  (require("@/lib/robotFloor") as typeof import("@/lib/robotFloor")).__resetFloorsForTests();
  const { __setNoticeWriterForTests } = require("@/lib/robotNoticeQueue") as typeof import("@/lib/robotNoticeQueue");
  __setNoticeWriterForTests(null);
  const { __resetRobotNoticeBatteryForTests } = require("@/lib/robotNoticeBattery") as typeof import("@/lib/robotNoticeBattery");
  __resetRobotNoticeBatteryForTests();
  const { __resetRobotHealthForTests } = require("@/lib/robotHealth") as typeof import("@/lib/robotHealth");
  __resetRobotHealthForTests();
  assertDisposableTestDataDir();
  __resetDeviceCommandsForTests();
  __resetRobotSelfTestsForTests();
  __resetServiceHealthForTests();
  db.delete(plates).run();
  db.delete(approvals).run();
  db.delete(setupState).run();
  db.delete(toolAudit).run();
  db.delete(toolUndo).run();
  db.delete(memoryConsolidationCursor).run();
  db.delete(grants).run();
  db.delete(thingMemory).run(); // PERCEPT-19
  db.delete(integrations).run(); // CONN-INSTANCES-01
  db.delete(scheduledTasks).run(); // SCHED-02
  db.delete(openQuestions).run(); // ASK-01: references people
  db.delete(replyConstraints).run(); // CONS-01: conversation-scoped constraints
  db.delete(replyFeedback).run(); // FEED-01: references people and turns
  db.delete(careCards).run(); // CARE-CARD-01: references entities
  db.delete(relationships).run();
  db.delete(entities).run();
  db.delete(receivedBackups).run();
  db.delete(backupHealth).run();
  db.delete(backupTargets).run();
  db.delete(nasMounts).run();
  db.delete(appUpdateState).run();
  // FACE-03: sessions.device_id now references devices.id, so sessions
  // must be deleted before devices below - moved up from its old spot
  // beside personCredentials/people at the bottom of this function,
  // which is still correct for THAT reference but is after devices, and
  // a table can only be safely deleted before every table it references,
  // not just one of them.
  db.delete(sessions).run();
  db.delete(deviceTokens).run();
  db.delete(robotCredentials).run();
  db.delete(robotPasswordReveals).run();
  db.delete(deviceStates).run();
  // ROBOT-MEMORY-01: memory_records.device_id cascades, so the rows that reference a record go first.
  db.delete(memoryEmbeddings).run();
  db.delete(pendingEmbeddings).run();
  db.delete(pendingMemoryWork).run();
  db.delete(devices).run();
  db.delete(passkeyCredentials).run();
  db.delete(totpSecrets).run();
  db.delete(biometricPrints).run();
  db.delete(placeViews).run();
  db.delete(placeLandmarks).run();
  db.delete(hubEndpoints).run();
  db.delete(hubIdentity).run();
  db.delete(routingEmbeddings).run();
  db.delete(issues).run();
  db.delete(packageInstalls).run();
  db.delete(storeIndexState).run();
  db.delete(lists).run();
  db.delete(packageStatus).run();
  db.delete(notificationDeliveries).run();
  db.delete(commands).run();
  __resetCommandsCacheForTests();
  db.delete(scheduledJobs).run();
  db.delete(alarms).run();
  db.delete(worldPlaces).run();
  db.delete(quickTimers).run();
  db.delete(jobs).run();
  db.delete(modelDownloadJobs).run();
  db.delete(clonedVoices).run();
  db.delete(feeds).run();
  db.delete(pendingEpisodeEmbeddings).run();
  db.delete(episodeEmbeddings).run();
  db.delete(episodes).run();
  db.delete(projects).run(); // PROJECT-RUN-01: references people
  db.delete(fileReferences).run(); // LIBRARY-DEDUP-01: references attachments and file_contents, deleted first
  db.delete(fileBlobRemovals).run();
  db.delete(shares).run(); // STORE-SHARE-01: references attachments (the file table), deleted first
  db.delete(attachments).run();
  db.delete(fileContents).run();
  db.delete(kidUsage).run(); // KIDS-CREATE-01: references people
  db.delete(pictureJobs).run(); // IMGGEN-HOME-01: references people
  __resetMusicJobsForTests();
  db.delete(musicJobs).run();
  db.delete(videoFavorites).run(); // VIDEO-UI-06: references people
  db.delete(podcastShowRates).run(); // PODCAST-RATE-01: references people
  db.delete(creations).run(); // CREATOR-02: references people (creation_cast goes with it)
  db.delete(adultMarkLog).run(); // ADULT-LOCK-06
  db.delete(videoJobs).run(); // VIDEO-GEN-05: references people
  db.delete(radioRecordings).run(); // RADIO-05: references people
  db.delete(loraPeople).run(); // STACK-LORAS-01: the named adults of a style
  installFakeLoraStack(); // STACK-LORAS-01: the Stack holds the library; every test starts with an empty fake one
  db.delete(podcastSegmentLinks).run();
  db.delete(podcastSegmentRecords).run();
  db.delete(podcastAdSkips).run();
  db.delete(podcastWatchEpisodes).run();
  db.delete(podcastWatches).run();
  __resetPodcastWatchForTests();
  db.delete(podcastShowKeys).run();
  db.delete(mediaCollections).run(); // MEDIA-LIB-01: progress and collections reference people and items, items reference sources
  db.delete(mediaProgress).run();
  db.delete(mediaWatchSessions).run();
  db.delete(mediaWatchDays).run();
  db.delete(transcripts).run();
  db.delete(contentRatings).run(); // RATE-INGEST-01: stored ratings of the rows below
  db.delete(mediaItems).run();
  db.delete(musicArtistProfiles).run();
  db.delete(musicSongFacts).run();
  db.delete(musicDjLines).run();
  db.delete(musicAlbumCovers).run();
  forgetAlbumCovers();
  db.delete(mediaSources).run();
  db.delete(newsInterests).run(); // NEWS-02: reference people
  db.delete(newsSaves).run();
  db.delete(newsReads).run();
  db.delete(newsSearchRecents).run();
  db.delete(referenceSaves).run();
  db.delete(artifacts).run(); // the chat program's generated-document versions, reference conversations and conversation_turns
  db.delete(conversationTurns).run();
  db.delete(conversations).run();
  db.delete(chatFolderShares).run(); // PROJECTS-P1
  db.delete(chatFolders).run(); // PROJECTS-01a: conversations reference it
  db.delete(memoryEmbeddings).run();
  db.delete(pendingEmbeddings).run();
  db.delete(pendingMemoryWork).run();
  db.delete(memoryRecords).run();
  db.delete(notificationHolds).run();
  db.delete(cameraAlertRules).run();
  db.delete(safetyAlarms).run();
  db.delete(settingsValues).run();
  db.delete(settingsChanges).run();
  // lib/settings.ts's own resolveStoredValue() cache (added in a latency
  // pass, 2026-09-06): the same "cleared here too" fix idSequences got
  // below, and for the identical reason - a value cached by one test file
  // would otherwise survive this table wipe and leak into the next one,
  // since every test file in one `bun test` run shares the same imported
  // settings.ts module instance.
  __resetSettingsCacheForTests();
  // GATE-FIX-03: no test meets the real clock's quiet hours by accident.
  quietHoursAwayFromNow();
  // lib/turnActivity.ts's own "a turn ran recently" flag (also added in
  // that pass): the memory judge's runJudgeBatch() skips its whole batch
  // while this says a turn is active, and it's real wall-clock state, not
  // DB-backed - a chatTurn.test.ts/tier2.test.ts run moments before a
  // memoryJudge.test.ts one in the same process would otherwise cause a
  // real, order-dependent test failure, not just stale data.
  __resetTurnActivityForTests();
  __resetEffortLevelsForTests();
  __resetRingForTests(); __resetDigestForTests(); __resetShapesForTests();   // DETAIL: process memory keyed by person and robot
  // the retired turn engine's own debounced post-turn summary refresh (issue #45):
  // a code review found every test file calling runTurn() left one of
  // these timers outstanding at DEFAULT_IDLE_WINDOW_MS (20s) - most
  // finish well before that, so it fires later against whatever the NEXT
  // test's own resetDb() call has already replaced the database with.
  // Harmless today (maybeRefreshConversationSummary()'s own not-found
  // guard), but still real background work racing unrelated tests for no
  // reason - cleared here so every file already calling resetDb() in its
  // own beforeEach gets this for free, matching __resetTurnActivityForTests()
  // just above for the identical reason.
  __clearPendingSummaryRefreshesForTests();
  __clearTokenCountCacheForTests();
  __clearPendingConversationTitlesForTests();
  // lib/plugins.ts's/lib/skills.ts's own mtime-keyed manifest/recipe/skill
  // caches (same pass): no test writes a bundled package's files today,
  // but they're cleared here too on the same "don't rely on that staying
  // true" reasoning as the two resets above (a code review, 2026-09-06,
  // flagged the asymmetry - these two caches were the only ones of the
  // five this pass added that reset-db.ts didn't already clear).
  __resetPackageCachesForTests();
  __resetSkillCacheForTests();
  // getmaipai/home#216: bun runs every test file of one `bun test` in ONE
  // process, so module-level state a test leaves behind is the next
  // file's starting state. Three such leaks broke tests that pass alone:
  // packageHost.ts's per-host quiet window (a 503 scripted for one file's
  // warm test put geocoding-api.open-meteo.com to sleep for an hour, and
  // every later weather test in the shard got "asked Home to slow down"),
  // the shared token-bucket rate limiter, and stackEngine.ts's remembered
  // refusals and outages (a 503 scripted in one file read as "chat is
  // offline" in a later one). Cleared here, so a file's beforeEach never
  // has to know which other file ran before it.
  __resetPackageQuietWindowsForTests();
  __resetRateLimiterForTests();
  __forgetStackOutagesForTests();
  __forgetMissingCodingPieceForTests();
  // The music status is remembered for 20 s, and a "ready" for five minutes more. voiceCallReady.test.ts reads health through the default
  // scripted Stack, which answers "ready", and the next file in the process (writingFormatTool.test.ts) was then offered the music tools and
  // lost writing_format to the tool budget (2026-12-14). A fresh database starts with no remembered music status.
  dropMusicStatusCache();
  // The shelf (news stories, podcast episodes) is its own database file beside this one, so deleting tables does not empty it. The news
  // tests emptied it before each of their tests but not after the last, and the next file's ratings sweep counted the two stories
  // newsFocal.test.ts left (rateIngest.test.ts: "Expected: 6, Received: 8", 2026-12-14). A fresh database starts with an empty shelf.
  // The household queue remembers recent chat turns in memory and holds a Max job until chat has been quiet for a minute. A file that
  // ran a chat turn (slotPicks.test.ts) made videoEditQueue.test.ts's Max edit wait past its 8 s limit. A fresh database has no turns.
  resetChatActivityForTests();
  __resetSharedShelfStoreForTests();
  for (const name of ["knowledge.db", "knowledge.db-wal", "knowledge.db-shm"]) rmSync(join(cacheDir, name), { force: true });
  // The queue keeps the last entries it saw (module state); a test that removed its provider without a final release left a running Max job there, which made later files see an open Max window.
  isolateQueueProvidersForTests()();
  // ROUTE-02: the ordinary tool set is read from routing stats once per
  // installed set (boot); a fresh database is a fresh boot.
  __resetOutputNotificationsForTests(); // CHAT-02: once-per-turn notification keys
  db.delete(idSequences).run();
  db.delete(serviceWalls).run();
  db.delete(alarms).run();
  db.delete(worldPlaces).run();
  db.delete(quickTimers).run();
  db.delete(gitConnections).run();
  db.delete(codingMessages).run();
  db.delete(codingEvents).run();
  db.delete(codingPullRequests).run(); db.delete(codingWorktrees).run(); db.delete(codingProjects).run(); // CODE-PROJECT-01: reference people
  db.delete(codingSessions).run();
  db.delete(apiKeys).run();
  db.delete(personApiTokens).run();
  db.delete(codingTokenUsage).run();
  db.delete(personCredentials).run();
  db.delete(songStyles).run(); // MUSIC-STUDIO-S2: owned by a person
  db.delete(madeArtists).run(); // MUSIC-LISTEN-C5
  db.delete(madeAlbums).run(); // MUSIC-STUDIO-ALBUM
  db.delete(madeRevisions).run(); // MUSIC-STUDIO-EDIT
  db.delete(mediaProductions).run();
  db.delete(productionDocuments).run();
  db.delete(filmRuns).run();
  db.delete(mediaSubjects).run(); // IMG-SUBJECT-01: owner_person_id references people
  db.delete(savedTemplates).run(); // TEMPLATE-02: owner_person_id references people
  db.delete(activityDismissals).run(); // ACTIVITY-CLEAR-01: person_id references people
  db.delete(mailLocalRules).run(); // MAIL-ANALYZE-06: person_id references people
  db.delete(linkedAccounts).run(); // ACCT-STORE-01: person_id references people
  db.delete(videoAccountOutbox).run(); db.delete(videoAccountSyncState).run(); db.delete(videoAccountSync).run(); // YT-SYNC-01
  db.delete(trackerRows).run(); db.delete(trackers).run(); // HOME-11: owner_person_id references people
  db.delete(inferredLikes).run(); // PM-L2: person_id references people
  db.delete(urgentEvents).run(); db.delete(urgentContexts).run(); db.delete(urgentKindConfig).run(); // CL-URGENT
  db.delete(diaryEntries).run();
  db.delete(goalReviews).run(); db.delete(goals).run(); // HOME-09: person_id references people
  db.insert(computerAuditUnlock).values({ one: 1 }).onConflictDoNothing().run(); db.delete(computerAudit).run(); db.delete(computerAuditUnlock).run(); // PC-GRANTS-01: append-only otherwise
  db.delete(computerAccess).run(); // PC-GRANTS-01: references coding_computers and people
  db.delete(codingComputers).run(); // CODE-COMPUTER-01: person_id references people
  db.delete(unattendedUsage).run();
  db.delete(people).run();
  // Turn tests measure the plain written-reply path. The default Rescue search assist holds an adult reply for its 16-token lookup-claim check (its own tests set it back), which broke dozens of turn tests (2026-12-06).
  setHouseholdSettingValue("chat.search_assist", "off");
}

/** For the few tests of the search assist's own default: undo resetDb()'s Off pin so the key reads its registered default (Rescue). */
export function restoreSearchAssistDefaultForTests(): void {
  db.delete(settingsValues).run();
  __resetSettingsCacheForTests();
}
