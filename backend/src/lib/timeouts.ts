/** Bounds ordinary Stack requests, including model calls. */
export const STACK_REQUEST_TIMEOUT_MS = 30_000;
/** Bounds converted speech generation. */
export const CONVERTED_SPEECH_TIMEOUT_MS = 120_000;
/** Bounds Stack coding requests that may take longer than ordinary calls. */
export const STACK_CODING_TIMEOUT_MS = 180_000;
/** Bounds Stack job requests. */
export const STACK_JOB_TIMEOUT_MS = 150_000;
/** Bounds Stack health priming requests. */
export const STACK_PRIME_TIMEOUT_MS = 5_000;
/** Bounds browser relay requests made by the turn tool. */
export const BROWSER_RELAY_TIMEOUT_MS = 20_000;
/** Bounds one page note model call. */
export const PAGE_NOTE_CALL_TIMEOUT_MS = 12_000;
/** Bounds a turn's entity library lookup. */
export const TURN_ENTITY_LOOKUP_TIMEOUT_MS = 4_000;
/** Bounds a source segment download from Stack. */
export const SEGMENT_SOURCE_TIMEOUT_MS = 120_000;
/** Bounds one Stack health probe. */
export const STACK_HEALTH_PROBE_TIMEOUT_MS = 3_000;
/** Bounds ordinary Stack HTTP helper requests. */
export const STACK_HTTP_TIMEOUT_MS = 15_000;
/** Bounds the readiness check wait and the structured-output proof together: one total, not one each (OPS-09). */
export const ENGINE_READY_BUDGET_MS = 60_000;

/**
 * OPS-12: one table of the main timeouts, in milliseconds. Each value is the
 * same number the call site used before it moved here; the comment says what
 * the value bounds and where it is read. Add a new timeout here, not as a
 * literal at the call site.
 *
 * The order of the parts of a turn prompt (the cacheable prefix first) is PROMPT_PART_ORDER in turnMachine/messages.ts.
 *
 * The older named exports above stay as they were and are listed here too.
 *
 * Not yet moved (literals still at their sites;
 *  - named constants in the turn path that hold a number and are read by a timer: stack/link.ts LINK_* windows, turnMachine/pageNotes.ts
 *    NOTES_* waits, turnMachine/research.ts DEEP_* and EVIDENCE_FLOOR_NOTES_WAIT_MS, turnMachine/researchPipeline.ts PLAN_DEADLINE_MS,
 *    turnMachine/entityPin.ts PIN_BUDGET_MS, turnMachine/deepCheck.ts INTERIM_NOTES_WAIT_MS, turnMachine/nodes/model.ts SEARCH_ASSIST_*,
 *    ANALYSIS_GRACE_MS and ENGINE_HEAL_*, sttSession.ts REPLY_PAUSE_WINDOW_MS, packageHost.ts RESEARCH_SEARCH_WAIT_MS and RETRY_DELAY_MS
 *    (the guard test ops-12-timeout-guard.test.ts catches a bare number in a timer call, not a named constant) a value derived from a
 * setting is left where its setting is read):
 *  - lib/voiceShift.ts ffmpeg conversion (120_000)
 *  - lib/smoke.ts deno test run (60_000)
 *  - lib/dirtyBoot.ts boot-time command (8_000), BOOT_MATCH_WINDOW_MS
 *  - lib/sidecars.ts health probes (300, 3_000), systemctl calls (5_000), STALL_CHECK_MS
 *  - lib/stackAdminLink.ts and setup/checks/checks.ts health probes (1_500, 1_000)
 *  - lib/moveControl.ts locale probe (5_000)
 *  - lib/hearStack.ts audio-events call (5_000), lib/codeReady.ts sandbox call (5_000)
 *  - lib/imageUpload.ts sips conversions (20_000), lib/picturedRegions.ts (20_000)
 *  - lib/voiceToneHeard.ts (deadline passed in by the caller)
 *  - lib/turnActivity.ts, lib/familyActivity.ts, lib/careNotices.ts windows
 *  - lib/memoryJudge.ts MAX_JUDGE_BATCH_MS (300_000)
 *  - per-model turn_budget deadlines_ms read from the model catalog (derived from the record)
 *  - the completion timeoutMs options passed by callers of completeBackground
 *  - cache and retention TTLs (not request timeouts)
 */
export const TIMEOUTS = Object.freeze({
  /** Ordinary Stack requests, including model calls (the named constant above). */
  stackOrdinaryRequestMs: STACK_REQUEST_TIMEOUT_MS,
  /** Stack coding requests (the named constant above). */
  stackCodingMs: STACK_CODING_TIMEOUT_MS,
  /** Stack job requests (the named constant above). */
  stackJobMs: STACK_JOB_TIMEOUT_MS,
  /** One Stack health probe (the named constant above). */
  stackHealthProbeMs: STACK_HEALTH_PROBE_TIMEOUT_MS,
  /** Browser relay requests made by the turn tool (the named constant above). */
  browserRelayMs: BROWSER_RELAY_TIMEOUT_MS,
  /** Engine stream watchdog: no first token by then fails the generation. Used by turnMachine/budget.ts (default for a model whose record names none). */
  engineFirstTokenMs: 90_000,
  /** Engine stream watchdog: silence this long after the first token fails the generation. turnMachine/budget.ts. */
  engineStallMs: 20_000,
  /** A model that reasons on every turn gets at least this much for its model step when a minor is speaking. turnMachine/budget.ts. */
  minorAlwaysThinkingModelMs: 60_000,
  /** The same case's whole-turn ceiling. turnMachine/budget.ts. */
  minorAlwaysThinkingTotalMs: 90_000,
  /** Model step deadline of the fallback budget (a model with no catalog record). turnMachine/budget.ts. */
  fallbackBudgetModelMs: 20_000,
  /** Tool step deadline of the fallback budget. turnMachine/budget.ts. */
  fallbackBudgetToolMs: 10_000,
  /** Whole-turn deadline of the fallback budget (engine total). turnMachine/budget.ts. */
  fallbackBudgetTotalMs: 45_000,
  /** One request to the Stack when the caller names no limit. stack/client.ts. */
  stackRequestMs: 120_000,
  /** How long a refused Stack call is remembered before the engine is tried again. stackEngine.ts. */
  stackRefusalTtlMs: 30_000,
  /** Connecting to the web search service. webSearchBudget.ts. */
  searchConnectMs: 3_000,
  /** One web search attempt. webSearchBudget.ts. */
  searchAttemptMs: 5_000,
  /** Tool deadline for an adult's written-surface web search round. webSearchBudget.ts. */
  adultWrittenSearchToolMs: 15_000,
  /** Wait for the Stack install step to write its first status before the start counts as failed. stackInstall.ts. */
  stackInstallStartGraceMs: 90_000,
  /** The sudo systemctl call that starts the Stack install unit. stackInstall.ts. */
  stackInstallStartCommandMs: 20_000,
  /** A chat engine start with no progress for this long is shown as stalled. sidecars.ts. */
  engineStartStallMs: 120_000,
  /** A model download with no bytes for this long is abandoned. modelDownload.ts. */
  modelDownloadIdleMs: 90_000,
  /** The local document parser, per file. documentExtraction.ts. */
  documentParserMs: 15_000,
  /** One call to the code host when opening a pull request. codingPullRequest.ts. */
  codingPullRequestMs: 20_000,
  /** One read of a pull request's checks from the code host. codingChecks.ts. */
  codingChecksMs: 15_000,
  /** One push notification call. barkChannel.ts. */
  pushNotifyMs: 5_000,
  /** Fetching one site icon. favicons.ts. */
  faviconFetchMs: 10_000,
  /** A robot self test run. robotSelfTestRuns.ts. */
  robotSelfTestMs: 15_000,
  /** A chat stream that sends nothing for this long counts as stalled (llm.ts; tests may lower it). */
  streamIdleMs: 120_000,
  /** How long the model step waits for the backbone call to finish before going on without it. turnMachine/nodes/model.ts. */
  backboneWaitMs: 4_000,
  /** How long the tool step waits for the leading image search before the reply starts without it. turnMachine/nodes/tool.ts. */
  showImagesLeadWaitMs: 600,
  /** The one retry after an empty model answer may take this long. turnMachine/nodes/tool.ts. */
  emptyRetryMaxMs: 10_000,
  /** The re-ask that makes the model show pictures may take this long. turnMachine/nodes/model.ts. */
  showImagesReaskMs: 8_000,
  /** Fetching one result page for the web search. packageHost.ts. */
  searxngPageMs: 10_000,
  /** One call to the home automation service. packageHost.ts. */
  homeAssistantMs: 5_000,
  /** One ordinary package fetch when the caller names no limit. packageHost.ts. */
  packageFetchMs: 10_000,
  /** One call to the hosted search fallback. hostedSearch.ts. */
  hostedSearchMs: 8_000,
  /** The claim coverage judge, when the caller names no deadline. turnMachine/nodes/answer.ts. */
  claimCoverageMs: 10_000,
  /** One sound-event classification call to the Stack. hearStack.ts. */
  audioEventsMs: 5_000,
  /** Step of the wait for Home's own Wikipedia pace to free a slot (the wait is capped at four seconds). packageHost.ts. */
  wikipediaPaceStepMs: 250,
  /** Step of the wait for a research run's next search slot. packageHost.ts. */
  researchSearchPaceStepMs: 500,
  /** Step of the wait for a spoken turn to be stored before its recording starts. speechJobs.ts. */
  speechTurnPollMs: 250,
  /** The end-of-speech check may take this long before the silence rule decides alone. sttSession.ts. */
  endpointerAskMs: 250,
  /** Delay before the end-of-speech silence check runs after audio arrives. sttSession.ts. */
  endpointCheckDelayMs: 10,
  /** The recovery writer starts this long after the turn's main call so the main call keeps first claim on the engine. turnMachine/nodes/model.ts. */
  recoveryWriterHeadStartMs: 40,
});

