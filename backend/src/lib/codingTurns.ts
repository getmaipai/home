// CODE-TIER-03 and CODE-AGENT-01 (first slice): a turn of a Code session is a household job (docs/design/code-session-tiers-2026-11-21.md 3.3 and 3.4).
// A turn is one run of the agent, from the person's message until it stops. Each turn enters lib/jobs/householdQueue.ts with category `coding`; the two
// session caps are admission reasons there (no second waiting list); `clampTier` runs on every turn and corrects the stored tier (Boost and Max only where the Stack lists them).
// The agent and the sandbox are interfaces: the real Pi bridge and the Stack's /stack/v1/sandboxes come later and plug in through
// `setCodingRuntime`. Rule 6a: a queue job and every log line here carry ids, counts and reason codes only. The message text stays in this
// process for the agent and is never put in a job, a log or an error.
import { hasHiddenChars } from "@/lib/hiddenChars";
import { testRunOf } from "@/lib/codingSpoken";
import { join } from "node:path";
import { releaseAskForSendNow } from "@/lib/codingLocalTurnSendNow";
import { agentInTerminal, AGENT_IN_TERMINAL } from "@/lib/codingDriver";
import { codingWorkspace } from "@/lib/codingShare";
import { helperCapRefusal, isOutsideWorker, HELPER_DEPTH_LINE, outsideHelperCard, outsideHelperRefusal, reportChildResult, spawnChild } from "@/lib/codingChildren";
import { childResultNote } from "@/lib/codingChildLinks";
import { HELPER_TOOL, stopLocalChildren } from "@/lib/codingLocalChildren";
import { and, asc, eq, isNull } from "drizzle-orm";
import { db } from "@/db";
import { codingQueuedMessages, codingSessions, people } from "@/db/schema";
import { randomSuffix } from "@/lib/id";
import { getHouseholdSettingValue, getPersonSettingValue, onHouseholdSettingWrite } from "@/lib/settings";
import { appendLogLine } from "@/lib/log";
import { isOutsideAgentAudience } from "@/lib/audience";
import { outsideCredentialReady, outsidePolicyRefusal, outsideSetupLine } from "@/lib/codingOutside";
import { workerOutLine } from "@/lib/codingWorkerOut";
import { outsidePolicyFor } from "@/lib/codingOutsideAdmin";
import { recordOutsideSend } from "@/lib/codingOutsideAudit";
import { waitLine, type WaitKind } from "@/lib/codingWaitLine";
import { refreshHouseholdQueue, registerStandingQueueProvider, releaseHouseholdQueue, type QueueJob } from "@/lib/jobs/householdQueue";
import type { Tier } from "@/lib/tiers";
import { revokeAllSessionKeys, revokeSessionKeys } from "@/lib/apiKeys";
import { addCheckpoint, CodingSessionError, codingSessionRefusal, correctStoredTier, getSessionRow, markSessionDeleted, requireCodingAccess, updateSession } from "@/lib/codingSessions";
import { createTurnHost, denyAllPending, denyPendingFor, hasPendingAsk, startTaint, type CodingHost, type CodingStreamEvent } from "@/lib/codingBridge";
import { dueSessions, liveSessionIds, quietWatch, raceAfterAbort, sessionActive, sessionReleased, sessionWentLive, SESSION_SWEEP_MS, StopGraceExpired, toolQuietMs, turnQuietMs, watchNow, type WatchStop } from "@/lib/codingWatchdog";
import { noticeSessionBlocked, noticeSessionFailed, noticeSessionLimitStop } from "@/lib/codingFailedNotice";
import { computerOfEnvironment } from "@/lib/codingComputers";
import { sandboxListenerFailure } from "@/lib/codingSandboxListener";
import { trigger } from "@/lib/notifications";
import { readChangeSummary } from "@/lib/codingChanges";
import { bindCheckpointSeam, holdForRestore, isGitCheckpoint, isRestoring, previewRestore, RESTORE_RUNNING_LINE, recordTurnCheckpoint, restoreCheckpoint } from "@/lib/codingCheckpoints";
import { revertInstallArtifacts } from "@/lib/codingAgentDefaults";
import { computerPreview, computerUndo } from "@/lib/codingComputerHistory";
import { runProjectTests, type TestRun } from "@/lib/codingTestStamp";
import { branchNameFor, commitMessageFor, nextAction } from "@/lib/codingUnattended";
import type { ExecChunk } from "@/lib/codingSandbox";
import { noteGoal } from "@/lib/codingGoal";
import { appendCodingMessage, hasUnansweredQuestion, replaceCodingMessageParts } from "@/lib/codingTranscript";
import { agentVisibleLine, agentVisibleThread, isCompanionPart } from "@/lib/codingBoundary";
import { compactionContextOf, readCodingTranscriptForTurn } from "@/lib/codingTurnTranscript";
import { readLastErrorStopFromParts, readLastUserTextFromParts, readQuestionPartsFromParts } from "@/lib/codingReadFromParts";
import { recordCodingEvent } from "@/lib/codingEvents";
import type { PersonRow } from "@/types";
import { attachmentPart, fileNoteFor, takesBlocks, type PreparedAttachment } from "@/lib/codingAttachments";
import { forgetAttachments, loadAttachments, saveAttachments } from "@/lib/codingAttachmentStore";
import { measureFirstClosing } from "@/lib/codingInstructions";
import { appendSessionLedger } from "@/lib/codingSessions";
import { parseLedgerLines, resolveFixOrdinal } from "@/lib/codingLedger";
import { promptFor } from "@/lib/codingNativeCommands";
import { runWithIdleWatch } from "@/lib/codingLocalWatch";
import { queueLocalCompaction } from "@/lib/codingLocalCompact";
import { recordTurnUsage } from "@/lib/codingLocalUsage";
import { assertLeftoverEnded, destroyOrOwe, owesEnd } from "@/lib/codingLocalOrphan";

/** What the agent bridge returns for a finished turn. `modelId` is provenance from the Stack's reply (never chosen or branched on). */
export interface CodingTurnResult { modelId?: string; finalMessage?: string; usage?: { input_tokens: number; output_tokens: number }; /** The project tests, when the agent already ran them after its last edit. */ tests?: TestRun }
/** PREP-52: a coding Boost or Max is the one loaded engine thinking longer, so to the household queue it is an ordinary job: no heavy slot, no drain. */
const CODING_QUEUE_TIER: Tier = "standard";

/** The agent bridge (CODE-AGENT-01, later: Pi events to message parts). It runs at the tier it is given; Home maps no tier to a model. */
export interface CodingAgent {
  /** A plain sentence when the agent cannot run now (no gateway key, no driver), else null. Checked before a turn is queued, so nothing starts that cannot finish. */
  ready?(sessionId?: string): string | null;
  /** `host` is how the agent reports events and asks to act (lib/codingBridge.ts); an agent that needs nothing from it may ignore it. */
  runTurn(input: { sessionId: string; turnId: string; tier: Tier; message: string; /** P2-G11: pictures and files that follow the text as prompt blocks (outside agents only). */ attachments?: PreparedAttachment[]; signal: AbortSignal; host: CodingHost }): Promise<CodingTurnResult>;
  compact?(input: { sessionId: string; thread: string; signal: AbortSignal }): Promise<string>;
}
/** The sandbox the agent works in (CODE-SANDBOX-01: the Stack's /stack/v1/sandboxes, pinned). Only the seam exists now. */
export interface CodingSandbox {
  start(input: { sessionId: string; environmentId: string }): Promise<void>;
  stop(sessionId: string): Promise<void>;
  destroy(sessionId: string): Promise<void>;
  /** CODE-BRAKE-01: Undo on a receipt restores the checkpoint the action started from (the checkpoint store is a later slice). */
  restoreCheckpoint?(input: { sessionId: string; checkpointId: string }): Promise<void>;
  /** CODE-AGENT-01: a snapshot of the workspace, taken before each turn so Undo has something to go back to. */
  snapshot?(input: { sessionId: string; label: string }): Promise<{ id: string; files: number }>;
  /** The files going back to a snapshot would change; null when this engine cannot say. Nothing is touched. */
  previewCheckpoint?(input: { sessionId: string; checkpointId: string }): Promise<{ files: string[]; count: number } | null>;
  /** Removes every snapshot the engine holds for a session that is being erased for good. */
  deleteSnapshots?(sessionId: string): Promise<void>;
}
/** The sandbox's door to the coding gateway (lib/codingSandboxListener.ts): `ensure` binds it and says whether it is up; `release` lets it go when no turn runs. */
export interface CodingGatewayDoor { ensure(): Promise<boolean>; release(): void }
/** `agent` is worker `local` and `computerAgent` is the paired-computer agent; `agents` adds more by worker id. All of them land in the registry below. */
export interface CodingRuntime { agent: CodingAgent; sandbox: CodingSandbox; gateway?: CodingGatewayDoor; computerAgent?: CodingAgent; agents?: Record<string, CodingAgent> }
/** A session on a paired computer has no hub sandbox: its helper starts, confines and stops the work there. */
const NO_HUB_SANDBOX: CodingSandbox = { start: async () => undefined, stop: async () => undefined, destroy: async () => undefined };
/** P2-T3: the agent registry, a map keyed by worker id (`local`, `claude-code`, `codex`, `claude-api`, plus `computer` for a paired computer). */
const agentRegistry = new Map<string, CodingAgent>();
export function registerCodingAgent(id: string, agent: CodingAgent): void { agentRegistry.set(id, agent); }
export function getCodingAgent(id: string): CodingAgent | undefined { return agentRegistry.get(id); }
export function listCodingAgents(): string[] { return [...agentRegistry.keys()]; }
/** The workers this person can pick right now (the picker's list): the local coder always, an outside worker only when its agent is registered and the person has set up their own account for it. Claude API stays absent until its agent is registered. */
export function workersAvailableFor(personId: string): CodingWorker[] {
  const outside = (["claude-code", "codex", "claude-api"] as const).filter((w) => agentRegistry.has(w) && !outsidePolicyRefusal(personId, w) && outsideCredentialReady(personId, w));
  return ["local", ...outside];
}
const noAgent = (reason: string): CodingAgent => ({ ready: () => reason, runTurn: async () => { throw new CodingTurnError("agent_config"); } });
/** The agent and sandbox for a session: a paired computer uses the `computer` agent with no hub sandbox, anything else its worker's agent (absent means local). */
const runtimeFor = (rt: CodingRuntime, session: { environmentId?: string; worker?: string | null } | string | undefined): CodingRuntime => {
  const environmentId = typeof session === "string" ? session : session?.environmentId ?? "";
  const worker = typeof session === "object" ? session?.worker ?? "local" : "local";
  if (computerOfEnvironment(environmentId)) return { agent: agentRegistry.get("computer") ?? noAgent("Coding on another computer is not available on this home yet."), sandbox: NO_HUB_SANDBOX };
  const agent = agentRegistry.get(worker) ?? noAgent("This coding agent is not installed on this home yet. Ask an admin to install the coding component with the Stack, then try again.");
  return { ...rt, agent };
};
/** A turn failure with a reason code the log and the app can tell apart. */
export class CodingTurnError extends Error {
  constructor(readonly reason: "gateway_unreachable" | "gateway_port_in_use" | "agent_exit" | "model_refused" | "model_failed" | "computer_offline" | "folder_not_allowed" | "sandbox_missing" | "sandbox_leaks" | "stopped" | "update_pending" | "agent_unverified" | "no_access" | "over_ceiling" | "hub_data_refused" | "agent_config" | "outside_quota" | "outside_version" | "outside_network" | "outside_login" | "api_key_refused" | "api_limit") { super(reason); this.name = "CodingTurnError"; }
}

/** Where a turn's work runs: `local` uses the home's models and the local queue; `external` is an outside agent on its own lane. */
export type RunsOn = "local" | "external";
export type CodingWorker = "local" | "claude-code" | "codex" | "claude-api";
/** The agent registry sets a turn's lane from its worker. */
export function runsOnForWorker(worker: CodingWorker): RunsOn { return worker === "local" ? "local" : "external"; }

let runtime: CodingRuntime | null = null;
/** Wires the agent and the sandbox. Until the real ones exist nothing calls this outside tests, so no turn can start in production. */
export function setCodingRuntime(next: CodingRuntime | null): void {
  runtime = next; agentRegistry.clear(); bindCheckpointSeam(next?.sandbox ?? null, activeTurnOf, deleteCodingSession);
  if (!next) return;
  agentRegistry.set("local", next.agent);
  if (next.computerAgent) agentRegistry.set("computer", next.computerAgent);
  for (const [id, agent] of Object.entries(next.agents ?? {})) agentRegistry.set(id, agent);
}

type TurnState = "queued" | "running" | "done" | "failed" | "cancelled";
/** Why a queued turn waits, as the queue's own reason codes: the two caps (`coding.*`). */
type WaitReason = "coding.max_sessions" | "coding.person.max_sessions" | "coding.max_external_sessions" | "coding.person.max_external_sessions";
interface Turn {
  id: string; sessionId: string; personId: string; message: string;
  /** What helpers reported since the person's last message, read once by this turn (lib/codingChildLinks.ts childResultNote). */
  helperNote?: string | null;
  /** P2-G11: what the person attached; held in memory with the turn, never stored with the picture bytes. */
  attachments?: PreparedAttachment[];
  tier: Tier; state: TurnState; createdAt: number;
  /** P2-T4: `external` turns (Claude Code, Codex, Claude API) run on their own lane: no model tier, never a local hold, their own cap. */
  runsOn: RunsOn;
  capReason: WaitReason | null;
  queueReason: QueueJob["riseReason"]; position: number | null;
  /** TIER-LEASE-02: when the turn went running; the queue reads the time left from it. */
  startedAt: number | null;
  /** TIER-LEASE-03: Pause was asked while the turn runs; it takes effect at the turn boundary, never mid-turn. */
  pauseAfter: boolean;
  /** W2-F: Send now was asked while the turn runs; it stops at the next completed tool event, then the promoted message runs next. */
  sendNowPending: boolean;
  /** The person pressed Stop: the waiting messages stay for the next send. */
  keepQueue?: boolean;
  /** W2-F: when set, a cancelled turn still hands its session to the front of the message queue instead of clearing it. */
  advanceOnCancel: boolean;
  stopReason: "user" | "wall_clock" | "denied" | WatchStop | null; abort: AbortController; done: Promise<void>; finish: () => void;
}
const turns = new Map<string, Turn>();
const collectedAssistantText = new Map<string, string[]>();
const unattendedBranches = new Set<string>();
const newTurnId = () => `ctrn-${randomSuffix(10)}`;

/** The wall-clock budget for one message (design 3.4): 30 minutes unless the person's own `coding.person.message_minutes` is lower or set; then the agent stops with a stopped-run. */
export const DEFAULT_MESSAGE_MINUTES = 30;
let budgetOverrideMs: number | null = null;
export function __setBudgetMsForTests(ms: number | null): void { budgetOverrideMs = ms; }
export function messageBudgetMs(person: PersonRow): number { return budgetMs(person); }
function budgetMs(person: PersonRow): number { return budgetOverrideMs ?? (positive(getPersonSettingValue(person, "coding.person.message_minutes")) ?? DEFAULT_MESSAGE_MINUTES) * 60_000; }

const log = (event: string, turn: Pick<Turn, "id" | "sessionId" | "personId">, extra = "") => appendLogLine(`coding ${event} turn=${turn.id} session=${turn.sessionId} person=${turn.personId}${extra ? ` ${extra}` : ""}`);
const ownerOf = (personId: string): PersonRow | undefined => db.select().from(people).where(eq(people.id, personId)).get() as PersonRow | undefined;
const positive = (value: unknown): number | null => (typeof value === "number" && Number.isFinite(value) && value >= 1 ? Math.floor(value) : null);

/** The household cap on Code sessions working at once. `coding.max_sessions` is not in the settings registry yet (owed to the spec), so an unset value reads as 2: the conservative choice. */
export const DEFAULT_MAX_SESSIONS = 2;
let capOverride: number | null = null;
export function __setSessionCapForTests(n: number | null): void { capOverride = n; }
export function householdSessionCap(): number { return capOverride ?? positive(getHouseholdSettingValue("coding.max_sessions")) ?? DEFAULT_MAX_SESSIONS; }
/** A person's cap follows the home cap unless their own number is lower; the home cap always wins. */
export function personSessionCap(person: PersonRow): number { return Math.min(householdSessionCap(), positive(getPersonSettingValue(person, "coding.person.max_sessions")) ?? Infinity); }

/** The cap on outside-agent sessions working at once (`coding.max_external_sessions`, 4 unless set). Separate from the local cap. */
export const DEFAULT_MAX_EXTERNAL_SESSIONS = 4;
let externalCapOverride: number | null = null;
export function __setExternalCapForTests(n: number | null): void { externalCapOverride = n; }
export function externalSessionCap(): number { return externalCapOverride ?? positive(getHouseholdSettingValue("coding.max_external_sessions")) ?? DEFAULT_MAX_EXTERNAL_SESSIONS; }

/** P2 gap C: a running turn that waits on an unanswered approval is waiting for a person, not working, so it holds no slot (it never blocks another session). When the answer comes it carries on; the cap may be passed by one until something finishes. */
const holdsSlot = (turn: Turn): boolean => turn.state === "running" && !hasPendingAsk(turn.sessionId);
function runningTurns(): Turn[] { return [...turns.values()].filter((turn) => holdsSlot(turn) && turn.runsOn === "local"); }
/** The wait the queue shows and acts on. A local turn keeps the reason `startTurn` last found (unchanged); an external turn always reads its lane fresh, so a turn passed over in one pass starts as soon as a slot frees. */
const waitOf = (turn: Turn): WaitReason | null => turn.runsOn === "external" ? capReasonFor(turn) : turn.capReason ?? capReasonFor(turn);
function capReasonFor(turn: Turn): WaitReason | null {
  if (turn.runsOn === "external") {
    const busy = [...turns.values()].filter((other) => holdsSlot(other) && other.runsOn === "external" && other.id !== turn.id);
    if (busy.length >= externalSessionCap()) return "coding.max_external_sessions";
    // P2 admin: a person's own number of outside sessions at once (`coding.person.max_external_sessions`), always inside the home cap.
    const own = outsidePolicyFor(turn.personId).maxExternalSessions;
    return own !== null && busy.filter((other) => other.personId === turn.personId).length >= own ? "coding.person.max_external_sessions" : null;
  }
  const running = runningTurns().filter((other) => other.id !== turn.id);
  if (running.length >= householdSessionCap()) return "coding.max_sessions";
  const person = ownerOf(turn.personId);
  if (person && running.filter((other) => other.personId === turn.personId).length >= personSessionCap(person)) return "coding.person.max_sessions";
  return null;
}
/** A Code turn typically takes this long; the queue shows waiters a number from it until the turn is measured. */
export const CODING_TYPICAL_SECONDS = 120;
const CODING_MIN_REMAINING_SECONDS = 30;
export function codingRemainingSeconds(startedAt: number | null, now: number): number {
  const elapsed = startedAt === null ? 0 : Math.max(0, Math.round((now - startedAt) / 1000));
  return Math.max(CODING_MIN_REMAINING_SECONDS, CODING_TYPICAL_SECONDS - elapsed);
}

/** The household queue reads Code turns through this provider; tests that isolate the queue register it again. */
const codingTurnEntries = () => [...turns.values()].filter((turn) => turn.state === "queued" || turn.state === "running").map((turn) => {
  const wait = turn.state === "queued" ? waitOf(turn) : null;
  const job: QueueJob = {
    id: turn.id, personId: turn.personId, jobClass: "other", category: "coding", runsOn: turn.runsOn, ...(turn.runsOn === "external" ? {} : { tier: CODING_QUEUE_TIER }), state: turn.state === "running" ? "running" : "queued",
    createdAt: turn.createdAt, position: turn.position, riseReason: wait ?? turn.queueReason, typicalSeconds: CODING_TYPICAL_SECONDS,
    // TIER-LEASE-02: a running turn always reports time left, so a job behind it gets a number (never below the floor: a turn past its typical time still has some left).
    ...(turn.state === "running" ? { remainingSeconds: codingRemainingSeconds(turn.startedAt, Date.now()) } : {}),
  };
  return {
    job,
    // A turn over a cap is not offered for release at all; `startTurn` checks again because two turns may be offered in one pass.
    release: turn.state === "queued" && !waitOf(turn) ? () => startTurn(turn) : undefined,
    stop: turn.state === "running" ? async () => { turn.abort.abort(); } : undefined,
    save: () => { turn.position = job.position ?? null; turn.queueReason = job.riseReason && !String(job.riseReason).startsWith("coding.") ? job.riseReason : null; },
  };
});

/** TIER-LEASE-02: a paused session is a queue record in the state `paused`: it holds nothing, is never started by the queue and never counts as the lease holder's job. Resume makes it a real queued turn. */
const pausedEntries = () => {
  expirePausedSessions(Date.now());
  return db.select().from(codingSessions).where(eq(codingSessions.state, "paused")).all().filter((row) => !row.deletedAt).map((row) => ({
    job: { id: `paused-${row.id}`, personId: row.personId, jobClass: "other", category: "coding", tier: CODING_QUEUE_TIER, state: "paused", createdAt: Date.parse(row.lastActivityAt) } as QueueJob,
    save: () => undefined,
  }));
};
export const codingQueueProvider = () => [...codingTurnEntries(), ...pausedEntries()];
registerStandingQueueProvider(codingQueueProvider);

/** TIER-LEASE-03: how long a Pause lasts before the session goes back to idle. A household setting (`coding.pause_max_minutes`, minutes) once the spec registers it; 60 minutes until then. */
export const DEFAULT_PAUSE_MAX_MINUTES = 60;
export function pauseMaxMs(): number {
  let value: unknown; try { value = getHouseholdSettingValue("coding.pause_max_minutes"); } catch { value = undefined; }
  return (typeof value === "number" && Number.isFinite(value) && value >= 1 ? value : DEFAULT_PAUSE_MAX_MINUTES) * 60_000;
}
/** A Pause ends by itself after `pauseMaxMs()`: the session goes back to idle (its transcript, sandbox and checkpoints untouched), and the person can send again. Returns how many ended. */
export function expirePausedSessions(now: number): number {
  const limit = pauseMaxMs(); let ended = 0;
  for (const row of db.select().from(codingSessions).where(eq(codingSessions.state, "paused")).all()) {
    if (now - Date.parse(row.lastActivityAt) >= limit) { updateSession(row.id, { state: "idle" }); log("pause_expired", { id: "none", sessionId: row.id, personId: row.personId }); ended += 1; }
  }
  return ended;
}

/** Writes the messages typed while the agent worked into the transcript and clears the queue, so a Pause loses none of them across a restart. */
function holdPaused(sessionId: string, personId: string): void {
  // Pause keeps what was attached to the held messages: the notes go in the transcript and the files wait for Resume, which sends them.
  const worker = getSessionRow(personId, sessionId)?.worker; const held: PreparedAttachment[] = loadAttachments(sessionId, "held") ?? [];
  for (const m of listQueue(sessionId)) {
    const attached = loadAttachments(sessionId, `q-${m.id}`) ?? []; held.push(...attached);
    appendCodingMessage({ sessionId, personId, role: "user", parts: [{ type: "text", text: m.text }, ...attached.map((a) => attachmentPart(a, worker))] });
  }
  saveAttachments(sessionId, "held", held);
  clearQueue(sessionId);
  updateSession(sessionId, { state: "paused", lastActivityAt: new Date().toISOString() });
  log("session_paused", { id: "none", sessionId, personId });
}

/** TIER-LEASE-03: Pause. A running turn is never cut off: it finishes its step (the turn) and then the session holds. A queued turn is taken back. Owner only. Returns null for a missing session. */
export function pauseSession(person: PersonRow, sessionId: string): "paused" | "pausing" | null {
  const row = getSessionRow(person.id, sessionId);
  if (!row) return null;
  const turn = [...turns.values()].find((t) => t.sessionId === sessionId && (t.state === "queued" || t.state === "running"));
  if (turn?.state === "running") { turn.pauseAfter = true; return "pausing"; }
  if (turn) { turn.stopReason ??= "user"; turn.abort.abort(); settle(turn, "cancelled"); }
  holdPaused(sessionId, person.id);
  refreshHouseholdQueue();
  return "paused";
}

/** Resume is a queue job: one new turn that waits its turn like any other and never preempts. Null when the session is not paused. */
export function resumeSession(person: PersonRow, sessionId: string): { turn_id: string; tier: Tier } | null {
  const row = getSessionRow(person.id, sessionId);
  if (!row || row.state !== "paused") return null;
  updateSession(sessionId, { state: "idle" });
  const held = loadAttachments(sessionId, "held");
  const turn = submitTurn(person, sessionId, "Continue where you left off.", held?.length ? { attachments: held } : {});
  forgetAttachments(sessionId, "held");
  return turn;
}

/** A turn can end after its session row was purged (a hard delete while it ran, a test teardown). The late transcript and event writes check this first; any other error still surfaces. */
function sessionRowExists(sessionId: string): boolean {
  return db.select({ id: codingSessions.id }).from(codingSessions).where(eq(codingSessions.id, sessionId)).get() !== undefined;
}

function settle(turn: Turn, state: TurnState): void {
  turn.state = state;
  // A helper's first answer goes back to its parent, before anyone waiting on the turn reads it. Never the reason a turn fails to end.
  if (state === "done" || state === "failed" || state === "cancelled") { try { reportChildResult(turn.personId, turn.sessionId, state, () => readCodingTranscriptForTurn(turn.personId, turn.sessionId)); } catch { log("child_result_failed", turn); } }
  // The turn's session key ends with the turn, whatever the outcome.
  revokeSessionKeys(turn.sessionId);
  turn.finish();
}

async function startTurn(turn: Turn): Promise<void> {
  if (turn.state !== "queued" || !runtime) return;
  const cap = capReasonFor(turn);
  turn.capReason = cap;
  if (cap) return;
  const person = ownerOf(turn.personId);
  const session = getSessionRow(turn.personId, turn.sessionId);
  if (!person || !session) { settle(turn, "cancelled"); return; }
  // A turn that waited (for a slot) is admitted again now: Coding off or paused, a removed grant, a guest or a changed role stop it before anything starts.
  if (codingSessionRefusal(person)) {
    turn.stopReason ??= "denied";
    updateSession(session.id, { state: "idle" });
    noteDenied(turn);
    log("turn_refused_at_start", turn);
    settle(turn, "cancelled"); clearQueue(turn.sessionId); refreshHouseholdQueue();
    return;
  }
  // P2 admin: an outside turn is checked against what the admin allows once more now (a turn that waited may have been switched off) and the send is written to
  // the audit trail before anything leaves the home; a send that cannot be written down does not go.
  if (turn.runsOn === "external" && session.worker && session.worker !== "local") {
    let refused = outsidePolicyRefusal(turn.personId, session.worker as CodingWorker, session.mode);
    if (!refused) { try { recordOutsideSend({ personId: turn.personId, sessionId: turn.sessionId, worker: session.worker, bytes: Buffer.byteLength(turn.message, "utf8") }); } catch { refused = "The send could not be written to the audit trail, so nothing was sent. Try again."; } }
    if (refused) {
      turn.stopReason ??= "denied";
      updateSession(session.id, { state: "idle" });
      noteDenied(turn);
      log("turn_refused_outside", turn);
      settle(turn, "cancelled"); clearQueue(turn.sessionId); refreshHouseholdQueue();
      return;
    }
  }
  // Every local turn clamps again: the stored tier is a wish and the turn's tier is the truth (design 3.2). An outside agent takes no model tier.
  if (turn.runsOn === "local") turn.tier = correctStoredTier(session).tier;
  turn.state = "running"; turn.startedAt = Date.now();
  updateSession(session.id, { state: "starting" });
  void runTurn(turn, session);
}

/** The Changes count after a turn that ran: read inside the sandbox; when it cannot be read the old number stays.
 * When files remain changed, the newest `changes` part of the session is compared with the new state; a different one is appended (W1-E). */
async function recordChanges(rt: CodingRuntime, sessionId: string, personId: string): Promise<void> {
  const exec = (rt.sandbox as { exec?: Parameters<typeof readChangeSummary>[0] }).exec?.bind(rt.sandbox);
  await revertInstallArtifacts(exec, sessionId); // a package manager's side effects are not the person's change; before the count so Changes does not include them
  const summary = await readChangeSummary(exec, sessionId);
  if (!summary) return;
  const { counts, files } = summary;
  updateSession(sessionId, { changes: counts });
  noteTurnFacts(sessionId, { filesChanged: counts.files });
  if (counts.files <= 0) return;
  const strip = (fs: { path: string; additions: number; deletions: number }[]): string => JSON.stringify(fs.map((f) => [f.path, f.additions, f.deletions]));
  const next = files.slice(0, 20);
  let last: { path: string; additions: number; deletions: number }[] | null = null;
  for (const m of readCodingTranscriptForTurn(personId, sessionId)) {
    for (const p of m.parts) if (p.type === "changes") last = p.files;
  }
  if (last && last.length === next.length && strip(last) === strip(next)) return;
  appendCodingMessage({ sessionId, personId, role: "agent", parts: [{ type: "changes", files: next, total: counts.files }] });
}

/** What Home itself checked in the session's latest turn: null means it did not check, never "nothing". */
const turnFacts = new Map<string, { filesChanged: number | null; tests: { exit: number } | null }>();
export const turnFactsFor = (sessionId: string): { filesChanged: number | null; tests: { exit: number } | null } => turnFacts.get(sessionId) ?? { filesChanged: null, tests: null };
const noteTurnFacts = (sessionId: string, patch: { filesChanged?: number; tests?: { exit: number } }): void => { turnFacts.set(sessionId, { ...turnFactsFor(sessionId), ...patch }); };

/** The agent's own test runs in this turn, by command: a failure stays until that same command passes. */
const agentRuns = new Map<string, Map<string, number>>();
export function noteAgentCommand(sessionId: string, command: string, exit: number): void {
  if (!testRunOf(command)) return;
  const runs = agentRuns.get(sessionId) ?? new Map<string, number>();
  agentRuns.set(sessionId, runs.set(command.trim(), exit));
  noteTurnFacts(sessionId, { tests: { exit: [...runs.values()].find((code) => code !== 0) ?? 0 } });
}

async function recordTests(rt: CodingRuntime, sessionId: string, personId: string, wroteFile: boolean, known?: TestRun): Promise<void> {
  if (!wroteFile) return;
  const exec = (rt.sandbox as { exec?: (input: { sessionId: string; argv: string[]; cwd?: string; signal: AbortSignal }) => AsyncIterable<ExecChunk> }).exec?.bind(rt.sandbox);
  if (!exec) return;
  // The hub agent already ran them to feed failures back; running them again would say the same thing.
  const run = known ?? await runProjectTests(exec, { sessionId, workspace: codingWorkspace(personId, sessionId) });
  if (run) { updateSession(sessionId, { tests: { exit: run.exit, summary: run.summary, command: run.command } }); noteTurnFacts(sessionId, { tests: { exit: run.exit } }); }
}

async function unattendedGitOut(rt: CodingRuntime, sessionId: string, argv: string[]): Promise<{ exit: number; out: string }> {
  const exec = (rt.sandbox as { exec?: (input: { sessionId: string; argv: string[]; cwd?: string; signal: AbortSignal }) => AsyncIterable<ExecChunk> }).exec;
  if (!exec) throw new Error("sandbox exec unavailable");
  let exit = -1; let out = "";
  for await (const chunk of exec.call(rt.sandbox, { sessionId, argv, cwd: "/workspace", signal: new AbortController().signal })) { if ("exit" in chunk) exit = chunk.exit; else if (chunk.stream === "stdout") out += chunk.text; }
  return { exit, out };
}
async function unattendedGit(rt: CodingRuntime, sessionId: string, argv: string[]): Promise<number> { return (await unattendedGitOut(rt, sessionId, argv)).exit; }

/** The branch an unattended run works on. The name is only remembered in memory, so after a hub restart the repository is asked: a branch that already ends with this session's id is switched to, never created again. */
async function enterUnattendedBranch(rt: CodingRuntime, sessionId: string, title: string): Promise<void> {
  const idPart = sessionId.slice(-8);
  const listed = await unattendedGitOut(rt, sessionId, ["git", "branch", "--list", "--format=%(refname:short)", `code/unattended-*${idPart}`]);
  const existing = listed.exit === 0 ? listed.out.split("\n").map((line) => line.replace(/^[*\s]+/, "").trim()).find((name) => name.startsWith("code/unattended-") && name.endsWith(idPart)) : undefined;
  const ok = existing ? await unattendedGit(rt, sessionId, ["git", "switch", existing]) === 0 : await unattendedGit(rt, sessionId, ["git", "switch", "-c", branchNameFor(title, idPart)]) === 0;
  if (!ok) throw new Error("could not create unattended branch");
}

/** The stopped-run card and trail line for a turn ended because the person's access, or Coding itself, ended. */
function noteDenied(turn: Pick<Turn, "id" | "sessionId" | "personId">): void {
  appendCodingMessage({ sessionId: turn.sessionId, personId: turn.personId, role: "agent", parts: [{ type: "stopped", reason: "denied" }] });
  recordCodingEvent({ sessionId: turn.sessionId, personId: turn.personId, kind: "stopped", detail: { reason: "denied" } });
}

/** Marks the first event and the first text of a turn (relative to the agent start) without changing what the host does. */
function timedHost(host: CodingHost, mark: (name: string) => void): CodingHost {
  let first = false; let text = false;
  return { ...host, emit(event) { if (!first) { first = true; mark("first_event"); } if (!text && event.kind === "text") { text = true; mark("first_text"); } host.emit(event); } };
}

/** One sandbox start per session at a time: a warm-up and a turn share it, so a person who sends while the warm-up runs does not start a second machine. */
const sandboxStarts = new Map<string, Promise<void>>();
function startSandboxOnce(rt: CodingRuntime, sessionId: string, environmentId: string): Promise<void> {
  const running = sandboxStarts.get(sessionId); if (running) return running;
  const started = rt.sandbox.start({ sessionId, environmentId }).finally(() => { sandboxStarts.delete(sessionId); });
  sandboxStarts.set(sessionId, started);
  return started;
}

/** Warm-up (CODE-FAST-01): start the session's sandbox in the background when the session is opened or the person starts typing, so the turn that follows pays no start.
 * The Stack's idle stop ends it after a few quiet minutes. Best effort: a failure here is silent, the turn starts the sandbox itself and reports a real failure. */
export async function warmCodingSession(person: PersonRow, sessionId: string): Promise<boolean> {
  if (!runtime || codingSessionRefusal(person)) return false;
  const row = getSessionRow(person.id, sessionId);
  if (!row || row.deletedAt || computerOfEnvironment(row.environmentId)) return false;
  const t0 = Date.now();
  try { await startSandboxOnce(runtime, sessionId, row.environmentId); log("warmed", { id: "none", sessionId, personId: person.id }, `ms=${Date.now() - t0}`); return true; }
  catch (e) { log("warm_failed", { id: "none", sessionId, personId: person.id }, `reason=${(e as { reason?: string }).reason ?? "error"}`); return false; }
}

async function runTurn(turn: Turn, session: { environmentId: string; worker?: string | null }): Promise<void> {
  const environmentId = session.environmentId;
  const rt = runtimeFor(runtime!, session);
  log("turn_started", turn, `tier=${turn.tier}`);
  const owner = ownerOf(turn.personId);
  const timer = owner ? setTimeout(() => { turn.stopReason ??= "wall_clock"; turn.abort.abort(); }, budgetMs(owner)) : null;
  timer?.unref?.();
  // P2 gap C: no sign of life for `coding.turn_quiet_seconds` stops the turn. Waiting on an unanswered approval is not silence (the ask has its own expiry).
  const toolsInFlight = new Set<string>();
  let ranAt: number | null = null; // R6: when the agent started, for the turn's working seconds
  let agentRunning = false; // the clock starts when the agent does: a cold sandbox or gateway start is not silence from the agent
  const quiet = quietWatch({ quietMs: () => (toolsInFlight.size > 0 ? toolQuietMs() : turnQuietMs()), paused: () => !agentRunning || hasPendingAsk(turn.sessionId), onQuiet: () => { turn.stopReason ??= "quiet_stop"; log("turn_quiet", turn); turn.abort.abort(); } });
  sessionWentLive(turn.sessionId);
  const stopped = (): void => {
    if (!sessionRowExists(turn.sessionId)) return; // purged while the turn was ending: nothing to attach a message or an event to
    const reason = turn.stopReason ?? "user";
    // The watchdog's own reasons are stored as an error with its code, so the person reads the plain sentence for that code (lib/codingFailureCopy.ts).
    const part = reason === "quiet_stop" || reason === "session_max_time" || reason === "session_idle_stop" ? { type: "stopped" as const, reason: "error" as const, code: reason } : reason === "wall_clock" ? { type: "stopped" as const, reason: "error" as const, code: "timed_out" } : { type: "stopped" as const, reason };
    appendCodingMessage({ sessionId: turn.sessionId, personId: turn.personId, role: "agent", parts: [part] });
    recordCodingEvent({ sessionId: turn.sessionId, personId: turn.personId, kind: "stopped", detail: part.type === "stopped" && "code" in part ? { reason: part.reason, code: part.code } : { reason } });
    log("turn_stopped", turn, `reason=${reason}`);
    noticeSessionLimitStop(turn, reason); // CODE-NOTIFY-03: a watchdog or limit stop tells the person; their own stop does not
  };
  // Stage timings (milliseconds only, rule 6a): where a turn's time goes, in the log as one `coding stages` line per turn.
  const t0 = Date.now(); const marks: string[] = [`queue=${t0 - turn.createdAt}`];
  const mark = (name: string, from: number): number => { quiet.touch(); sessionActive(turn.sessionId); const now = Date.now(); marks.push(`${name}=${now - from}`); return now; };
  const logStages = (): void => log("stages", turn, marks.join(" "));
  // What happens to the session's message queue when the turn ends (W2-F: a Send now stop hands the session to the front of the queue).
  const endOfTurn = (): void => {
    if (turn.pauseAfter && turn.state !== "cancelled") holdPaused(turn.sessionId, turn.personId);
    else if (turn.state === "done") {
      // CODE-NOTIFY-01: "finished its work" means nothing is left in the message queue; a person who typed ahead is not pinged between messages.
      // A run the unattended loop just marked blocked stopped with a problem: it raises coding.session_failed instead of session_done, never both.
      if (getSessionRow(turn.personId, turn.sessionId)?.state === "blocked") noticeSessionBlocked(turn);
      else if (listQueue(turn.sessionId).length === 0) void trigger("coding.session_done", { session: turn.sessionId }, { personId: turn.personId });
      advanceQueue(turn.sessionId, turn.personId);
    } else if (turn.state === "cancelled" && turn.advanceOnCancel) advanceQueue(turn.sessionId, turn.personId);
    else if (!turn.keepQueue) clearQueue(turn.sessionId);
    refreshHouseholdQueue();
  };
  let abandoned = false;
  try {
    let at = Date.now();
    if (owesEnd(turn.sessionId)) await assertLeftoverEnded(rt.sandbox, turn.sessionId); // an old run whose end was not confirmed is ended first, or this turn does not start
    await startSandboxOnce(rt, turn.sessionId, environmentId); at = mark("sandbox", at);
    const initialSession = getSessionRow(turn.personId, turn.sessionId);
    if (initialSession?.mode === "unattended" && !unattendedBranches.has(turn.sessionId)) {
      await enterUnattendedBranch(rt, turn.sessionId, initialSession.title);
      unattendedBranches.add(turn.sessionId);
    }
    if (rt.gateway && !(await rt.gateway.ensure())) throw new CodingTurnError(sandboxListenerFailure() === "port_in_use" ? "gateway_port_in_use" : "gateway_unreachable");
    at = mark("gateway", at);
    if (rt.sandbox.snapshot && !turn.abort.signal.aborted) {
      // The checkpoint Undo goes back to. A failed snapshot never fails the turn; the person just has no checkpoint for this message (reason code in the log).
      try { const snap = await rt.sandbox.snapshot({ sessionId: turn.sessionId, label: "Before your message" }); addCheckpoint(turn.sessionId, { id: snap.id, label: "Before your message", files: snap.files }); log("checkpoint_taken", turn); }
      catch (e) { log("checkpoint_failed", turn, `reason=${(e as { reason?: string }).reason ?? "error"}`); }
      at = mark("snapshot", at);
    }
    if (turn.abort.signal.aborted) { updateSession(turn.sessionId, { state: "idle" }); stopped(); settle(turn, "cancelled"); endOfTurn(); return; }
    updateSession(turn.sessionId, { state: "working" });
    const inner = timedHost(createTurnHost({ sessionId: turn.sessionId, personId: turn.personId, signal: turn.abort.signal }), (kind) => { mark(kind, at); });
    let wroteFile = false;
    // W2-F: the tool-step boundary. The event is written first (the step ends), then the turn is stopped; the promoted message runs next.
    // After a stop the agent never answered (`abandoned`), the turn is over: anything it still reports is dropped, and a late ask is a no.
    const host: CodingHost = { ...inner, alive: () => { quiet.touch(); sessionActive(turn.sessionId); },
      // The clock restarts when an ask is answered: the time spent waiting for the person is not silence from the agent.
      permit: async (request) => { if (abandoned || !sessionRowExists(turn.sessionId)) return "deny"; quiet.touch(); try { return await inner.permit(request); } finally { quiet.touch(); sessionActive(turn.sessionId); } },
      helper: async (request) => {
        if (abandoned || !sessionRowExists(turn.sessionId)) return null;
        if (getSessionRow(turn.personId, turn.sessionId)?.parentSessionId) return { refused: HELPER_DEPTH_LINE };
        // Read again after the card is answered: the mode or the person may have changed while it waited.
        const eligible = () => {
          const row = getSessionRow(turn.personId, turn.sessionId);
          const person = db.select().from(people).where(eq(people.id, turn.personId)).get() as PersonRow | undefined;
          return row && !row.parentSessionId && !row.computerFolder && row.mode !== "plan" && person && isOutsideAgentAudience(person) ? { row, person } : null;
        };
        if (!eligible()) return null;
        const full = helperCapRefusal(turn.personId, turn.sessionId); // no card for a helper that could not start
        if (full) return { refused: full };
        const worker = request.worker ?? "local";
        const brief = request.brief.replace(/\r\n?/g, "\n").trim();
        let instead = "";
        if (isOutsideWorker(worker)) {
          const first = eligible()!;
          const why = outsideHelperRefusal(first.person, worker, brief, request.title);
          if (why) return { refused: why };
          // A card the person presses, every time and in every mode: Plans only refuses.
          const card = outsideHelperCard(first.person, turn.sessionId, { worker, brief, ...(request.title ? { title: request.title } : {}), ...(request.model ? { model: request.model } : {}), ...(request.effort ? { effort: request.effort } : {}) });
          if (request.signal?.aborted || await host.permit({ effect: "command", once: true, start_helper: worker, detail: { command: card }, ...(request.signal ? { signal: request.signal } : {}), onInstead: (words) => { instead = words; } }) !== "allow") return instead ? { refused: `The person said no and asked for something else: ${instead}` } : null;
        }
        // The same gate as any command: ask mode shows a card, a refusal starts nothing.
        else if (await host.permit({ effect: "command", once: true, detail: { command: `${HELPER_TOOL} ${JSON.stringify({ title: request.title, brief })}` } }) !== "allow") return null;
        const now = eligible();
        if (!now || abandoned || turn.abort.signal.aborted || request.signal?.aborted) return null;
        const { row, person } = now;
        try {
          const made = await spawnChild(person, row.id, { worker, brief, ...(request.title ? { title: request.title } : {}), ...(request.model ? { model: request.model } : {}), ...(request.effort ? { effort: request.effort } : {}) }, { via: "agent", signal: turn.abort.signal, approvedOutside: isOutsideWorker(worker) });
          return { child_session_id: made.child.id, state: made.child.state };
        } catch (e) { return e instanceof CodingSessionError ? { refused: e.message } : null; }
        finally { quiet.touch(); sessionActive(turn.sessionId); }
      },
      ...(inner.stream ? { stream(event: CodingStreamEvent) {
        if (abandoned || !sessionRowExists(turn.sessionId)) return; // purged while the agent still runs: nothing to attach its reports to
        quiet.touch(); sessionActive(turn.sessionId);
        // A tool call in flight (a silent build or test run) moves the turn to the longer tool limit until it ends.
        const callId = String((event.detail as { tool_call_id?: unknown })?.tool_call_id ?? "");
        if (callId && event.kind === "tool_start") { toolsInFlight.add(callId); if (toolsInFlight.size === 1) quiet.recheck(); }
        else if (callId && event.kind === "tool_end" && toolsInFlight.delete(callId) && toolsInFlight.size === 0) quiet.recheck();
        inner.stream!(event);
        // An agent that speaks the spec stream (ACP adapters) ends a step with a tool_end of any kind, a command included: "send now" stops there too.
        if (turn.sendNowPending && event.kind === "tool_end") { turn.sendNowPending = false; turn.stopReason ??= "user"; turn.abort.abort(); }
      } } : {}),
      emit(event) {
      if (abandoned || !sessionRowExists(turn.sessionId)) return;
      quiet.touch(); sessionActive(turn.sessionId);
      if (event.kind === "file_write") wroteFile = true;
      const current = collectedAssistantText.get(turn.id) ?? [];
      if (event.kind === "text") current.push(event.text);
      else if (current.length && current[current.length - 1] !== "\n") current.push("\n");
      if (current.length) collectedAssistantText.set(turn.id, current);
      inner.emit(event);
      if (event.kind === "command") noteAgentCommand(turn.sessionId, event.command, event.exit_code);
      if (turn.sendNowPending && (event.kind === "command" || event.kind === "file_write" || event.kind === "external_read")) {
        turn.sendNowPending = false;
        turn.stopReason ??= "user";
        turn.abort.abort();
      }
    },
    };
    turnFacts.delete(turn.sessionId); agentRuns.delete(turn.sessionId);
    const transcript = readCodingTranscriptForTurn(turn.personId, turn.sessionId);
    const context = compactionContextOf(transcript);
    // An agent that ignores its stop would hold the slot and its process forever: a stop not answered within the grace ends the turn here and releases the process.
    // Only the ACP workers take prompt blocks; any other agent (the local coder, Claude API on the Pi path) is told the file names in the message instead.
    const blocks = takesBlocks(getSessionRow(turn.personId, turn.sessionId)?.worker);
    agentRunning = true; ranAt = Date.now(); quiet.touch();
    const result = await runWithIdleWatch({ agent: rt.agent, sessionId: turn.sessionId, personId: turn.personId, turnId: turn.id, signal: turn.abort.signal, host, run: (signal, watchedHost) => raceAfterAbort(rt.agent.runTurn({ sessionId: turn.sessionId, turnId: turn.id, tier: turn.tier, message: `${turn.helperNote ? `${turn.helperNote}\n\n` : ""}${promptFor(turn.sessionId, context, turn.message)}${blocks ? "" : fileNoteFor(turn.attachments)}`, ...(blocks && turn.attachments?.length ? { attachments: turn.attachments } : {}), signal, host: watchedHost }), signal) });
    if (turn.abort.signal.aborted) { updateSession(turn.sessionId, { state: "idle", lastActivityAt: new Date().toISOString() }); recordTurnUsage(turn.personId, turn.sessionId, undefined, ranAt); stopped(); await checkpointWithin(turn.sessionId, turn.personId, turn.id); settle(turn, "cancelled"); endOfTurn(); return; }
    // Purged while the agent ran: the finish has nothing to write to (usage, changes, tests, a restore point), so the turn just ends, like a stop.
    if (!sessionRowExists(turn.sessionId)) { log("turn_stopped", turn, "reason=session_gone"); settle(turn, "cancelled"); endOfTurn(); return; }
    const row = getSessionRow(turn.personId, turn.sessionId);
    if (row?.mode === "measure_first") {
      const segments = collectedAssistantText.get(turn.id);
      const ownText = segments?.length ? segments.join("") : result.finalMessage || "";
      const parsed = parseLedgerLines(ownText);
      for (const { fixOrdinal, ...entry } of parsed.entries) {
        if (fixOrdinal !== undefined) {
          const row = resolveFixOrdinal(getSessionRow(turn.personId, turn.sessionId)?.ledger ?? { entries: [] }, fixOrdinal);
          if (row !== undefined) entry.fixes = [row];
        }
        appendSessionLedger(turn.sessionId, entry);
      }
      const unknownNote = parsed.unknown ? `Ignored ${parsed.unknown} unknown ledger line${parsed.unknown === 1 ? "" : "s"}.` : "";
      const latest = getSessionRow(turn.personId, turn.sessionId);
      const suffix = measureFirstClosing(unknownNote, latest?.ledger ?? row.ledger);
      if (segments?.length && suffix) {
        const replyMessage = readCodingTranscriptForTurn(turn.personId, turn.sessionId).findLast((message) => message.role === "agent" && message.parts.some((part) => part.type === "text" && !isCompanionPart(part)));
        const replyText = replyMessage?.parts.filter((part) => part.type === "text" && !isCompanionPart(part)).map((part) => part.type === "text" ? part.text : "").join("") ?? "";
        const merged = `${replyText}${replyText.trim() ? "\n\n" : ""}${suffix}`;
        if (replyMessage) replaceCodingMessageParts(turn.personId, replyMessage.id, [{ type: "text", text: merged }]);
        else appendCodingMessage({ sessionId: turn.sessionId, personId: turn.personId, role: "agent", parts: [{ type: "text", text: merged }] });
      } else if (suffix) appendCodingMessage({ sessionId: turn.sessionId, personId: turn.personId, role: "agent", parts: [{ type: "text", text: suffix }] });
    }
    if (row) {
      const modelId = result.modelId && /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,199}$/.test(result.modelId) ? result.modelId : null;
      // W2-A: a turn that ended while one of its questions still waits leaves the session on needs_you, like a held approval does.
      updateSession(row.id, { state: hasUnansweredQuestion(row.personId, row.id) ? "needs_you" : "idle", lastActivityAt: new Date().toISOString(), ...(modelId ? { modelId } : {}),
        usage: { input_tokens: row.usage.input_tokens + (result.usage?.input_tokens ?? 0), output_tokens: row.usage.output_tokens + (result.usage?.output_tokens ?? 0) } });
    }
    recordTurnUsage(turn.personId, turn.sessionId, result.usage, ranAt);
    if (!computerOfEnvironment(environmentId)) {
      await recordChanges(rt, turn.sessionId, turn.personId);
      await recordTests(rt, turn.sessionId, turn.personId, wroteFile, result.tests);
      await checkpointWithin(turn.sessionId, turn.personId, turn.id); // P2 rewind: one restore point per turn that changed files
      const afterTests = getSessionRow(turn.personId, turn.sessionId);
      if (afterTests?.mode === "unattended" && wroteFile && afterTests.tests) {
        const cycles = [...(afterTests.unattendedCycles ?? []), { passed: afterTests.tests.exit === 0 }].slice(-10);
        const action = nextAction(cycles);
        if (action.kind === "blocked") {
          cycles[cycles.length - 1] = { passed: false, reason: action.reason };
          updateSession(turn.sessionId, { unattendedCycles: cycles, state: "blocked", lastActivityAt: new Date().toISOString() });
        } else {
          updateSession(turn.sessionId, { unattendedCycles: cycles });
          if (afterTests.tests.exit === 0) {
            const changeExec = (rt.sandbox as { exec?: (input: { sessionId: string; argv: string[]; cwd?: string; signal: AbortSignal }) => AsyncIterable<ExecChunk> }).exec?.bind(rt.sandbox);
            const changes = await readChangeSummary(changeExec, turn.sessionId);
            if ((changes?.counts.files ?? 0) > 0) {
              const summary = (result.finalMessage ?? "").split(/\r?\n/, 1)[0] ?? "";
              await unattendedGit(rt, turn.sessionId, ["git", "add", "-A"]);
              await unattendedGit(rt, turn.sessionId, ["git", "commit", "-m", commitMessageFor(cycles.length, summary)]);
            }
          }
        }
      }
    }
    marks.push(`total=${Date.now() - t0}`); logStages();
    log("turn_done", turn, `in=${result.usage?.input_tokens ?? 0} out=${result.usage?.output_tokens ?? 0}`);
    settle(turn, "done");
  } catch (e) {
    if (e instanceof StopGraceExpired) { abandoned = true; log("turn_abandoned", turn, `reason=${turn.stopReason ?? "user"}`); }
    // Reason code only: the error text can hold a path or a repository name (rule 6a).
const why = String((e as { reason?: unknown }).reason ?? (e as { name?: unknown }).name ?? "error").replace(/[^A-Za-z0-9_]/g, "").slice(0, 40) || "error";
    if (sessionRowExists(turn.sessionId)) updateSession(turn.sessionId, { state: turn.abort.signal.aborted ? "idle" : "failed", lastActivityAt: new Date().toISOString() });
    recordTurnUsage(turn.personId, turn.sessionId, undefined, ranAt);
    if (turn.abort.signal.aborted) stopped(); else { log("turn_failed", turn, `reason=${why}`); if (sessionRowExists(turn.sessionId)) { appendCodingMessage({ sessionId: turn.sessionId, personId: turn.personId, role: "agent", parts: [{ type: "stopped", reason: "error", code: why }] }); noticeSessionFailed(turn); } }
    settle(turn, turn.abort.signal.aborted ? "cancelled" : "failed");
  } finally {
    collectedAssistantText.delete(turn.id);
    if (timer) clearTimeout(timer);
    quiet.stop(); sessionActive(turn.sessionId);
    // An agent that never answered its stop: its sandbox is stopped so nothing keeps running for a turn that has ended.
    if (abandoned) void rt.sandbox.stop(turn.sessionId).catch(() => undefined);
    // The kill switch may have stopped the sandbox while this turn was still starting it: stop it again so nothing is left running.
    if (turn.stopReason === "denied") void rt.sandbox.stop(turn.sessionId).catch(() => undefined);
    // The sandbox listener lives only while a turn runs: the last one out lets it go.
    if (rt.gateway && ![...turns.values()].some((t) => t.state === "running" && t !== turn)) rt.gateway.release();
  }
  endOfTurn();
}

/** The person sends a message: it becomes one turn in the household queue. One turn per session at a time; messages typed meanwhile belong to the message queue (UI slice). */
export function submitTurn(person: PersonRow, sessionId: string, message: string, opts: { retry?: boolean; runsOn?: RunsOn; attachments?: PreparedAttachment[]; /** A waiting message: not refused for usage here, so the agent says it in the thread instead of the queue dropping it. */ queued?: boolean } = {}): { turn_id: string; tier: Tier } {
  const refusal = codingSessionRefusal(person);
  if (refusal) throw new CodingSessionError("not_allowed", refusal);
  if (!runtime) throw new CodingSessionError("not_allowed", "Code sessions are not available on this home yet. Try again after the next update.");
  const session = getSessionRow(person.id, sessionId);
  if (session?.state === "blocked") throw new CodingSessionError("busy", "This unattended run is blocked after repeated failing test cycles. Review the test results before starting another turn.");
  // Architect condition: the adult check stands at every send, on the server, whatever the agent itself says.
  if (session?.worker && session.worker !== "local" && !isOutsideAgentAudience(person)) throw new CodingSessionError("not_allowed", "Only adults can use an outside coding agent. Ask an adult in your home to start the session.");
  // P2 admin: only the workers an admin turned on for this person, and never above the person's permission ceiling, at every send.
  const policyLine = session?.worker && session.worker !== "local" ? outsidePolicyRefusal(person.id, session.worker as CodingWorker, session.mode) : null;
  if (policyLine) throw new CodingSessionError("not_allowed", policyLine);
  // Off by default and per person: an outside agent runs only for a person who set up their own account for it, checked at every send.
  if (session?.worker && session.worker !== "local" && !outsideCredentialReady(person.id, session.worker as CodingWorker)) throw new CodingSessionError("not_allowed", outsideSetupLine(session.worker as CodingWorker));
  const out = !opts.queued && session?.worker ? workerOutLine(person, session.worker as CodingWorker) : null;
  if (out) throw new CodingSessionError("not_allowed", out);
  const notReady = runtimeFor(runtime, session ?? undefined).agent.ready?.(sessionId);
  if (notReady) throw new CodingSessionError("not_allowed", notReady);
  if (!session) throw new CodingSessionError("not_found", "That session was not found. It may have been deleted.");
  if (agentInTerminal(sessionId)) throw new CodingSessionError("busy", AGENT_IN_TERMINAL);
  if (isRestoring(sessionId)) throw new CodingSessionError("busy", RESTORE_RUNNING_LINE);
  if (!message.trim() || message.length > 200_000) throw new CodingSessionError("bad_input", "Write a message first, and keep it under 200,000 characters.");
  if ([...turns.values()].some((turn) => turn.sessionId === sessionId && (turn.state === "queued" || turn.state === "running"))) {
    throw new CodingSessionError("busy", "This session is still working on your last message. Wait for it, or stop it first.");
  }
  const runsOn: RunsOn = opts.runsOn ?? runsOnForWorker((session.worker ?? "local") as CodingWorker);
  // P2-T9 (decision 20): the create-time check is not the only one. A child or teen never runs a turn on an outside agent, whatever the row says.
  if (runsOn === "external" && !isOutsideAgentAudience(person)) throw new CodingSessionError("not_allowed", "Only adults can use an outside coding agent. Ask an adult in your home to start the session.");
  const choice = runsOn === "external" ? { tier: "standard" as Tier } : correctStoredTier(session);
  let finish = () => undefined as void;
  const done = new Promise<void>((resolve) => { finish = resolve; });
  const turn: Turn = { id: newTurnId(), sessionId, personId: person.id, message, ...(opts.attachments?.length ? { attachments: opts.attachments } : {}), tier: choice.tier, state: "queued", createdAt: Date.now(), runsOn, capReason: null,
    queueReason: null, position: null, startedAt: null, pauseAfter: false, sendNowPending: false, advanceOnCancel: false, stopReason: null, abort: new AbortController(), done, finish };
  turns.set(turn.id, turn);
  startTaint(sessionId, computerOfEnvironment(session.environmentId) ? "github" : (session.repo as { kind?: string }).kind ?? "none");
  // Read before this message is written, so each helper's answer reaches exactly one turn. A slash command takes no note and does not move the mark.
  if (!message.startsWith("/")) {
    const said = readCodingTranscriptForTurn(person.id, sessionId).filter((m) => m.role === "user" && !m.parts.some((p) => p.type === "text" && p.text.startsWith("/")));
    turn.helperNote = childResultNote(person.id, sessionId, said.at(opts.retry ? -2 : -1)?.created_at ?? null);
  }
  // A retry runs the message already in the transcript again: it is not written twice.
  if (!opts.retry) saveAttachments(sessionId, "last", opts.attachments ?? []);
  if (!opts.retry) appendCodingMessage({ sessionId, personId: person.id, role: "user", parts: [{ type: "text", text: message }, ...(opts.attachments ?? []).map((a) => attachmentPart(a, session.worker))] });
  if (!opts.retry) noteGoal(sessionId, person.id, message);
  const now = new Date().toISOString();
  updateSession(sessionId, { state: "queued", lastActivityAt: now, ...(opts.retry ? { lastOpenedAt: now } : {}) });
  log("turn_queued", turn, `tier=${turn.tier}`);
  refreshHouseholdQueue();
  return { turn_id: turn.id, tier: turn.tier };
}

/** What the person sees under the composer for a queued turn: the queue's own words for what it waits for (design 3.3), with the number that holds it when a cap does. Null when the turn is not waiting. */
export function turnWaitInfo(person: PersonRow, turnId: string): { kind: WaitKind; line: string } | null {
  const turn = turns.get(turnId);
  if (!turn || turn.personId !== person.id || turn.state !== "queued") return null;
  const reason = waitOf(turn) ?? turn.queueReason ?? "queue";
  const own = outsidePolicyFor(person.id).maxExternalSessions;
  return waitLine(reason, isOutsideAgentAudience(person) ? "adult" : "child", { householdExternalCap: externalSessionCap(), personExternalCap: own === null ? null : Math.min(own, externalSessionCap()) }, turn.position);
}
export function turnQueueLine(person: PersonRow, turnId: string): string | null { return turnWaitInfo(person, turnId)?.line ?? null; }

// The message queue (design 3.3, the kit's `message-queue`): a message typed while the agent works waits here, in order, and a person can take one back.
// W3-H: it lives in the database (`coding_queued_messages`), one row per waiting message, so a restart leaves it where it was. At most MAX_QUEUED_MESSAGES long per
// session. The next one becomes a turn when the current turn finishes well; Stop or a failure clears the rest.
export const MAX_QUEUED_MESSAGES = 10;
interface QueuedMessage { id: string; text: string }
/** The session's waiting messages, oldest first. */
function listQueue(sessionId: string): QueuedMessage[] {
  return db.select().from(codingQueuedMessages).where(eq(codingQueuedMessages.sessionId, sessionId)).orderBy(asc(codingQueuedMessages.position)).all()
    .map((row) => ({ id: row.id, text: row.text }));
}
/** Puts the positions back to 1..n after a change, so the order never depends on timestamps that can tie. */
function resequence(sessionId: string): void {
  listQueue(sessionId).forEach((m, i) => { db.update(codingQueuedMessages).set({ position: i + 1 }).where(eq(codingQueuedMessages.id, m.id)).run(); });
}
function pushToQueue(sessionId: string, personId: string, text: string): { id: string; position: number } {
  const position = listQueue(sessionId).length + 1;
  const id = `cqm-${randomSuffix(8)}`;
  db.insert(codingQueuedMessages).values({ id, sessionId, personId, position, text, createdAt: new Date().toISOString() }).run();
  return { id, position };
}
/** Persist the new session's first instruction without starting work until its owning conversation is attached. */
export function queueFirstCodingMessage(personId: string, sessionId: string, text: string): void {
  if (!text.trim() || text.length > 200_000) throw new CodingSessionError("bad_input", "Write a first task and keep it under 200,000 characters.");
  pushToQueue(sessionId, personId, text);
}
/** Runs the first message that queueFirstCodingMessage left waiting, once the session and its chat link are saved. */
export function startFirstCodingMessage(personId: string, sessionId: string): void { advanceQueue(sessionId, personId); }
function removeFromQueue(sessionId: string, messageId: string): boolean {
  if (!listQueue(sessionId).some((m) => m.id === messageId)) return false;
  forgetAttachments(sessionId, `q-${messageId}`);
  db.delete(codingQueuedMessages).where(and(eq(codingQueuedMessages.sessionId, sessionId), eq(codingQueuedMessages.id, messageId))).run();
  resequence(sessionId);
  return true;
}
function takeFirstFromQueue(sessionId: string): (QueuedMessage & { attachments?: PreparedAttachment[] }) | null {
  const [next] = listQueue(sessionId);
  if (!next) return null;
  const attachments = loadAttachments(sessionId, `q-${next.id}`);
  removeFromQueue(sessionId, next.id);
  return attachments?.length ? { ...next, attachments } : next;
}
/** Puts one waiting message ahead of all the others and keeps the rest in their order. */
function moveToFrontOfQueue(sessionId: string, messageId: string): boolean {
  const rows = listQueue(sessionId);
  const at = rows.findIndex((m) => m.id === messageId);
  if (at < 0) return false;
  const [moved] = rows.splice(at, 1);
  rows.unshift(moved!);
  rows.forEach((m, i) => { db.update(codingQueuedMessages).set({ position: i + 1 }).where(eq(codingQueuedMessages.id, m.id)).run(); });
  return true;
}
/** A waiting message whose turn cannot start: nothing typed is lost. It and any behind it go into the thread, followed by
 * why they were not sent and what to do, and the queue is cleared. */
function keepUnsent(sessionId: string, personId: string, first: QueuedMessage & { attachments?: PreparedAttachment[] }, error: unknown): void {
  log("queue_dropped", { id: "none", sessionId, personId });
  const row = getSessionRow(personId, sessionId);
  if (row) {
    const unsent = [first, ...listQueue(sessionId).map((m) => ({ ...m, attachments: loadAttachments(sessionId, `q-${m.id}`) ?? undefined }))];
    for (const m of unsent) appendCodingMessage({ sessionId, personId, role: "user", parts: [{ type: "text", text: m.text }, ...(m.attachments ?? []).map((a) => attachmentPart(a, row.worker))] });
    const why = error instanceof CodingSessionError ? error.message : "The agent could not start. Send it again, or ask an admin to check Settings, AI and media, Coding.";
    appendCodingMessage({ sessionId, personId, role: "agent", parts: [{ type: "notice", text: `${unsent.length > 1 ? "Your messages were" : "Your message was"} not sent. ${why}` }] });
  }
  clearQueue(sessionId);
}
function clearQueue(sessionId: string): void {
  for (const m of listQueue(sessionId)) forgetAttachments(sessionId, `q-${m.id}`);
  db.delete(codingQueuedMessages).where(eq(codingQueuedMessages.sessionId, sessionId)).run();
}
function advanceQueue(sessionId: string, personId: string): void {
  const next = takeFirstFromQueue(sessionId);
  const person = ownerOf(personId);
  if (!next || !person) return;
  try { submitTurn(person, sessionId, next.text, { queued: true, ...(next.attachments ? { attachments: next.attachments } : {}) }); } catch (error) { keepUnsent(sessionId, personId, next, error); }
}
/** The person's message: it starts a turn now, or joins the session's message queue when the agent is still working. */
export function sendMessage(person: PersonRow, sessionId: string, message: string, attachments?: PreparedAttachment[]): { turn_id: string; tier: Tier } | { queued_message_id: string; position: number } {
  const busy = [...turns.values()].some((turn) => turn.sessionId === sessionId && (turn.state === "queued" || turn.state === "running"));
  // W3-H: after a restart messages can still be waiting with no turn running. A new one joins behind them and the first one starts, so the order holds.
  if (!busy && (!getSessionRow(person.id, sessionId) || listQueue(sessionId).length === 0)) return submitTurn(person, sessionId, message, attachments?.length ? { attachments } : {});
  const refusal = codingSessionRefusal(person);
  if (refusal) throw new CodingSessionError("not_allowed", refusal);
  if (!getSessionRow(person.id, sessionId)) throw new CodingSessionError("not_found", "That session was not found. It may have been deleted.");
  if (!message.trim() || message.length > 200_000) throw new CodingSessionError("bad_input", "Write a message first, and keep it under 200,000 characters.");
  const waiting = listQueue(sessionId).length;
  if (waiting >= MAX_QUEUED_MESSAGES) throw new CodingSessionError("busy", "Too many messages are waiting in this session. Wait for the agent to catch up, or take one back.");
  const { id, position } = pushToQueue(sessionId, person.id, message);
  if (attachments?.length) saveAttachments(sessionId, `q-${id}`, attachments);
  appendLogLine(`coding message_queued session=${sessionId} person=${person.id} waiting=${position}`);
  if (!busy) advanceQueue(sessionId, person.id);
  return { queued_message_id: id, position };
}
/** W2-A: the person answered one of the agent's numbered questions. Marks the part answered and sends the answer as the next message, through the existing send path (so queueing and limits apply). Owner only. */
export function answerQuestion(person: PersonRow, sessionId: string, requestId: string, answer: string): { turn_id: string; tier: Tier } | { queued_message_id: string; position: number } {
  requireCodingAccess(person);
  if (!getSessionRow(person.id, sessionId)) throw new CodingSessionError("not_found", "That session was not found. It may have been deleted.");
  const rows = readQuestionPartsFromParts(person.id, sessionId, person).filter((row) => row.part.request_id === requestId);
  if (rows.length === 0) throw new CodingSessionError("not_found", "That question is no longer waiting. Send a message instead.");
  const target = rows[0]!;
  if (target.part.answered !== undefined) throw new CodingSessionError("busy", "That question is already answered. Send a message instead.");
  const trimmed = answer.trim();
  if (!trimmed) throw new CodingSessionError("bad_input", "Write an answer first.");
  // A question with hidden characters takes the person's own words only: picking one of its ready-made answers could say yes to text that reads as something else.
  const asked = target.part;
  if (asked.options.some((option) => option.trim() === trimmed) && [asked.question, ...asked.options].some(hasHiddenChars)) throw new CodingSessionError("bad_input", "This question has hidden characters in it, so its ready-made answers are off. Type your own answer.");
  replaceCodingMessageParts(person.id, target.messageId, target.parts.map((p) => (p.type === "question" && p.request_id === requestId ? { ...p, answered: trimmed } : p)));
  recordCodingEvent({ sessionId, personId: person.id, kind: "approval", detail: { what: "question", answer: trimmed } });
  appendLogLine(`coding question_answered request=${requestId} session=${sessionId} person=${person.id}`);
  return sendMessage(person, sessionId, trimmed);
}
/** CODE-FIX-01: Retry. Runs the person's last message again for a session whose last turn stopped on an error (failed, or settled to idle with the reason kept). Owner only, like every route here. */
export function retryLastTurn(person: PersonRow, sessionId: string): { turn_id: string; tier: Tier } {
  requireCodingAccess(person);
  const session = getSessionRow(person.id, sessionId);
  if (!session) throw new CodingSessionError("not_found", "That session was not found. It may have been deleted.");
  const text = session.state === "failed" || session.state === "idle" ? (readLastErrorStopFromParts(person.id, sessionId, person) ? readLastUserTextFromParts(person.id, sessionId, person) : null) : null;
  if (text === null) throw new CodingSessionError("bad_input", "There is nothing to retry in this session. Send a new message instead.");
  const kept = loadAttachments(sessionId, "last");
  return submitTurn(person, sessionId, text, { retry: true, ...(kept?.length ? { attachments: kept } : {}) });
}
/** W1-F: Resume after a stop. One new turn that asks the agent to carry on from where it stopped. Owner only, like every route here. */
export const RESUME_MESSAGE = "Carry on from where you stopped.";
export function resumeTurn(person: PersonRow, sessionId: string): { turn_id: string; tier: Tier } {
  requireCodingAccess(person);
  const session = getSessionRow(person.id, sessionId);
  if (!session) throw new CodingSessionError("not_found", "That session was not found. It may have been deleted.");
  // A resume needs somewhere to carry on from: an idle session whose newest agent message ends on a stopped part.
  const messages = readCodingTranscriptForTurn(person.id, sessionId);
  const newestAgent = [...messages].reverse().find((m) => m.role === "agent");
  const lastPart = newestAgent?.parts.at(-1);
  if (session.state !== "idle" || !lastPart || lastPart.type !== "stopped") {
    throw new CodingSessionError("bad_input", "There is nothing to resume in this session. Send a new message instead.");
  }
  return submitTurn(person, sessionId, RESUME_MESSAGE);
}
/** The ✕ on a queued message. */
export function cancelQueuedMessage(person: Pick<PersonRow, "id">, sessionId: string, messageId: string): boolean {
  if (!getSessionRow(person.id, sessionId)) return false;
  return removeFromQueue(sessionId, messageId);
}
/** W2-F: Send now. Moves one waiting message to the front of the session's queue and stops the running turn at its next completed tool event, so that message runs next; the other waiting messages keep their order. With no turn running, the front message starts now. Owner only. */
const outsideWorkerOf = (sessionId: string): boolean => { const w = db.select({ worker: codingSessions.worker }).from(codingSessions).where(eq(codingSessions.id, sessionId)).get()?.worker; return !!w && w !== "local"; };
export function sendNow(person: PersonRow, sessionId: string, messageId: string): { ok: true } {
  requireCodingAccess(person);
  if (!getSessionRow(person.id, sessionId)) throw new CodingSessionError("not_found", "That session was not found. It may have been deleted.");
  if (!moveToFrontOfQueue(sessionId, messageId)) throw new CodingSessionError("not_found", "That message is not waiting any more.");
  const turn = [...turns.values()].find((t) => t.sessionId === sessionId && (t.state === "queued" || t.state === "running"));
  if (turn?.state === "running") { turn.sendNowPending = true; turn.advanceOnCancel = true; /* The local coder parks its round on an ask, so no step ends it: its ask is closed as declined and the round stops now. An outside agent keeps its card: the run stops at its next finished step, after the person answers. */ if (!outsideWorkerOf(sessionId)) releaseAskForSendNow(sessionId, () => { turn.sendNowPending = false; turn.stopReason ??= "user"; turn.abort.abort(); }); }
  else if (!turn) {
    // No turn runs: the front message starts now.
    const next = takeFirstFromQueue(sessionId)!;
    try { submitTurn(person, sessionId, next.text, { queued: true, ...(next.attachments ? { attachments: next.attachments } : {}) }); } catch (error) { keepUnsent(sessionId, person.id, next, error); }
  }
  appendLogLine(`coding message_send_now session=${sessionId} person=${person.id} message=${messageId}`);
  refreshHouseholdQueue();
  return { ok: true };
}

/** Messages waiting in a session, as ids and a count (the text is the person's; the page already holds it). */
export function queuedMessageIds(person: Pick<PersonRow, "id">, sessionId: string): string[] { return getSessionRow(person.id, sessionId) ? listQueue(sessionId).map((m) => m.id) : []; }
/** The same waiting messages as copies of their queue entries, so a page can show the person's own words. */
export function queuedMessages(person: Pick<PersonRow, "id">, sessionId: string): { id: string; text: string }[] { return getSessionRow(person.id, sessionId) ? listQueue(sessionId) : []; }

/** The id of the session's queued or running turn, if any. */
export function activeTurnOf(sessionId: string): string | null { return [...turns.values()].find((t) => t.sessionId === sessionId && (t.state === "queued" || t.state === "running"))?.id ?? null; }
export async function compactCodingSession(person: PersonRow, sessionId: string, keepLast = 6): Promise<{ message: string }> {
  const refusal = codingSessionRefusal(person); if (refusal) throw new CodingSessionError("not_allowed", refusal);
  const row = getSessionRow(person.id, sessionId); if (!row || row.deletedAt) throw new CodingSessionError("not_found", "That session was not found. It may have been deleted.");
  if (activeTurnOf(sessionId)) throw new CodingSessionError("busy", "Wait for the current step to finish, then compact.");
  const messages = readCodingTranscriptForTurn(person.id, sessionId);
  const keep = Math.max(1, Math.min(20, Math.floor(keepLast)));
  const earlier = messages.slice(0, -keep).filter((m) => agentVisibleLine(m.parts));
  if (earlier.length < 2) return { message: "There is too little thread to compact yet." };
  const agent = runtimeFor(runtime!, row).agent;
  if (!agent.compact) { const queued = queueLocalCompaction(agent, (text) => submitTurn(person, sessionId, text)); if (queued) return queued; throw new CodingSessionError("bad_input", "This engine cannot compact yet."); }
  const thread = agentVisibleThread(earlier);
  const trimNote = "[Oldest content trimmed.]\n\n";
  const safeThread = thread.length > 40_000 ? `${trimNote}${thread.slice(-(40_000 - trimNote.length))}` : thread;
  let summary: string;
  try { summary = (await agent.compact({ sessionId, thread: safeThread, signal: new AbortController().signal })).trim(); }
  catch { throw new CodingSessionError("bad_input", "The thread could not be compacted. Check the coding engine, then try again."); }
  if (activeTurnOf(sessionId)) throw new CodingSessionError("busy", "Wait for the current step to finish, then compact.");
  if (!summary) throw new CodingSessionError("bad_input", "The thread could not be compacted. Check the coding engine, then try again.");
  appendCodingMessage({ sessionId, personId: person.id, role: "system", parts: [{ type: "compaction", label: "Thread compacted", text: summary, keep_from_seq: messages.at(-keep)!.seq }] });
  return { message: "Thread compacted." };
}

/** Resolves when the turn has finished, failed or been cancelled. */
export function turnFinished(turnId: string): Promise<void> { return turns.get(turnId)?.done ?? Promise.resolve(); }
export function turnState(turnId: string): TurnState | null { return turns.get(turnId)?.state ?? null; }
export function __collectedAssistantTextForTests(turnId: string): string[] | undefined { return collectedAssistantText.get(turnId); }

/** A turn-end restore point is best effort: a Stop or a finish never waits on it longer than this (its own exec has a 60 s bound; the work carries on in the background). */
export const checkpointWait = { ms: 8000 };
async function checkpointWithin(sessionId: string, personId: string, turnId: string): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([recordTurnCheckpoint(sessionId, personId, turnId).catch(() => null), new Promise<void>((r) => { timer = setTimeout(r, checkpointWait.ms); timer.unref?.(); })]);
  if (timer) clearTimeout(timer);
}

/** Stop cancels a queued turn and aborts a running one. The session returns to idle and keeps its tier. The person's own Stop passes `keepQueue`: waiting messages stay
 * and run, in order, with the next one sent. Every other stop (switched off, deleted) clears them. */
export function stopCodingSession(person: Pick<PersonRow, "id">, sessionId: string, opts: { keepQueue?: boolean } = {}): boolean {
  if (!getSessionRow(person.id, sessionId)) return false;
  for (const turn of turns.values()) {
    if (turn.sessionId !== sessionId) continue;
    if (turn.state === "queued") { turn.stopReason ??= "user"; turn.abort.abort(); settle(turn, "cancelled"); log("turn_cancelled", turn); }
    else if (turn.state === "running") { turn.sendNowPending = false; turn.advanceOnCancel = false; turn.stopReason ??= "user"; turn.abort.abort(); }
  }
  if (opts.keepQueue) for (const turn of turns.values()) { if (turn.sessionId === sessionId) turn.keepQueue = true; }
  else clearQueue(sessionId);
  denyPendingFor(sessionId);
  revokeSessionKeys(sessionId);
  updateSession(sessionId, { state: "idle" });
  stopLocalChildren(person, sessionId, stopCodingSession); // R9: the parent's local helpers end with it
  refreshHouseholdQueue();
  return true;
}

/** CODE-SAFE-01: the kill switch (Coding turned off, or paused). True while no Code session may run. */
export const codingKilled = (): boolean => getHouseholdSettingValue("coding.enabled") !== true || getHouseholdSettingValue("coding.paused") === true;

/**
 * CODE-SAFE-01: when Coding is off or paused, everything that is running ends now, not at the next message: every queued and running turn is aborted (a stopped-run card
 * says "denied"), the message queues are cleared, held requests are denied, every per-session key is revoked, and every session's sandbox is stopped (a stop that fails
 * is retried by nothing: the machine has no key and no gateway, and the next start rebuilds it). The synchronous part has run when the call returns its promise; the promise
 * ends when the sandbox stops have been answered. Returns how many sandboxes were asked to stop. A no-op while Coding is on and not paused.
 */
export async function enforceCodingKillSwitch(): Promise<number> {
  if (!codingKilled()) return 0;
  for (const turn of [...turns.values()]) {
    if (turn.state !== "queued" && turn.state !== "running") continue;
    turn.stopReason ??= "denied"; turn.abort.abort();
    if (turn.state === "queued") { noteDenied(turn); settle(turn, "cancelled"); }
    log("turn_killed", turn);
  }
  db.delete(codingQueuedMessages).run();
  denyAllPending();
  revokeAllSessionKeys();
  const rows = db.select({ id: codingSessions.id, state: codingSessions.state }).from(codingSessions).where(isNull(codingSessions.deletedAt)).all();
  for (const row of rows) if (row.state === "queued" || row.state === "starting" || row.state === "working" || row.state === "needs_you") updateSession(row.id, { state: "idle" });
  appendLogLine(`coding kill_switch sessions=${rows.length}`);
  refreshHouseholdQueue();
  const sandbox = runtime?.sandbox;
  if (!sandbox) return 0;
  await Promise.allSettled(rows.map((row) => sandbox.stop(row.id)));
  return rows.length;
}
/**
 * P2 gap C: the session caps. A session's agent lives from its first turn; past `coding.session_max_hours` it is stopped even mid-turn, and past `coding.session_idle_minutes`
 * with no turn running and no activity it is stopped quietly. The session record and its worktree stay; only the running turn, the process and the slot go. Returns how many were stopped.
 */
export async function sweepCodingSessionCaps(now: number = watchNow()): Promise<number> {
  const due = dueSessions((id) => [...turns.values()].some((t) => t.sessionId === id && t.state === "running"), now);
  for (const { sessionId, why } of due) {
    sessionReleased(sessionId);
    for (const turn of turns.values()) if (turn.sessionId === sessionId && turn.state === "running") { turn.stopReason ??= why; turn.keepQueue = true; turn.advanceOnCancel = false; turn.abort.abort(); }
    appendLogLine(`coding session_cap session=${sessionId} why=${why}`);
    try { await runtime?.sandbox.stop(sessionId); } catch { /* the sandbox reaper removes what is left */ }
  }
  if (due.length) refreshHouseholdQueue();
  return due.length;
}
let capSweep: ReturnType<typeof setInterval> | null = null;
/** Starts the once-a-minute cap sweep. Safe to call twice. */
export function startCodingWatchdog(): void {
  if (capSweep) return;
  capSweep = setInterval(() => { void sweepCodingSessionCaps().catch(() => undefined); }, SESSION_SWEEP_MS);
  (capSweep as { unref?: () => void }).unref?.();
}
export function __stopCodingWatchdogForTests(): void { if (capSweep) clearInterval(capSweep); capSweep = null; for (const id of liveSessionIds()) sessionReleased(id); }

let unwatch: (() => void) | null = null;
/** Wires the kill switch to the settings: any write of `coding.enabled` or `coding.paused` enforces it. Safe to call twice. */
export function watchCodingKillSwitch(): void {
  if (unwatch) return;
  unwatch = onHouseholdSettingWrite((key) => { if (key === "coding.enabled" || key === "coding.paused") void enforceCodingKillSwitch().catch(() => undefined); });
}
/** Tests only: a test file that wired the kill switch takes it off again so the next file's settings writes are plain writes. */
export function __unwatchCodingKillSwitchForTests(): void { unwatch?.(); unwatch = null; }

/** The person's own session and a checkpoint it really has, or a plain refusal. */
function requireCheckpoint(person: PersonRow, sessionId: string, checkpointId: string): void {
  requireCodingAccess(person);
  if (!getSessionRow(person.id, sessionId)) throw new CodingSessionError("not_found", "That session was not found. It may have been deleted.");
  if (isGitCheckpoint(sessionId, checkpointId)) return;
  const known = (getSessionRow(person.id, sessionId)?.checkpoints ?? []).some((c) => c.id === checkpointId);
  if (!/^[A-Za-z0-9_.-]{1,80}$/.test(checkpointId) || !known) throw new CodingSessionError("bad_input", "That checkpoint is not valid. Pick one from the session's history.");
}

const onComputer = (person: PersonRow, sessionId: string): boolean => !!computerOfEnvironment(getSessionRow(person.id, sessionId)!.environmentId);

/** What Undo would change, before it is done. `available` is false when the engine cannot list its own snapshot's files. */
export async function previewUndo(person: PersonRow, sessionId: string, checkpointId: string): Promise<{ available: boolean; files: string[]; count: number }> {
  requireCheckpoint(person, sessionId, checkpointId);
  if (onComputer(person, sessionId)) return { available: true, ...(await computerPreview(sessionId, checkpointId)) };
  if (isGitCheckpoint(sessionId, checkpointId)) return { available: true, ...(await previewRestore(sessionId, checkpointId)) };
  const found = await runtime?.sandbox.previewCheckpoint?.({ sessionId, checkpointId });
  return found ? { available: true, ...found } : { available: false, files: [], count: 0 };
}

/** Undo on a receipt: restores the checkpoint through the sandbox and records it in the person's trail. The person's own click; the brake lets undo through always.
 * Refused while a turn runs, and the current state is saved as its own restore point first. Only the sandbox's copy is touched. */
export async function undoToCheckpoint(person: PersonRow, sessionId: string, checkpointId: string): Promise<void> {
  requireCheckpoint(person, sessionId, checkpointId);
  if (onComputer(person, sessionId)) {
    const release = holdForRestore(sessionId);
    try { await computerUndo(sessionId, checkpointId); } finally { release(); }
    recordCodingEvent({ sessionId, personId: person.id, kind: "checkpoint_restored", detail: { checkpoint_id: checkpointId } });
    return;
  }
  if (isGitCheckpoint(sessionId, checkpointId)) { await restoreCheckpoint(sessionId, checkpointId, { confirm: true }); await recordChanges(runtime!, sessionId, person.id); return; }
  const sandbox = runtime?.sandbox;
  if (!sandbox?.restoreCheckpoint || !sandbox.snapshot) throw new CodingSessionError("not_allowed", "Undo is not available for this session yet.");
  const release = holdForRestore(sessionId);
  try {
    let saved: { id: string; files: number };
    try { saved = await sandbox.snapshot({ sessionId, label: "Before going back" }); }
    catch { throw new CodingSessionError("busy", "Home could not save the current state first, so it did not go back. Try again."); }
    addCheckpoint(sessionId, { id: saved.id, label: "Before going back", files: saved.files });
    await sandbox.restoreCheckpoint({ sessionId, checkpointId });
  } finally { release(); }
  await recordChanges(runtime!, sessionId, person.id); // the files changed under the count
  recordCodingEvent({ sessionId, personId: person.id, kind: "checkpoint_restored", detail: { checkpoint_id: checkpointId } });
  appendLogLine(`coding checkpoint_restored session=${sessionId} person=${person.id}`);
}

/** Stops anything running, clears the waiting messages and starts destroying the sandbox. The promise ends when the sandbox answers. */
function endSession(person: Pick<PersonRow, "id">, sessionId: string): Promise<void> {
  stopCodingSession(person, sessionId);
  clearQueue(sessionId); // W3-H: a deleted session keeps no waiting messages, in the trash or out of it
  return (async () => { try { await destroyOrOwe(runtime?.sandbox, sessionId); } catch { /* the sandbox reaper removes what is left */ } })(); // a failed destroy stays owed and is retried at startup
}

/** Delete stops anything running, destroys the sandbox and moves the record to the trash. */
export async function deleteCodingSession(person: Pick<PersonRow, "id">, sessionId: string): Promise<boolean> {
  if (!getSessionRow(person.id, sessionId)) return false;
  await endSession(person, sessionId);
  return markSessionDeleted(person, sessionId); // its chat is hidden by a read, not a write: lib/codeDeletionFollows.ts
}

/** The same delete for callers that cannot wait (deleting a chat): the stop and the record move happen now, the sandbox is destroyed in the background. */
export function trashCodingSessionNow(person: Pick<PersonRow, "id">, sessionId: string): boolean {
  if (!getSessionRow(person.id, sessionId)) return false;
  void endSession(person, sessionId);
  return markSessionDeleted(person, sessionId);
}

/** Final purge, step one: the sandbox goes before any row does. Destroying a sandbox that is already gone is harmless.
 * The purge does not wait for it, but a sandbox that will not end is written to the log (the reaper removes what is left) and the promise says `false`. */
export function destroySandboxForPurge(sessionId: string): Promise<boolean> {
  return (async () => {
    // The engine's snapshots are whole copies of the workspace kept outside it, so removing the machine and the folder leaves them behind.
    // Awaited only when there is one: an await on nothing would put the machine's destroy after the caller has already removed the records.
    try { if (runtime?.sandbox.deleteSnapshots) await runtime.sandbox.deleteSnapshots(sessionId); }
    catch (error) { appendLogLine(`coding snapshots_not_deleted session=${sessionId} error=${error instanceof Error ? error.name : "unknown"}`); }
    try { await destroyOrOwe(runtime?.sandbox, sessionId); return true; } catch (error) {
      appendLogLine(`coding sandbox_purge_destroy_failed session=${sessionId} error=${error instanceof Error ? error.message : "unknown"}`);
      return false;
    }
  })();
}

/** Tests only: forget every turn and the retry timer. The waiting messages stay where they are: that is the restart W3-H is about. */
export function __resetCodingTurnsForTests(): void { turns.clear(); unattendedBranches.clear(); budgetOverrideMs = null; runtime = null; agentRegistry.clear(); capOverride = null; }
