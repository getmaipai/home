// SINGLE-INSTANCE-01 (#194): must stay the FIRST import. It refuses a stray
// data directory and takes the data directory's one-hub lock before any
// later import (app, db, keystore) can open the database.
import { instanceLock } from "@/lib/bootGuard";
import { reportStorageWait } from "@/lib/holdNotice";
import { startStorageWatch } from "@/lib/storageWatch";
import { registerHomeMoveUsers } from "@/lib/moveUsersHome";
import { MOVE_EXIT_CODE, proveMoveAtBoot, reportMoveOutcome } from "@/lib/moveControl";
import { bootLocations } from "@/lib/paths";
import { checkStackUrlAtBoot } from "@/lib/stackEngine";
import { startInboundLoop } from "@/lib/inbound/service";
import { resumeMusicJobs } from "@/lib/music/jobs";
import { createProactiveScheduler } from "@/lib/accounts/proactiveScheduler";
import { replyAlertChecks } from "@/lib/accounts/proactiveWiring";
import { morningNoteChecks } from "@/lib/accounts/morningNote";
import { teenBriefChecks } from "@/lib/teenBriefChecks";
import { calendarClashChecks } from "@/lib/accounts/calendarClash";
import { calendarSoonChecks } from "@/lib/accounts/calendarSoon";
import { openCalendarSessionFor, openReplyCheckClient } from "@/lib/accounts/sessions";
import { sweepNowPlaying } from "@/lib/music/nowPlaying";
import { startLiveArtSweep } from "@/lib/companionArtCheck";
import { registerCompanionNotificationResolver } from "@/lib/companionsApp";
import { registerNoticeReadAloud } from "@/lib/noticeReadAloud";
import { reconcileInterruptedPackJobs } from "@/lib/companionPackMaker";
import { reconcileInterruptedEditJobs } from "@/lib/imageEdit";
import { sweepStalePresence } from "@/lib/handoff";
import { sweepAbandonedDrafts } from "@/lib/sweepAbandonedDrafts";
import { sweepStaleDownloads } from "@/lib/modelDownload";
import { startTrashSweeper } from "@/lib/trash/sweep";
import { startMediaScanner } from "@/lib/media/scan";
import { setProfileSource } from "@/lib/jobs/admissionFit";
import { startStackHardwareRefresh } from "@/lib/jobs/stackHardware";
import { startCodingRuntime } from "@/lib/codingRuntime";
import { configureSandboxListener, stopSandboxListener } from "@/lib/codingSandboxListener";
import { setQuietConfigSource } from "@/lib/jobs/householdQueue";
import { wireQueuePolicy } from "@/lib/jobs/queuePolicy";
import { profileSourceFromSettings } from "@/lib/jobs/profileSource";
import { getHouseholdSettingValue } from "@/lib/settings";
import { resumePictureJobs } from "@/lib/pictures/jobs";
import { resumeVideoJobs } from "@/lib/videos/jobs";
import { app } from "@/app";
import { ensureCoreJob, isWorkbench, runDueJobs, runTimeCriticalJobs } from "@/lib/scheduler";
import { kickFingerprintPass, watchForFpcalc } from "@/lib/music/fingerprintStore";
import { registerScheduleReconcile, registerScheduleRecheck } from "@/lib/schedules/reconcile";
import { warmHostIndex } from "@/lib/blocklists/hostLists";
import { reverifyStoredLists } from "@/lib/blocklists/listStore";
import { runPlugin, registerAllPackageNotificationTypes, registerAllPackageProjectTypes, runDueWarmJobs } from "@/lib/plugins";
import { cleanupStaleSnapshots } from "@/lib/backup";
import { sampleEngineStats } from "@/lib/engineStats";
import { startAllSidecars, registerGracefulExit } from "@/lib/sidecars";
import { startRobotHosts } from "@/lib/robotHost";
import { startRobotOfflineWatch } from "@/lib/robotOfflineWatch";
import { startRobotStatusSweep } from "@/lib/robotStatusHistory";
import { startTurnTraceSweep } from "@/lib/robotTurnTrace";
import { startCareNotices } from "@/lib/careNotices";
import { consolidationTick } from "@/lib/learning/consolidation";
import { startHomeKeeperSync } from "@/lib/homeKeeper";
import { startKiwixSidecar } from "@/lib/kiwixSidecar";
import { resumeReferenceJobsOnBoot } from "@/lib/referencePresetEngine";
import { initCrashBootHold } from "@/lib/dirtyBoot";
import { sweepOrphanEngineProcesses, getChatClient, setWarmupPrompt } from "@/lib/llmSupervisor";
import { turnWarmupPrompt, turnWarmupRequest } from "@/lib/turnMachine/warmup";
import { warmSpokenPrefixAtBoot } from "@/lib/prefixPrewarm";
import { engineWarmupsForStackRoles } from "@/lib/engineBoot";
import { runAllSmokeTests } from "@/lib/smoke";
import { startConversationTitleSweep } from "@/lib/conversationTitle";
import { startIdleSweep, registerDenoHostGracefulExit } from "@/lib/denoHost";
import { setInstalledBasesProvider } from "@/lib/loras/baseFamilies";
import { installedBasesNow } from "@/lib/loras/readiness";
import { hasHouseholdLeaf, getHouseholdLeafForServer, checkLeafExpiry, registerRenewFixHandler } from "@/lib/householdCa";
import { advertiseMdns } from "@/lib/mdns";
import { startDiscoveryTimer } from "@/lib/connectors/discovery";
import { startHomeListeners, attachHouseholdTlsRebind } from "@/lib/homeListeners";
import { raiseIssue } from "@/lib/issues";
import { startWyomingServer } from "@/lib/wyomingServer";
import { websocket } from "hono/bun";
import { seedHlcFromDatabase } from "@/lib/hlc";
import { reclaimQueuedBlobsInBackground } from "@/lib/fileBlobs";
import { recoverInterruptedJobsAtBoot } from "@/lib/modelDownloadJobs";
import { recoverAllApplies } from "@/lib/codingApplyRecover";
import { startupUrls } from "@/lib/startupUrls";
import { detectLanIps } from "@/lib/hubEndpoints";
import { getTailscaleLeafForServer } from "@/lib/tailscale";
import { configuredHubPort, configuredLanExposure } from "@/lib/networkSettings";
import { installConsoleFileMirror, installFatalErrorHandlers, appendLogLine } from "@/lib/log";
import { shutdownEngines } from "@/lib/hubShutdown";
import { ensureSecretPepperReady } from "@/lib/secret";
import { KeystoreProtectionFailedError } from "@/lib/keystore";
import { recordBootGap, recordStatusSample, pruneStatusEvents } from "@/lib/statusHistory";
import { runConfiguredInternetProbe } from "@/lib/internetProbe";
import { warmStack } from "@/lib/stackWarmup";
import { pictureEngineReady } from "@/lib/pictures/ready";
import { videoEngineReady } from "@/lib/videos/ready";
import { musicEngineReady } from "@/lib/music/ready";
import { notifyHostGuardRestart } from "@/lib/hostGuardNotice";
import { pushCodingSettings } from "@/lib/stackCodingSync";
import { pruneClosedPushDevices } from "@/lib/closedBrowserPush";
import { syncStackDiskConfig, startStackDeclaredFoldersSync } from "@/lib/storage";
import { syncStackRequirementIssue } from "@/lib/stackRequirement";
import { initSafetyAlarm } from "@/lib/safetyAlarm";
import { tickUrgent } from "@/lib/urgent";
import { startFrigateIngestFromSettings } from "@/lib/perception/frigateMqtt";
import { warmHouseRegistries } from "@/lib/house/cache";
import { deliverRecognitionToCameraAlerts } from "@/lib/perception/frigateMqtt";
import { migratePendingAsksThroughGate } from "@/lib/gate/pendingAskMigration";
import { registerCompanionReadGate } from "@/lib/memory";
import { maySeeSynth, synthById } from "@/lib/synths";
import { migrateOwnerJsonAll } from "@/lib/householdCompanions";
import { migrateWikipediaFallbackToSourceMode } from "@/lib/retrieval/sourceModeMigration";
import { migrateRobotsSwitch } from "@/lib/robotsSwitchMigration";
import { backfillSoundOnlyClips } from "@/lib/videos/soundStampBackfill";
import { migrateTierSlots } from "@/lib/tierSlotMigration";
import { migrateTierKeysToFeatureIds } from "@/lib/tierKeyMigration";
import { startStackChoiceSync } from "@/lib/stackChoiceSnapshot";
import { startFeatureLevelSync } from "@/lib/featureLevels";
import { migrateMediaSettings } from "@/lib/settingsMediaMigration";
import { purgeLegacyHubLogs } from "@/lib/legacyHubLogPurge";
import { startConfiguredEngineLinkIfSelected, stopConfiguredEngineLink } from "@/lib/remoteStackSettings";
import { ensureSetupState } from "@/lib/setupState";
import { restoreWasApplied } from "@/db";
import { syncTailscaleRenewalSetting } from "@/lib/tailscale";
import { startDdgsStackSync } from "@/lib/retrieval/ddgsStackSync";
import { startStackSelfHealWatch } from "@/lib/stackSelfHeal";
import { startPodcastWatchSync } from "@/lib/media/podcastWatch";
import { startBrowserNeedsYouSync } from "@/lib/stack/browserNeedsYou";
import { startCanary } from "@/lib/canary";
import { startPerfWatch } from "@/lib/perfWatch";
import { noticeGuestsWithoutControls } from "@/lib/guestControlsNotice";
import { startTranscriptMoveJob } from "@/lib/codingTranscriptJob";

const configuredPort = configuredHubPort();
startPerfWatch();
purgeLegacyHubLogs();
initSafetyAlarm();
// SHB-14: load the device list at start, so the first request after a restart already has the house tool.
try { warmHouseRegistries(); } catch { /* the first house request warms it */ }
try { startFrigateIngestFromSettings({ onResult: (result, id, meta) => { void deliverRecognitionToCameraAlerts(result, id, undefined, meta).catch((error) => console.warn(`[camera-alerts] delivery failed: ${(error as Error).message}`)); } }); } catch { /* optional LAN ingest must never hold boot */ }
installConsoleFileMirror();
installFatalErrorHandlers(shutdownEngines);

// core-v0.1.0's keystore refuses to silently fall back to an unprotected
// plaintext key when Windows DPAPI fails (KeystoreProtectionFailedError,
// where the old code used to write the raw key to disk instead). Forcing
// the household's own pepper to resolve here, before the server accepts
// a single request, turns that into a refused boot with a clear reason
// instead of a random first sign-in's own opaque 500.
try {
  ensureSecretPepperReady();
} catch (err) {
  if (err instanceof KeystoreProtectionFailedError) {
    appendLogLine(`[fatal] boot refused: ${err.message}`);
    console.error(`[fatal] boot refused: ${err.message}`);
    process.exit(1);
  }
  throw err;
}

// FAST-01: set up the warmup prompt provider for cache priming after engine
// spawn: the one turn path's stable prefix and tools block, so the primed
// prefix is the one a real turn reuses.
setWarmupPrompt(turnWarmupPrompt);

// COR-6 (code review, 2026-09-06): before anything below this line can
// possibly write a fresh hlc, recover monotonicity from every table that
// stamps one, not just settings_values (lib/settings.ts's own narrower
// module-load seeding, still there - see lib/hlc.ts's own header on why
// the wider seed lives here instead of scattered per-table).
seedHlcFromDatabase();
notifyHostGuardRestart();
// LIBRARY-DEDUP-01: remove duplicate copies of identical files the migration folded into one stored file (off the boot path).
reclaimQueuedBlobsInBackground();
ensureSetupState(restoreWasApplied ? "restore" : "wizard");
// Remote Stack links are optional boot work. The state machine starts its
// SSH/DNS/probe work asynchronously, so a missing or offline engine never
// holds Home's HTTP server startup.
try { startConfiguredEngineLinkIfSelected(); }
catch (err) { console.error(`[index] engine link failed to start: ${(err as Error).message}`); }
void syncStackRequirementIssue();
void reportStorageWait(bootLocations.recordPath).catch((err: unknown) => console.warn("could not report the storage wait:", err));
// DATA-LOCATION-01e: a drive unplugged after boot is invisible until the next restart, so the recorded folders are re-read on a timer and each missing class keeps one Repairs row.
startStorageWatch(bootLocations);
// DATA-LOCATION-02d: the users of each class that can move with the hub up.
registerHomeMoveUsers();
// STACK-WARM-01: ask the Stack to have chat, memory and voice loaded so the first message is not a cold start.
void warmStack();
// LAT-GATE-01: the first chat after a start waited up to 2 s for the picture, video and music engine checks (each is cached after its first read,
// and the first read waits for the Stack). Read them once now and again after the Stack has loaded, so no person's first message pays for it.
for (const delayMs of [3_000, 25_000]) {
  const timer = setTimeout(() => { void Promise.allSettled([pictureEngineReady(), videoEngineReady(true), musicEngineReady()]); }, delayMs);
  (timer as { unref?: () => void }).unref?.();
}
// VOICE-PREWARM-01: the first spoken turn after a restart should not read the prompt cold; warm its shared start.
warmSpokenPrefixAtBoot(() => turnWarmupRequest("spoken"));
// WRITTEN-WARM-01: the same for written chat (its tools block is about 5,000 tokens), started after the spoken warm so the engine reads one at a time.
warmSpokenPrefixAtBoot(() => turnWarmupRequest("written"), undefined, undefined, 20_000, "written");
// COMPANION-ART-CHECK-01: companion art that was live before art was checked is checked once; what fails is narrowed to the audience it does pass.
startLiveArtSweep();
try { reconcileInterruptedPackJobs(); } catch (error) { console.warn(`[pack-maker] could not reconcile interrupted jobs: ${(error as Error).message}`); }
try { reconcileInterruptedEditJobs(); } catch (error) { console.warn(`[image-edit] could not reconcile interrupted edits: ${(error as Error).message}`); }
try { sweepAbandonedDrafts(); } catch { /* maintenance sweep is disposable */ }
try { sweepStalePresence(); } catch { /* the next read or write sweeps again */ }
setInterval(() => { try { sweepAbandonedDrafts(); } catch { /* maintenance sweep is disposable */ } }, 60 * 60 * 1000).unref();
// CL-URGENT: a fall unanswered for 15 s, a crying child with no adult for 30 s and the child-danger follow-ups are due on a clock. Off (and free) until urgent.enabled.
setInterval(() => { void tickUrgent().catch(() => console.error("[urgent] the follow-up check could not run")); }, 1000).unref();
setInterval(() => { try { sweepNowPlaying(); } catch { /* expiry maintenance is disposable */ } }, 30_000).unref();
// CL-CONSOLIDATION: idle-time upkeep of what Home learned. Free until learning.consolidation.enabled; never blocks a turn.
setInterval(() => { try { consolidationTick(Date.now()); } catch { /* upkeep is disposable; the next tick retries */ } }, 60_000).unref();
function sweepDownloads(): void {
  try {
    const { removed, bytes } = sweepStaleDownloads();
    if (removed) appendLogLine(JSON.stringify({ event: "sweep.downloads", removed, bytes }));
  } catch { /* maintenance sweep is disposable */ }
}
sweepDownloads();
setInterval(sweepDownloads, 60 * 60 * 1000).unref();
// W3-B2: reply alerts. The scheduler decides what is due; a check exists only for an adult who turned the switch on.
// CALENDAR-CLASH rides the same scheduler: one check per switched-on adult with a calendar grant, every hour.
const proactive = createProactiveScheduler({ checks: async () => [...await replyAlertChecks({ openClient: (person, account) => openReplyCheckClient(person, account) }), ...morningNoteChecks(), ...teenBriefChecks(), ...await calendarClashChecks({ openSession: (person, account) => openCalendarSessionFor(person, account, "calendar_read") }), ...await calendarSoonChecks()] });
setInterval(() => { void proactive.tick().catch(() => console.error("[proactive] the scheduled checks could not run")); }, 60_000).unref();
await recordBootGap();
void recordStatusSample();
watchForFpcalc();
setTimeout(() => { void kickFingerprintPass(); }, 90_000).unref();
setInterval(() => { void kickFingerprintPass(); }, 60 * 60 * 1000).unref();

// COR-8 (code review, 2026-09-06): activeJob (lib/modelDownloadJobs.ts)
// is in-memory only and always starts null on a fresh process - a crash
// mid-download left the job ROW in whatever non-terminal status it was
// in, with GET /models/:id/select-status reporting that phantom job
// forever. Correcting it once, here, before anything else touches
// download-job state.
recoverInterruptedJobsAtBoot();
void recoverAllApplies().catch(() => undefined); // picks up applies that stopped between the journal and the last write
try { const { recoverInterruptedPackageInstalls } = await import("@/lib/store"); const result = recoverInterruptedPackageInstalls(); if (result.handled || result.repairNeeded.length) console.log(`[boot] recovered ${result.handled} interrupted package install(s); repair needed: ${result.repairNeeded.join(", ") || "none"}`); } catch { /* package recovery is disposable */ }
registerCompanionReadGate((actor, id) => { const synth = synthById(id); return !!synth && maySeeSynth(actor, synth); });
migrateOwnerJsonAll();
// BUNDLED-SYNTH-01: the shipped companions become ordinary synths with their own folders (same ids; idempotent; dry-run line first; receipt at GET /api/companions/my/bundled-migration).
try { const mod = await import("@/lib/bundledSynthsMigration"); const plan = mod.seedBundledSynths(); for (const line of plan.lines.filter((l) => l.action !== "kept")) console.log(`[boot] shipped synths dry run: ${line.id} would be ${line.action}${line.note ? `: ${line.note}` : ""}`); const report = mod.seedBundledSynths({ apply: true }); mod.recordLastBundledRun(report); for (const line of report.lines.filter((l) => l.action === "skipped")) console.log(`[boot] shipped synths: ${line.id} skipped: ${line.note ?? ""}`); } catch (error) { console.error("[boot] shipped synths could not be seeded; the packages still serve:", error instanceof Error ? error.message : error); }
// LINK-01: private forks become links in place (idempotent; a backup of each manifest goes under data/backups/linked-companions/).
try { const { migrateForksToLinks } = await import("@/lib/linkedCompanionsMigration"); const plan = migrateForksToLinks(); for (const line of plan.lines) console.log(`[boot] linked companions dry run: ${line.id} would be ${line.action}${line.synth_id ? ` (synth ${line.synth_id})` : ""}${line.note ? `: ${line.note}` : ""}`); const report = migrateForksToLinks({ apply: true }); (await import("@/lib/linkedCompanionsMigration")).recordLastMigration(report); for (const line of report.lines.filter((l) => l.action === "skipped" || l.action === "kept")) console.log(`[boot] linked companions: ${line.id} left untouched: ${line.note ?? line.action}`); const done = report.lines.filter((line) => line.action === "converted" || line.action === "merged"); if (done.length || report.repoints.length) console.log(`[boot] linked companions: ${done.length} converted or merged; repoints: ${report.repoints.join("; ") || "none"}`); } catch (error) { console.error("[boot] linked companion migration failed; forks stay as they are:", error instanceof Error ? error.message : error); }
try { const { migratePointersToLinks, recordLastPointerRun } = await import("@/lib/pointerLinksMigration"); const plan = migratePointersToLinks(); for (const l of plan.lines.filter((x) => x.action === "converted")) console.log(`[boot] chosen companions dry run: ${l.person_id} would move from ${l.from} to a link of it`); const report = migratePointersToLinks({ apply: true }); recordLastPointerRun(report); const n = report.lines.filter((x) => x.action === "converted").length; if (n) console.log(`[boot] chosen companions: ${n} became links`); for (const l of report.lines.filter((x) => x.action === "skipped")) console.log(`[boot] chosen companions: ${l.person_id} left as is: ${l.note ?? ""}`); } catch (error) { console.error("[boot] chosen companions could not be moved to links; they stay as they are:", error instanceof Error ? error.message : error); }

// The scheduler's own timer: app.ts/routes stay import-only (no side
// effects) so tests booting the app via Hono's .request() never start a
// live interval; this is the one real entrypoint. 60s poll, not
// per-second: nothing scheduled through this slice needs finer
// granularity than a minute (see lib/scheduler.ts for what "when"
// supports). Seeds the one core job memory.ts's runMaintenance has
// wanted since it shipped ("no scheduler exists yet... manually-
// triggered for now"): daily, idempotent, safe to call on every boot.
// SCHED-02: reconcile the Home Assistant automations Home made, on every Home Assistant connect.
registerScheduleReconcile();
registerScheduleRecheck();
ensureCoreJob("schedules.reconcile", "every:5m");
ensureCoreJob("memory.maintenance", "every:1d");
ensureCoreJob("memory.follow_through", "every:1h");
ensureCoreJob("talent.life.tick", "every:1d");
ensureCoreJob("talent.history.refresh", "every:1d");
ensureCoreJob("talent.shows.due", "every:15m");
ensureCoreJob("media.youtube_follows", "every:1m");
ensureCoreJob("youtube.exits.watch", "every:1m");
// AUDIT-PERF-01: finished one-shot jobs older than 30 days are deleted once a week.
ensureCoreJob("scheduler.prune", "every:7d");
ensureCoreJob("conversation.retention", "every:1d");
ensureCoreJob("notifications.deliver_held", "every:1m");
ensureCoreJob("robot.offers.tick", "every:1m");
// Errands move one bounded step per tick; without this row none of them ever runs.
ensureCoreJob("errand.tick", "every:1m");
// CODE-PR-05: reads the checks of pushed Code branches that have a pull request; quiet and idle when nothing is due.
ensureCoreJob("coding.checks_watch", "every:1m");
// RATE-INGEST-01: stored content is rated in the background; one sweep right after boot, not blocking it.
ensureCoreJob("ratings.sweep", "every:10m");
// CODE-08 (C12): the periodic divergence check of the Code chat copy, one bounded chunk of sessions a tick, whatever the read flag says.
ensureCoreJob("coding.parts_sweep", "every:10m");
void import("@/lib/filter/ratingsSweep").then(({ runRatingsSweep }) => runRatingsSweep()).catch(() => undefined);
// A memory whose embed() call failed at write time (embed backend down,
// or a transient error) sits in pending_embeddings until this retries
// it; every:1m is the finest grain the scheduler's own grammar supports,
// same real-minute cadence the plan asks for ("a core job retries every
// minute").
ensureCoreJob("memory.embedding_retry", "every:1m");
// HOME-08: edits made to a notes vault outside Home are caught by a debounced folder watcher plus an hourly hash sweep.
// Rule 12 steps 9 and 11: the transcript move job; it runs while the household setting `coding.transcript_shadow` is on (the default).
const transcriptMoveJob = startTranscriptMoveJob();
let notesWatcher: { close(): void } | null = null;
let notesWatcherClosed = false;
void import("@/lib/notes/watcher").then(({ startNotesWatcher }) => { if (!notesWatcherClosed) notesWatcher = startNotesWatcher(); })
  .catch((error) => console.warn(`[notes] watcher did not start (${error instanceof Error ? error.name : "error"})`));
// The memory judge (step 6): "a post-turn core job" - every:1m so a
// household sees what got remembered soon after the conversation that
// produced it, not on the next day's maintenance pass. Consolidate is
// explicitly weekly per the plan; every:7d is the scheduler's own
// grammar for that (lib/scheduler.ts's `when` support, no time-of-day
// concept, same documented gap backup.run's own comment names).
ensureCoreJob("memory.judge", "every:1m");
ensureCoreJob("memory.hindsight", "every:10m");
ensureCoreJob("memory.consolidate", "every:7d");
// KS-05: the news shelf. Every 15 minutes is the polling floor; each feed
// still waits for its own interval (news.poll_interval_s). The prune is daily.
ensureCoreJob("news.shelf.poll", "every:15m");
ensureCoreJob("news.full_text.prefetch", "every:1m");
ensureCoreJob("news.shelf.prune", "every:1d");
ensureCoreJob("news.shelf.summaries", "every:15m");
// 2.5 asks for "daily at a household-set time in the nightly window";
// the scheduler's `when` grammar has no time-of-day concept yet (a
// pre-existing, already-documented gap, see lib/scheduler.ts's own header
// comment), so this is a relative daily interval from whenever the job
// first seeds, not a real nightly-window guarantee.
ensureCoreJob("backup.run", "every:1d");
// SAFE-03: a weekly restore of the newest backup into a temp folder; waits while a person is active.
ensureCoreJob("backup.restore_check", "every:7d");
// Step 9: the disk-full policy's own "then a Repairs item" half - see
// lib/storage.ts's own header for why "caches first" needs no job at
// all here (already automatic in lib/packageCache.ts). Every 1h, not
// daily: unlike a backup, running low on disk is not something a
// household should ever wait most of a day to hear about.
ensureCoreJob("storage.check_disk_full", "every:1h");
// STORE-CAP-01: a directory walk under attachmentsDir compared against
// every File record's storage_path - real I/O work, not a cheap statfs
// call, so daily like backup.run rather than hourly like the disk-full
// check above.
ensureCoreJob("storage.reconcile_files", "every:1d");
// A dead/outdated/misconfigured SearXNG instance is the same "don't wait
// most of a day to hear about it" shape as disk space, not the leaf
// cert's own 1d cadence (lib/searxngHealth.ts's own header has the full
// reasoning) - a no-op tick for a household that hasn't configured web
// search at all. SEARCH-HEALTH-01: the tick itself is every 15 minutes
// (the scheduler's own recurrence is fixed per job, not conditional),
// but `checkSearxngHealth()` only actually probes that often while
// search is down or degraded, its own throttle for the healthy case -
// a review, 2026-09-24, caught the first cut probing unconditionally
// at this cadence, 96 real requests a day against a healthy instance
// with no need, exactly the fan-out THIRD-PARTY-SERVICES.md rules out.
// A tick that finds nothing wrong and isn't yet due for its hourly
// check is a fast no-op, so the 15-minute schedule itself costs
// nothing extra to keep - only the real probes it gates are budgeted.
ensureCoreJob("websearch.check_searxng_health", "every:15m");
// Step 10: "one check a day" against GitHub's own public release API -
// see lib/updates.ts's own header for the full scope (app only; the
// plan's packages/models/sidecars projection halves are deferred, no
// catalog or per-model version tracking exists yet to check against).
ensureCoreJob("updates.check", "every:1d");
// MINOR-SEARCH-01e-4: blocked-site lists; see lists.sync in lib/scheduler.ts.
ensureCoreJob("lists.sync", "every:1h");
// TOOLS-AUTO-01: see tools.install_planned in lib/scheduler.ts.
ensureCoreJob("tools.install_planned", "every:10m");
// ACTION-UNDO-03: expired change-journal rows are purged once a day; see journal.purge in lib/scheduler.ts.
ensureCoreJob("journal.purge", "every:1d");
ensureCoreJob("diary.daily", "every:1d");
// MAIL-ANALYZE-01 part D: the job does nothing unless the household turned the setting on.
ensureCoreJob("mail.blocklist_refresh", "every:7d");
// Does nothing unless an adult approved a local mail rule.
ensureCoreJob("mail.rules_check", "every:5m");
void reverifyStoredLists().then(() => warmHostIndex()).catch((err) => console.warn("blocked-site list re-check failed:", err));
// HOME-STACK-05: same daily cadence as the app's own check above - the
// job itself is a no-op when engines.stack.url is empty or the
// household hasn't turned stack.updates.enabled on.
ensureCoreJob("stack.updates.maintenance", "every:1d");
ensureCoreJob("stack.self_update_notice", "every:15m");
ensureCoreJob("stack.image_jobs", "every:1m");
// WHISPER-01: makes any missing whisper sample once the recorded engine is installed; quiet when there is nothing to do.
ensureCoreJob("voice.whisper_samples", "every:5m");
// docs/PACKAGES.md's bronze bar: smoke "at install, at every update, and
// on a schedule" (lib/smoke.ts). No install/update flow exists yet
// (session-d step 6 builds the store), so a boot-time pass below stands
// in for "at install" until then; this daily job is the real "on a
// schedule" half.
ensureCoreJob("packages.smoke", "every:1d");
// Step 3: the poll cadence for lib/plugins.ts's runDueWarmJobs(), not a
// per-package interval - every:15m is the finest grain a package's own
// warm.schedule could ever need to be checked against without adding a
// scheduled_jobs row per package (lib/plugins.ts's own comment on why).
ensureCoreJob("packages.warm", "every:15m");
// Step 2: every bundled package's own declared notification types become
// real, dispatchable ones in F's registry before the first turn or
// scheduled job could ever try to trigger() one.
registerAllPackageNotificationTypes();
registerCompanionNotificationResolver();
registerNoticeReadAloud();
// PROJECT-PKGTYPE-01: every bundled `kind: "project"` package's own
// manifest + plan.json becomes a real, registered project type before
// the first turn could ever offer start_project.
registerAllPackageProjectTypes();
// CHAT-RESUME-01: a reply a restart cut off ends as a failed turn (the chat says so plainly), not a "running" row for ever.
try { const { failInterruptedTurns } = await import("@/lib/conversationHistory"); const cut = failInterruptedTurns(); if (cut > 0) console.log(`[boot] ${cut} reply(ies) cut off by the restart ended as failed turns`); } catch { /* the sweep is disposable */ }
// IMGGEN-HOME-01: a picture a restart interrupted either finishes now or ends with an honest line.
try { resumePictureJobs(); } catch (error) { console.error("[boot] picture resume failed:", error instanceof Error ? error.name : "error"); }
// VIDEO-GEN-05: and a clip a restart interrupted.
try { resumeVideoJobs(); } catch (error) { console.error("[boot] video resume failed:", error instanceof Error ? error.name : "error"); }
try { (await import("@/lib/videos/stackEdit")).sweepStaleEditFolders(); } catch { /* maintenance sweep is disposable */ }
try { resumeMusicJobs(); } catch (error) { console.error("[boot] music resume failed:", error instanceof Error ? error.name : "error"); }
void import("@/lib/media/radioRecordings").then((m) => m.resumeRadioRecordings()).catch(() => { /* a recording the restart cut off is retried by its watcher */ });
// Resume eligible long-form productions after app startup marked interrupted films failed.
try { void import("@/lib/longform/runner").then((m) => m.resumeInterruptedProductions()).catch((e) => console.error("[boot] production resume failed:", e instanceof Error ? e.name : "error")); } catch { /* boot continues */ }
// MUSIC-ADDMUSIC-RESTART-01: an Add music mix that was waiting on a song when Home went down.
void import("@/lib/videos/editTool").then((m) => m.resumePendingMixes());
migratePendingAsksThroughGate();
// KS-MODE-01: a stored search.wikipedia_fallback becomes the source-mode override, once.
migrateWikipediaFallbackToSourceMode();
migrateRobotsSwitch();
// CLIP-AUDIENCE-LOCK-01: once, lower the clips the sound-only stamp raised (owner ruling 2026-11-20). Best effort: a failure leaves them adult-only, never more open.
try { backfillSoundOnlyClips(); } catch (error) { console.error(`[clip-audience-lock] the one-time fix did not run (${error instanceof Error ? error.name : "error"})`); }
migrateTierKeysToFeatureIds();
migrateTierSlots();
migrateMediaSettings();
// STACK-MODELS-HOME-01: Home's old model values move to the Stack once (retried until it answers); the pipeline reads the Stack's answer from a cache.
startStackChoiceSync();
// MODES-DEFAULTS-01: the level a feature runs at when nobody says comes from the Stack's feature record; an old household Boost becomes a pin once.
startFeatureLevelSync();
void noticeGuestsWithoutControls().catch((err: unknown) => console.error(`[boot] guest controls notice failed: ${(err as Error).message}`));
void runAllSmokeTests().then(({ ran, failed }) => {
  if (failed > 0) console.error(`[smoke] ${failed}/${ran} bundled package(s) failed their smoke test at boot`);
});
// A crash between VACUUM INTO and encryption (backup.ts) can leave an
// unencrypted snapshot on disk; swept here too, not just at the top of
// every runBackup() call, so a process that crashed mid-backup and then
// restarted cleans up within seconds instead of waiting up to a day for
// the next scheduled run.
cleanupStaleSnapshots();
// The graceful-exit hook first, then start whatever's registered: no
// sidecar is registered by core itself yet (D's SearXNG and C's voice
// programs are the first real registrants, wave-2.md's own contract), so
// this boots an empty registry today - proving the wiring rather than
// waiting for a first caller to also have to remember it.
registerGracefulExit();
registerDenoHostGracefulExit();
// A code review (2026-09-06) found these three fire-and-forget (the
// original comments here promised "before anything real spawns" and "no
// real engine spawn happens before the first request arrives" without
// anything actually enforcing that ordering): Bun starts serving requests
// the instant this module finishes evaluating, which could race a very
// early chat/embed request against the sweep still deciding what to kill,
// or against the hold flag not being set yet. Top-level await blocks this
// module's own evaluation - and so Bun picking up the `export default`
// below - until both finish, which the sub-second-to-low-single-digit-
// second cost of an OS process scan and log query is worth paying once at
// boot for. startAllSidecars() stays fire-and-forget: it's an ongoing
// health-poll loop, not a one-shot check with a real finish line, and
// nothing registers a sidecar yet (D's SearXNG and C's voice programs are
// the first real registrants).
// Fix A2 (docs/dev.md's 2026-09-07 incident note): this runs on every
// `bun --hot` reload too, not just a real process boot - passing embed's
// and tts's own live pids alongside chat's (llmSupervisor.ts's own
// `state.chatBackend`, checked inside sweepOrphanEngineProcesses() itself)
// keeps a reload from SIGKILLing its own still-healthy engines, the
// concrete fix for the incident that respawned qwen3-8b eleven times in
// one evening and killed a reply mid-turn. JOIN-02 (2026-09-13): the
// memory engine (MEM-01's background supervisor) runs the same binary
// from the same engines directory, so without its pid here a reload
// swept the judge's engine mid-extraction.
await sweepOrphanEngineProcesses([]);
await initCrashBootHold();
// KIWIX-SIDECAR-01: registers (installing the pinned binary on first
// boot only) and starts, fire-and-forget like startAllSidecars() below
// (it never throws - a failed install or start is a logged line and a
// Repairs issue, not a boot failure). Called before startAllSidecars()
// so a sidecar registered here is already in the registry by the time
// that pass runs; startSidecar() is idempotent, so the two racing is
// harmless either way.
void startKiwixSidecar();
// STACK-DDGS-01: learn the Stack's DuckDuckGo search service address and health (never throws, never blocks boot).
startDdgsStackSync();
// CODE-STACK-01 H2: Home's coding settings are the Stack's source; send them at start (never throws; the Stack may not be up yet and gets them on the next change).
void pushCodingSettings().catch(() => {});
void syncStackDiskConfig();
void startStackDeclaredFoldersSync(); // STORAGE-DECLARED-02: Home's folders for the Stack Overview (never throws; hourly check retries)
// ROBOT-HOST-01: hosted StackChan Bot apps register here (never throws; one failing host raises its own Repairs item).
void startRobotHosts();
startRobotOfflineWatch();
startRobotStatusSweep();
startTurnTraceSweep();
startCareNotices(); // PERCEPT-37: sensors Home Assistant reports become notices for the adults an admin named.
startHomeKeeperSync(); // HOME-KEEPER-01: what the root keeper saw, on Repairs.
void startAllSidecars();
resumeReferenceJobsOnBoot();
// Warm Home-owned chat when the Stack does not serve it.
for (const role of engineWarmupsForStackRoles()) {
  const warmup = getChatClient;
  void warmup().catch((err: unknown) => console.error(`[boot] ${role} engine warm-up: ${(err as Error).message}`));
}
// Step 5: idle Tier 1 sandbox processes get closed after ten minutes -
// nothing is running yet at boot (every Deno process starts lazily, on
// a package's first real call), so this just arms the sweep.
startIdleSweep();
setInterval(() => {
  runDueJobs(runPlugin, new Date(), {
    "packages.smoke": async () => {
      await runAllSmokeTests();
    },
    "packages.warm": async () => {
      await runDueWarmJobs();
    },
  }).catch((err: Error) => console.error(`[scheduler] runDueJobs failed: ${err.message}`));
}, 60_000);
// Alarms, reminders and timers get their own, faster tick so they go off on time and never wait behind a slow background job.
setInterval(() => {
  runTimeCriticalJobs(runPlugin).catch((err: Error) => console.error(`[scheduler] runTimeCriticalJobs failed: ${err.message}`));
}, 10_000);
// engineStats.ts's ring buffer, same 60s cadence as the job poll above -
// "how busy the machine has been" (Jesse, 2026-09-04) doesn't need finer
// granularity than that to show a real trend.
setInterval(() => void sampleEngineStats(), 60_000);
// ROBUST-01: the Stack restarts engines that stop; this tells the admins once and counts it for the Status page.
startStackSelfHealWatch();
startPodcastWatchSync();
startBrowserNeedsYouSync();
startCanary();
const statusSampleInterval = setInterval(() => void recordStatusSample(), 30_000);
statusSampleInterval.unref();
const internetProbeSample = async () => {
  try {
    const state = await runConfiguredInternetProbe();
    if (state) await recordStatusSample(new Date(), state);
  } catch (error) {
    console.error(`[status-history] internet probe failed: ${(error as Error).message}`);
  }
};
void internetProbeSample();
const internetProbeInterval = setInterval(() => void internetProbeSample(), 60_000);
internetProbeInterval.unref();
const statusPruneInterval = setInterval(() => pruneStatusEvents(), 6 * 60 * 60_000);
statusPruneInterval.unref();
const closedPushPruneInterval = setInterval(() => { try { pruneClosedPushDevices(); } catch { /* device cleanup is disposable */ } }, 6 * 60 * 60_000);
closedPushPruneInterval.unref();
// lib/householdCa.ts's own "rotation as a Repairs item" - once a day is
// plenty for a 30-day warning window; the job itself is idempotent and
// cheap (a single file read and a date comparison) when nothing's close
// to expiring, which is every day but the last 30 of a year.
ensureCoreJob("householdCa.check_leaf_expiry", "every:1d");
ensureCoreJob("tailscale.renew_certificate", "every:30d");
syncTailscaleRenewalSetting();
// Daily guest expiry and a compatibility no-op for retired birthday jobs.
ensureCoreJob("people.disable_expired_guests", "every:1d");
ensureCoreJob("people.apply_age_band_changes", "every:1d");
ensureCoreJob("sessions.prune_expired", "every:1d");
// CHAT-TITLE-02: repair pass for chats found with no title or only a provisional one (small cap, backs off while the engine is down).
startConversationTitleSweep();
// MEDIA-LIB-01: the media library's scan intervals (one per root).
startMediaScanner();
setProfileSource(() => profileSourceFromSettings(getHouseholdSettingValue));
startStackHardwareRefresh();
startCodingRuntime();
wireQueuePolicy();
setQuietConfigSource(() => {
  const number = (key: string, fallback: number) => { const value = getHouseholdSettingValue(key); return typeof value === "number" && Number.isFinite(value) ? value : fallback; };
  return { quietSeconds: number("resources.quiet_seconds", 60), cooldownSeconds: number("resources.cooldown_seconds", 300),
    quietMaxWaitSeconds: getHouseholdSettingValue("resources.quiet_timeout") === "keep_waiting" ? "never" : number("resources.quiet_max_wait", 600) };
});
startTrashSweeper();
// SRC-ICON-01: the source favicon cache's own daily sweep -
// lib/scheduler.ts's own CORE_JOBS entry, lib/favicons.ts for the
// expiry and size-cap mechanics.
ensureCoreJob("favicons.sweep", "every:1d");
ensureCoreJob("answer_images.sweep", "every:1d");
ensureCoreJob("watch.check", "every:1h");
ensureCoreJob("personal_watch.check", "every:1h");
if (!isWorkbench()) startInboundLoop();
// KS-07: the search fetch cache (lib/retrieval/fetchCache.ts), same daily cadence.
ensureCoreJob("fetch_cache.sweep", "every:1d");
// DATA-LIFE-02: remove package-cache entries past their stale window daily.
ensureCoreJob("package_cache.sweep", "every:1d");

// A code review (2026-09-06) found the "Renew now" Repairs fix silently
// broken across a restart: registerRenewFixHandler() was only ever
// called lazily from inside ensureHouseholdLeaf()/checkLeafExpiry(),
// neither of which the boot path calls (hasHouseholdLeaf() just below is
// a pure existence check). A leaf_expiring/leaf_stale issue raised in a
// PREVIOUS process run survives in the issues table across a restart, so
// its fix handler needs to exist from the moment this process can serve
// a fixIssue() call, not from whenever the daily job or a setup page hit
// happens to trigger it. Registering it unconditionally here, every
// boot, costs nothing (Map.set on the same key is a no-op re-add) and
// closes that gap.
registerRenewFixHandler();
setInstalledBasesProvider(installedBasesNow);
void import("@/lib/loras/legacyDropRun").then((m) => m.startLegacyLoraDrop()); // STACK-LORAS-01 slice 6: archive then drop the old LoRA tables, only when the Stack lists every id

// TLS is enabled only when this install already has its own household
// leaf. Before the first mint, HTTP serves all interfaces. After a mint,
// the same configured port has loopback-only HTTP and HTTPS listeners on
// detected non-loopback addresses.
const initialTls = hasHouseholdLeaf() ? getHouseholdLeafForServer() : null;
const networkExposure = configuredLanExposure();

checkStackUrlAtBoot(); // RELIABILITY-PREVENT-05: warns (never stops the hub) when a dev Home points at the live Stack
let listeners = startHomeListeners({
  port: configuredPort,
  fetch: app.fetch,
  websocket,
  exposure: networkExposure,
  ...(initialTls ? { tls: { certPem: initialTls.cert, keyPem: initialTls.key } } : {}),
});

instanceLock.setPort(listeners.port);
configureSandboxListener(app.fetch as never); // Code sandboxes reach /code/v1 here, on the sandbox bridge only (lib/codingSandboxListener.ts)
let servingTls = initialTls !== null;
function printStartupUrls(): void {
  for (const url of startupUrls(listeners.port, servingTls)) {
    console.log(`Home URL: ${url}`);
  }
  console.log("Home server ready.");
}
// The local source launcher asks for current addresses without restarting.
if (process.platform !== "win32") process.on("SIGUSR1", printStartupUrls);
printStartupUrls();

// DATA-LOCATION-02c step 8: the first boot on folders a move switched proves
// them (database check, one secret, one print, the CA key, sign-in, one file
// per moved irreplaceable class) and only then marks the move healthy. A
// failed proof ends this boot; after two the boot guard moves back.
void proveMoveAtBoot({ port: listeners.port }).then((proof) => {
  if (!proof || proof.ok) return;
  console.error(`[move] MaiPai could not prove the moved data on this start (${proof.failures.join("; ")}); starting again.`);
  void shutdownEngines().finally(() => process.exit(MOVE_EXIT_CODE));
}, (err: unknown) => console.error("[move] the moved data could not be checked:", err));
void reportMoveOutcome().catch((err: unknown) => console.warn("could not report the data move:", err));

// mDNS advertisement (lib/mdns.ts): best-effort, never blocks boot - a
// household on a network that filters multicast just doesn't get
// auto-discovery, the same "never a false alarm, never a hard failure"
// posture this step's other guards already take.
void advertiseMdns({ port: listeners.port, tls: initialTls !== null, enabled: networkExposure === "lan" });
startDiscoveryTimer();

// A first mint or renewal rebinds the listener group in place. A failure
// is reported as a Repairs issue rather than escaping the unauthenticated
// setup route.
attachHouseholdTlsRebind({
  initial: listeners,
  fetch: app.fetch,
  websocket,
  networkAddresses: detectLanIps,
  tailscaleTls: () => {
    const leaf = getTailscaleLeafForServer();
    return leaf ? { ...leaf, name: leaf.name } : null;
  },
  exposure: networkExposure,
  onBound: (next) => {
    listeners = next;
    servingTls = true;
    printStartupUrls();
    void advertiseMdns({ port: next.port, tls: true, enabled: networkExposure === "lan" });
  },
  onFailure: (err) => {
    const message = (err as Error).message;
    console.error(`[index] TLS rebind after leaf renewal failed after retries, the hub has no listener: ${message}`);
    void raiseIssue({
      source: "householdCa",
      key: "tls_rebind_failed",
      severity: "error",
      title: "The hub's web server failed to restart after renewing its certificate",
      detail: message,
    });
  },
});

// The Wyoming satellite server (session-c-brain-and-voice.md step 8): a
// separate TCP listener, not routed through Bun.serve()/Hono at all -
// Wyoming is a raw newline-delimited-JSON protocol on its own socket,
// nothing like HTTP. No env-var convention exists yet for this hub's own
// port choice (Wyoming itself doesn't mandate one; each real ecosystem
// service - faster-whisper, piper, openwakeword - picks its own and gets
// found by IP:port, mDNS, or manual config in Home Assistant), so
// MAIPAI_WYOMING_PORT is this hub's own, defaulting to 10700 rather than
// colliding with any of those well-known ones. Started unconditionally
// at boot, same as the main HTTP server - lib/wyomingServer.ts's own
// authentication gate (not "don't listen at all") is what keeps this
// safe to have running by default, matching the plan's own "never open
// on the LAN as admin" requirement.
// A genuine bind failure (a stale process, a second hub instance, or
// anything else really holding this port - wyomingServer.ts's own
// `bun --hot` self-conflict case never reaches this catch, it returns a
// handle instead of throwing) is raised as a Repairs issue rather than
// taking the whole boot down with it, the same COR-3 pattern the TLS
// rebind above uses: Wyoming is a secondary protocol for satellite
// devices, not something a chat/embed/HTTP-serving hub should die over.
let wyomingServer: ReturnType<typeof startWyomingServer> | null = null;
let screenshotPortBlocker: import("bun").TCPSocketListener<undefined> | undefined;
const wyomingPortSetting = process.env.MAIPAI_WYOMING_PORT ?? "10700";
if (wyomingPortSetting === "off") {
  console.log("Wyoming satellite server off (MAIPAI_WYOMING_PORT=off)");
} else try {
  const configuredWyomingPort = Number(wyomingPortSetting);
  const wyomingHostname = networkExposure === "loopback" ? "127.0.0.1" : "0.0.0.0";
  if (process.env.MAIPAI_SCREENSHOT_TEST_WYOMING_BIND_FAILURE === "1") {
    screenshotPortBlocker = Bun.listen({ hostname: wyomingHostname, port: configuredWyomingPort, socket: { data() {}, open() {} } });
    console.error("[index] screenshot fixture requested Wyoming bind failure");
  }
  wyomingServer = startWyomingServer(screenshotPortBlocker?.port ?? configuredWyomingPort, { hostname: wyomingHostname });
  console.log(`MaiPai Home Wyoming satellite server listening on tcp://${wyomingHostname}:${wyomingServer.port}`);
} catch (err) {
  screenshotPortBlocker?.stop(true);
  const message = (err as Error).message;
  console.error(`[index] Wyoming satellite server failed to start, satellite devices (Home Assistant, a voice puck) won't be reachable: ${message}`);
  void raiseIssue({
    source: "wyomingServer",
    key: "bind_failed",
    severity: "error",
    title: "The Wyoming satellite server failed to start",
    detail: message,
  });
}
process.on("exit", () => wyomingServer?.stop());
const exitGracefully = async (): Promise<void> => {
  notesWatcherClosed = true;
  transcriptMoveJob.close();
  notesWatcher?.close();
  stopSandboxListener();
  wyomingServer?.stop();
  stopConfiguredEngineLink();
  await shutdownEngines();
  process.exit(0);
};
process.on("SIGINT", () => void exitGracefully());
process.on("SIGTERM", () => void exitGracefully());
