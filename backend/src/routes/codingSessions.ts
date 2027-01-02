import { listBackground, stopBackground } from "@/lib/codingBackground";
import { ensureEffortLevels } from "@/lib/effortLevels";
import { spokenLineFor } from "@/lib/codingSpokenApproval";
import { workStatus } from "@/lib/workStatus";
import { FULL_ACCESS_WARNING, fullAccessOffered, fullAccessSwitchedOn } from "@/lib/codingFullAccess";
import { allowedHostsForPerson, codeModeWarning, DEFAULT_MODE_WARNING, sessionNetworkReading } from "@/lib/codingNetworkAllowlist";
import { sandboxNetworkReply } from "@/lib/codingSandbox";
import { sandboxRuntimeCached } from "@/lib/codeReady";
import { driverOf } from "@/lib/codingAgentWindow";
import { guardianTerminalOn } from "@/lib/settings";
import { audienceBand, isOutsideAgentAudience } from "@/lib/audience";
// CODE-AGENT-01 (slice two): the Code app's session routes, /api/code/sessions. Thin: every rule (access, admission copy, tier clamp, queue, brake, redaction)
// lives in lib/codingSessions.ts, lib/codingTurns.ts, lib/codingBridge.ts and lib/codingShare.ts. Every route needs a signed-in person and reads only that
// person's own sessions; a refusal says what went wrong and what to do (the household's admission copy). No route returns a token or another person's record.
import { createRoute, z } from "@hono/zod-openapi";
import { getCookie } from "hono/cookie";
import { apiRouter, errorResponses } from "@/lib/openapi";
import { requireAuth } from "@/middleware/auth";
import { sessionKeyOf } from "@/lib/adultLock";
import { CodingEvent } from "@maipai/spec/gen/ts/coding-event.js";
import {
  CodingSessionError, createCodingSession, offeredCodingTiers, CreateCodingSessionInput, getCodingSession, listCodingSessions, setSessionMode, setSessionTier, codingSessionRefusal,
  CodingSessionListed, renameSession, setSessionPinned, setSessionArchived, markSessionOpened, requireCodingAccess, getSessionRow, listCodingEnvironments, DEFAULT_CODING_ENVIRONMENT_ID,
} from "@/lib/codingSessions";
import { workspaceConversationForSession } from "@/lib/codeWorkspaceConversations";
import { computerOfEnvironment } from "@/lib/codingComputers";
import { contextMeterOf, outsideNoticeFor } from "@/lib/codingOutside";
import { LocalUsageSchema, localUsageOf } from "@/lib/codingLocalUsage";
import { projectKeyOf } from "@/lib/codingProjectKey";
import { getProjectNote, removeProjectNote, undoProjectNote } from "@/lib/codingProjectNotes";
import { addMediaToProject, sendToAgent } from "@/lib/codingRouting";
import { AttachmentList, attachmentNoticeFor, prepareAttachments } from "@/lib/codingAttachments";
import { withLocalAttachments } from "@/lib/codingLocalTurnAttach";
import { warmCodingSession, cancelQueuedMessage, deleteCodingSession, queuedMessageIds, queuedMessages, sendMessage, retryLastTurn, resumeTurn, sendNow, stopCodingSession, turnQueueLine, turnWaitInfo, undoToCheckpoint, previewUndo, activeTurnOf, answerQuestion, compactCodingSession } from "@/lib/codingTurns";
import { ApplyRefusal } from "@/lib/codingApply";
import { applyFor, applyPlanFor, undoFor } from "@/lib/codingApplySession";
import { answerHostRequest, assertReviewWaiting, dropAllowancesFor, listAllowances, markReviewDone, pendingRequestsFor, removeAllowance } from "@/lib/codingBridge";
import { readCodingMessagePageFromParts, readCodingMessagesFromParts } from "@/lib/codingReadFromParts";
import { codingChangeGeneration, codingStatusRev, waitForCodingChange } from "@/lib/codingStream";
import { newStreamState, streamDelta } from "@/lib/codingStreamDelta";
import { pageCodingMessages } from "@/lib/codingTranscript";
import { speakerAgeBand } from "@/lib/ageBand";
import { generateNextCodeMessage } from "@/lib/followUpSuggestions";
import { codingJournalRev, codingMessageIdsChangedSince } from "@/lib/codingJournal";
import { listCodingEvents } from "@/lib/codingEvents";
import { sessionContext } from "@/lib/codingContext";
import { uploadToWorkspace } from "@/lib/codingUpload";
import { replayAgentServing } from "@/lib/codingReplay";
import { sessionCommit, sessionCommits } from "@/lib/codingCommits";
import { sessionPreview } from "@/lib/codingFilePreview";
import { isDemoSession, sessionChanges, sessionFile, sessionDownload, sessionTree, sessionFileSearch, workspaceBranch } from "@/lib/codingWorkspaceView";
import { getHubComputerLabel } from "@/lib/hubIdentity";
import { pushCodingSession } from "@/lib/codingShare";
import { sessionHandoff } from "@/lib/codingHandoff";
import { forkFromMessage, previewRewind, rewindToMessage, undoRewind } from "@/lib/codingRewind";
import { createCodingPullRequest } from "@/lib/codingPullRequest";
import { exportCodingSession } from "@/lib/codingTranscriptExport";
import { autoFixPersonSpoke, autoFixState, disableAutoFix, enableAutoFix } from "@/lib/codingChecksAutoFix"; // CODE-PR-07: "Fix by itself", the person's own tap
import { readReviewComments } from "@/lib/codingReviewComments"; // CODE-PR-08
import { checkAgain, dismissChecksCard, fixFailedChecks, noteBranchPushed } from "@/lib/codingChecksWatch"; // CODE-PR-05: a push starts the checks watch
import { codingConcern } from "@/lib/roleHealth";
import { codingReadiness, readinessLineFor } from "@/lib/codingReadiness";
import { isOwnerOrAdmin } from "@/lib/access";
import { codingNotice } from "@/lib/failureCopy";
import { notVerified } from "@/lib/codingLedger";
import { childrenOf, listHelperSummaries } from "@/lib/codingChildren";
import type { PersonRow } from "@/types";

export const codingSessionsRoutes = apiRouter();

// A session on a paired computer has no workspace on this hub: nothing here writes, applies or pushes one for it. Looking at its files
// (tree, search, view, download, preview) asks the computer (lib/codingComputerHistory.ts).
const HUB_WORKSPACE = /\/(upload|handoff|apply|apply-plan|push|pull-request|terminal|commits)(\/|$)/;
codingSessionsRoutes.use("/:id/*", requireAuth, async (c, next) => {
  const row = HUB_WORKSPACE.test(new URL(c.req.url).pathname) ? getSessionRow(c.get("person").id, c.req.param("id") ?? "") : null;
  // The dev workbench answers Changes for its demo sessions itself (lib/codingWorkspaceView.ts); every other hub-workspace path stays refused for a computer session.
  const demoChanges = row !== null && replayAgentServing() && isDemoSession(row) && /\/changes\/?$/.test(new URL(c.req.url).pathname);
  if (row && !demoChanges && computerOfEnvironment(row.environmentId)) return c.json({ error: "This session works on your computer, so this is not available here. Open the folder on that computer." }, 409);
  return next();
});

const STATUS = { not_allowed: 403, not_found: 404, bad_input: 400, busy: 409 } as const;
const failure = (e: unknown): { status: 400 | 403 | 404 | 409; error: string } | null => (e instanceof CodingSessionError ? { status: STATUS[e.code], error: e.message } : null);
const errors = { 400: "The request is not valid", 401: "Not signed in", 403: "Not allowed", 404: "Not found", 409: "The session is busy, or Code is not ready to run a message (the error says why and what to do)" };
const Tier = z.enum(["standard", "boost", "max"]);
const sessionIdParam = z.object({ id: z.string().regex(/^csess-[a-z0-9]{6,}$/) });

/** One session plus what it waits for: the queue line, the held requests and the message queue (design 3.3 and 3.4). */
async function view(person: PersonRow, id: string) {
  const session = getCodingSession(person, id);
  if (!session) return null;
  const turn = activeTurnOf(id);
  const concern = await codingConcern();
  // W2-B: the person's own companion speaks for the session; companions off means the plain default persona.
  const { conversationPersona } = await import("@/lib/turnMachine/turnNext");
  const { companionOwnVoice } = await import("@/lib/voiceForSpeech");
  const persona = conversationPersona(person, null);
  // CODE-UI-04: the computer the session runs on (the hub, whose sandbox runs it) and its workspace branch, for the row under the composer.
  const computer = computerOfEnvironment(session.environment_id);
  const runsOn = computer ? { computer: computer.name, branch: null } : { computer: "Home", branch: await workspaceBranch(person.id, id) };
  const row = getSessionRow(person.id, id)!;
  return { work_status: workStatus(person, { kind: "coding", id }), outside_notice: outsideNoticeFor(row.worker), context_meter: contextMeterOf(id), local_usage: await localUsageOf(person.id, id), runs_on: runsOn, session: { ...session, ledger: row.ledger, not_verified: notVerified(row.ledger), unattended_cycles: row.unattendedCycles ?? [] }, coding_notice: concern.cause ? codingNotice(concern.cause) : null, waiting: turn ? { turn_id: turn, line: turnQueueLine(person, turn), reason: turnWaitInfo(person, turn)?.kind ?? null } : null, requests: pendingRequestsFor(person.id, id), children: childrenOf(person, id), helpers: listHelperSummaries(person, id), queued_messages: queuedMessageIds(person, id), queued: queuedMessages(person, id), terminal_allowed: !computer && (audienceBand(person) === "adult" || guardianTerminalOn(person.id)), speaker: { name: persona.display_name, voice_id: companionOwnVoice(persona.id) ?? null }, driver: driverOf(id), network: sessionNetworkReading(computer ? [] : allowedHostsForPerson(person), computer ? null : sandboxNetworkReply(id)) };
}
const ViewSchema = z.object({
  /** PREP-31: the same object GET /api/work-status returns for this session; null when the person may not read it. */
  work_status: z.record(z.string(), z.any()).nullable(),
  /** P2-T3: the disclosure for an outside agent (prompts and workspace text go to that provider); null for the local coder. */
  outside_notice: z.string().nullable(),
  /** The adapter's last context-window reading ({used, size} in tokens); null when it reported none. */
  context_meter: z.object({ used: z.number(), size: z.number() }).nullable(),
  /** R6: the local coder's turns, working seconds, tokens and context; null for any other worker. It never has a cost, price, quota or percent field. */
  local_usage: LocalUsageSchema.nullable(),
  session: CodingSessionListed.extend({ ledger: z.object({ entries: z.array(z.object({ n: z.number(), verb: z.enum(["measure", "fix", "verify", "note"]), text: z.string(), evidence: z.string().optional(), fixes: z.array(z.number()).optional() })) }), not_verified: z.array(z.object({ n: z.number(), text: z.string(), reason: z.string() })),
    /** The unattended run's recent test cycles, oldest first (empty for any other mode). */
    unattended_cycles: z.array(z.object({ passed: z.boolean(), reason: z.string().optional() })) }),
  /** CODE-NOTIFY-01: the one composer line while the coding engine cannot take a message (null when it can). */
  coding_notice: z.string().nullable(),
  /** `reason` says what holds a queued turn: the home cap or the person's own cap on outside agents or on the local coder, or the local coding model. Null when it is not waiting. */
  waiting: z.object({ turn_id: z.string(), line: z.string().nullable(), reason: z.enum(["household_external_cap", "person_external_cap", "household_cap", "person_cap", "local_tier", "queue"]).nullable() }).nullable(),
  requests: z.array(z.object({ request_id: z.string(), effect: z.string(), /** P2-T8: set when the ask came from one of this session's children; answer it here. */ child_session_id: z.string().optional() })),
  /** P2-T8: this session's live sub-sessions, with their own state and tokens, and its worker's own helpers as summary rows. */
  children: z.array(z.object({ session_id: z.string(), title: z.string(), worker: z.enum(["local", "claude-code", "codex", "claude-api"]), kind: z.enum(["delegate", "helper", "review"]), state: z.string(), usage: z.object({ input_tokens: z.number(), output_tokens: z.number() }), created_at: z.string(), last_activity_at: z.string() })),
  helpers: z.array(z.object({ helper_id: z.string(), name: z.string(), task: z.string().nullable(), state: z.enum(["running", "done", "failed", "cancelled"]), summary: z.string().nullable(), child_session_id: z.string().nullable(), started_at: z.string(), ended_at: z.string().nullable() })),
  queued_messages: z.array(z.string()),
  /** The waiting messages with the person's own words, in queue order. */
  queued: z.array(z.object({ id: z.string(), text: z.string() })),
  /** W2-B: who the session speaks as: the person's own companion (the plain default when companions are off) and its voice. */
  speaker: z.object({ name: z.string(), voice_id: z.string().nullable() }),
  driver: z.enum(["agent", "person", "none"]),
  terminal_allowed: z.boolean(),
  /** CODE-UI-04: the computer the session runs on and its workspace's git branch (null when the workspace is not a git repository). */
  runs_on: z.object({ computer: z.string(), branch: z.string().nullable() }),
  /** CODE-03: the sites this session's sandbox may reach. `enforced` only when the Stack's own reply for this machine says so; otherwise `none`, `unknown` (not started) or `not_enforced`. */
  network: z.object({ hosts: z.array(z.string()), state: z.enum(["none", "enforced", "not_enforced", "unknown"]), say: z.string() }),
});

const createR = createRoute({
  method: "post", path: "/", tags: ["Code"], summary: "Start a Code session (the tier is the person's stored choice)", middleware: [requireAuth] as const,
  request: { body: { content: { "application/json": { schema: CreateCodingSessionInput } } } },
  responses: { 201: { content: { "application/json": { schema: CodingSessionListed } }, description: "The new session." }, ...errorResponses(errors) },
});
codingSessionsRoutes.openapi(createR, async (c) => {
  // CODE-FIX-02: a session is never started into a certain failure. The access rules answer first (their copy is the household's); then the readiness check, asked fresh.
  const person = c.get("person");
  const access = codingSessionRefusal(person);
  const requested = c.req.valid("json");
  if (!access) {
    const readiness = await codingReadiness({ fresh: true, worker: requested.worker });
    if (!readiness.ready) return c.json({ error: readinessLineFor(readiness, isOwnerOrAdmin(person)) }, 409);
  }
  if (c.req.valid("json").tier && c.req.valid("json").tier !== "standard") await ensureEffortLevels();
  try { return c.json(createCodingSession(c.get("person"), c.req.valid("json")), 201); } catch (e) { const f = failure(e); if (f) return c.json({ error: f.error }, f.status); throw e; }
});

const conversationR = createRoute({
  method: "get", path: "/{id}/conversation", tags: ["Code"], summary: "The chat that holds this session (old Code links redirect through it)", middleware: [requireAuth] as const,
  request: { params: sessionIdParam },
  responses: {
    200: { content: { "application/json": { schema: z.object({ conversation_id: z.string() }) } }, description: "The conversation that holds this session's workspace; one is made for a live session of an admitted adult that has none yet." },
    ...errorResponses({ 401: "Not signed in", 404: "No such session of yours, or it has no chat (a trashed session, another person's, or a child's)" }),
  },
});
codingSessionsRoutes.openapi(conversationR, (c) => {
  const conversationId = workspaceConversationForSession(c.get("person"), c.req.valid("param").id);
  return conversationId ? c.json({ conversation_id: conversationId }, 200) : c.json({ error: "That session has no chat. It may have been deleted." }, 404);
});

const listR = createRoute({
  method: "get", path: "/", tags: ["Code"], summary: "My Code sessions, newest activity first", middleware: [requireAuth] as const,
  responses: { 200: { content: { "application/json": { schema: z.array(CodingSessionListed) } }, description: "Only the signed-in person's sessions, with pinned_at, archived_at and unread (CODE-UX-01)." }, ...errorResponses({ 401: "Not signed in", 403: "Coding is not available to you" }) },
});
codingSessionsRoutes.openapi(listR, (c) => {
  const person = c.get("person"); const refusal = codingSessionRefusal(person);
  if (refusal) return c.json({ error: refusal }, 403);
  return c.json(listCodingSessions(person), 200);
});

const tiersR = createRoute({
  method: "get", path: "/tiers", tags: ["Code"], summary: "The tiers this person may run for coding, and the one a new session starts on", middleware: [requireAuth] as const,
  responses: { 200: { content: { "application/json": { schema: z.object({ tiers: z.array(Tier), last: Tier }) } }, description: "Only tiers the person may run now (a tier they cannot use is absent)." }, ...errorResponses({ 401: "Not signed in", 403: "Coding is not available to this person" }) },
});
codingSessionsRoutes.openapi(tiersR, async (c) => {
  const person = c.get("person"); const refusal = codingSessionRefusal(person);
  if (refusal) return c.json({ error: refusal }, 403);
  await ensureEffortLevels();
  return c.json(offeredCodingTiers(person), 200);
});

const modesR = createRoute({ method: "get", path: "/modes", tags: ["Code"], summary: "Available coding session modes", middleware: [requireAuth] as const, responses: { 200: { content: { "application/json": { schema: z.object({ modes: z.array(z.object({ id: z.string(), description: z.string(), needs_second_yes: z.boolean(), warning: z.string().optional() })) }) } }, description: "Available session modes." }, ...errorResponses({ 401: "Not signed in", 403: "Coding is not available to you" }) } });
codingSessionsRoutes.openapi(modesR, async (c) => {
  const person = c.get("person"); const refusal = codingSessionRefusal(person);
  if (refusal) return c.json({ error: refusal }, 403);
  // CODE-03: the second-yes card says the network stays off, or names the sites an admin allowed when (and only when) the Stack says it enforces them. A child or teen always reads "off".
  const hosts = allowedHostsForPerson(person);
  const warning = hosts.length > 0 ? codeModeWarning({ hosts, runtime: await sandboxRuntimeCached().catch(() => ({ kind: "unreachable" }) as const) }) : DEFAULT_MODE_WARNING;
  return c.json({ modes: [
    { id: "plan", description: "Looks at your work and proposes a plan. It changes nothing.", needs_second_yes: false },
    { id: "ask", description: "Asks before each change or command.", needs_second_yes: false },
    { id: "auto_edit", description: "Edits files and runs commands in this workspace by itself.", needs_second_yes: true, warning },
    { id: "unattended", description: "Works through small steps alone and stops when tests keep failing.", needs_second_yes: true, warning },
    { id: "measure_first", description: "Measures the problem first, fixes it, then checks each fix with proof.", needs_second_yes: false },
    // Hidden, not greyed, until an admin allows it and the folder fence is passing on this computer; only for the adult's own Claude Code or Codex sessions.
    // The demo workbench lists it so its menu can be looked at; choosing it still goes through fullAccessRefusal.
    ...(fullAccessOffered(person) || (replayAgentServing() && isOutsideAgentAudience(person) && fullAccessSwitchedOn()) ? [{ id: "full_access", description: "Claude Code or Codex works in this session's folder without asking each time. It cannot leave the folder.", needs_second_yes: true, warning: FULL_ACCESS_WARNING }] : []),
  ] }, 200);
});

/** CODE-UX-02 (N1): the coding environments this person may start a session in, plus the default one. A list, so a paired computer can join later; each names the computer it runs on (today this hub). */
const environmentsR = createRoute({
  method: "get", path: "/environments", tags: ["Code"], summary: "The coding environments this person may start a session in, and the default one", middleware: [requireAuth] as const,
  responses: { 200: { content: { "application/json": { schema: z.object({ environments: z.array(z.object({ id: z.string(), name: z.string(), computer: z.string(), folders: z.array(z.string()).optional(), online: z.boolean().optional(), level: z.enum(["look", "folders", "machine"]).optional() })), default_id: z.string() }) } }, description: "The default environment is always present." }, ...errorResponses({ 401: "Not signed in", 403: "Coding is not available to this person" }) },
});
codingSessionsRoutes.openapi(environmentsR, (c) => {
  const person = c.get("person"); const refusal = codingSessionRefusal(person);
  if (refusal) return c.json({ error: refusal }, 403);
  return c.json({ environments: listCodingEnvironments(person), default_id: DEFAULT_CODING_ENVIRONMENT_ID }, 200);
});

const getR = createRoute({
  method: "get", path: "/{id}", tags: ["Code"], summary: "One session with its queue line, held requests and message queue", middleware: [requireAuth] as const,
  request: { params: sessionIdParam },
  responses: { 200: { content: { "application/json": { schema: ViewSchema } }, description: "The session." }, ...errorResponses(errors) },
});
codingSessionsRoutes.openapi(getR, async (c) => {
  const refusal = codingSessionRefusal(c.get("person")); if (refusal) return c.json({ error: refusal }, 403);
  const v = await view(c.get("person"), c.req.valid("param").id);
  return v ? c.json(v, 200) : c.json({ error: "That session was not found. It may have been deleted." }, 404);
});

// A resumable transcript transport. Only persisted, gated parts are read here.
const streamR = createRoute({
  method: "get", path: "/{id}/stream", tags: ["Code"], summary: "Stream stored Code messages as NDJSON", middleware: [requireAuth] as const,
  request: { params: sessionIdParam, query: z.object({ after: z.coerce.number().int().min(0).default(0), /** The journal cursor of the last `cursor` line; 0 on a first connect. With it the stream sends `cursor` lines and the changes made since. */ since: z.coerce.number().int().min(0).optional() }) },
  responses: { 200: { content: { "application/x-ndjson": { schema: z.string() } }, description: "Persisted message frames, heartbeat, and end." }, ...errorResponses(errors), 403: { content: { "application/json": { schema: z.object({ error: z.string() }) } }, description: "Code is not available" }, 404: { content: { "application/json": { schema: z.object({ error: z.string() }) } }, description: "Session not found" } },
});
codingSessionsRoutes.get("/:id/stream", requireAuth, (c) => {
  const id = c.req.param("id");
  if (!/^csess-[a-z0-9]{6,}$/.test(id)) return c.json({ error: "Not found" }, 404);
  const query = z.object({ after: z.coerce.number().int().min(0).default(0), since: z.coerce.number().int().min(0).optional() }).safeParse({ after: c.req.query("after"), since: c.req.query("since") });
  if (!query.success) return c.json({ error: "The cursor must be a non-negative integer." }, 400);
  const person = c.get("person");
  const refusal = codingSessionRefusal(person); if (refusal) return c.json({ error: refusal }, 403);
  const session = getCodingSession(person, id);
  if (!session) return c.json({ error: "That session was not found. It may have been deleted." }, 404);
  const abort = c.req.raw.signal;
  let stopStream = () => undefined;
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      const encoder = new TextEncoder(); const state = newStreamState(query.data.after);
      // CODE-08: a client that names a journal cursor is told the changes it missed and, after each batch, where the journal now stands.
      let rev = query.data.since; let toldRev = -1;
      let statusRev = codingStatusRev(id); // PREP-31: a change to the progress read is one `coding_status` frame; a closed panel ignores it
      // CODE-08 step 5c: only the replay (a stream that starts at 0, its first read) may come from the chat copy; the source is chosen before the first byte and every later read, and every cursor reconnect, uses the old reader.
      let replay = query.data.after === 0;
      let closed = false;
      stopStream = () => { closed = true; };
      const write = (value: unknown) => controller.enqueue(encoder.encode(`${JSON.stringify(value)}\n`));
      void (async () => {
        try {
          while (!closed && !abort.aborted) {
            const generation = codingChangeGeneration(id);
            const current = getCodingSession(person, id);
            if (!current || current.archived_at || current.state === "archived") { write({ type: "end" }); break; }
            // Only the replay reads the whole transcript; every later wake reads the new tail and the messages the change journal names.
            const initial = replay ? readCodingMessagesFromParts(id, person) : undefined;
            replay = false;
            const nowRev = rev === undefined ? 0 : codingJournalRev();
            const journaled = rev ? codingMessageIdsChangedSince(id, rev) : [];
            for (const frame of streamDelta(person, id, state, generation, initial, journaled).frames) write(frame);
            if (codingStatusRev(id) !== statusRev) { statusRev = codingStatusRev(id); write({ type: "coding_status", seq: state.cursor, rev: statusRev }); }
            if (rev !== undefined) { rev = nowRev; if (nowRev !== toldRev) { write({ type: "cursor", rev: nowRev }); toldRev = nowRev; } }
            const beforeWait = codingChangeGeneration(id);
            await waitForCodingChange(id, abort, 15_000, generation);
            if (!abort.aborted && codingChangeGeneration(id) === beforeWait) write({ type: "heartbeat" });
          }
        } catch { /* client disconnected */ }
        finally { if (!closed) { closed = true; controller.close(); } }
      })();
    },
    cancel() { stopStream(); },
  });
  return new Response(body, { headers: { "content-type": "application/x-ndjson; charset=utf-8", "cache-control": "no-cache", "x-accel-buffering": "no" } });
});

const modeR = createRoute({
  method: "put", path: "/{id}/mode", tags: ["Code"], summary: "Switch the session's permission mode; it applies at the next message", middleware: [requireAuth] as const,
  request: { params: sessionIdParam, body: { content: { "application/json": { schema: z.object({ mode: z.enum(["plan", "ask", "auto_edit", "measure_first", "full_access"]), confirm: z.literal("allow").optional() }).strict() } } } },
  responses: { 200: { content: { "application/json": { schema: CodingSessionListed.extend({ mode_warning: z.string().optional() }) } }, description: "The session with its new mode. A switch to Full access also carries `mode_warning`, the one line to show." }, ...errorResponses(errors) },
});
codingSessionsRoutes.openapi(modeR, (c) => {
  try { const body = c.req.valid("json"); const done = setSessionMode(c.get("person"), c.req.valid("param").id, body.mode, body.confirm); return c.json(body.mode === "full_access" ? { ...done, mode_warning: FULL_ACCESS_WARNING } : done, 200); } catch (e) { const f = failure(e); if (f) return c.json({ error: f.error }, f.status); throw e; }
});

const tierR = createRoute({
  method: "put", path: "/{id}/tier", tags: ["Code"], summary: "Switch the session's stored tier; it applies at the next message", middleware: [requireAuth] as const,
  request: { params: sessionIdParam, body: { content: { "application/json": { schema: z.object({ tier: Tier }).strict() } } } },
  responses: { 200: { content: { "application/json": { schema: CodingSessionListed } }, description: "The session with its new tier." }, ...errorResponses(errors) },
});
codingSessionsRoutes.openapi(tierR, async (c) => {
  await ensureEffortLevels();
  try { return c.json(setSessionTier(c.get("person"), c.req.valid("param").id, c.req.valid("json").tier), 200); } catch (e) { const f = failure(e); if (f) return c.json({ error: f.error }, f.status); throw e; }
});

/** CODE-UX-01: the owner manages the list from a row's menu (rename, pin, archive, open). Delete is below. */
const listed = (description: string) => ({ 200: { content: { "application/json": { schema: CodingSessionListed } }, description }, ...errorResponses(errors) });
const renameR = createRoute({
  method: "put", path: "/{id}/title", tags: ["Code"], summary: "Rename a session", middleware: [requireAuth] as const,
  request: { params: sessionIdParam, body: { content: { "application/json": { schema: z.object({ title: z.string() }).strict() } } } },
  responses: listed("The session with its new name."),
});
codingSessionsRoutes.openapi(renameR, (c) => {
  try { return c.json(renameSession(c.get("person"), c.req.valid("param").id, c.req.valid("json").title), 200); } catch (e) { const f = failure(e); if (f) return c.json({ error: f.error }, f.status); throw e; }
});
const pinR = createRoute({
  method: "put", path: "/{id}/pin", tags: ["Code"], summary: "Pin or unpin a session; pinned sessions lead the list", middleware: [requireAuth] as const,
  request: { params: sessionIdParam, body: { content: { "application/json": { schema: z.object({ pinned: z.boolean() }).strict() } } } },
  responses: listed("The session with its pin state."),
});
codingSessionsRoutes.openapi(pinR, (c) => {
  try { return c.json(setSessionPinned(c.get("person"), c.req.valid("param").id, c.req.valid("json").pinned), 200); } catch (e) { const f = failure(e); if (f) return c.json({ error: f.error }, f.status); throw e; }
});
const archiveR = createRoute({
  method: "put", path: "/{id}/archive", tags: ["Code"], summary: "Archive or unarchive a session (a working session is refused)", middleware: [requireAuth] as const,
  request: { params: sessionIdParam, body: { content: { "application/json": { schema: z.object({ archived: z.boolean() }).strict() } } } },
  responses: listed("The session with its archive state."),
});
codingSessionsRoutes.openapi(archiveR, (c) => {
  try { return c.json(setSessionArchived(c.get("person"), c.req.valid("param").id, c.req.valid("json").archived), 200); } catch (e) { const f = failure(e); if (f) return c.json({ error: f.error }, f.status); throw e; }
});
const openedR = createRoute({
  method: "post", path: "/{id}/opened", tags: ["Code"], summary: "The owner has seen the session as it is now (clears its unread dot)", middleware: [requireAuth] as const,
  request: { params: sessionIdParam },
  responses: listed("The session, no longer unread."),
});
codingSessionsRoutes.openapi(openedR, (c) => {
  try { return c.json(markSessionOpened(c.get("person"), c.req.valid("param").id), 200); } catch (e) { const f = failure(e); if (f) return c.json({ error: f.error }, f.status); throw e; }
});

const retryR = createRoute({
  method: "post", path: "/{id}/retry", tags: ["Code"], summary: "Run the last message again after a turn that stopped on an error", middleware: [requireAuth] as const,
  request: { params: sessionIdParam },
  responses: { 202: { content: { "application/json": { schema: z.object({ turn_id: z.string(), tier: Tier }) } }, description: "The turn started or queued." }, ...errorResponses(errors) },
});
codingSessionsRoutes.openapi(retryR, (c) => {
  try { return c.json(retryLastTurn(c.get("person"), c.req.valid("param").id), 202); } catch (e) { const f = failure(e); if (f) return c.json({ error: f.error }, f.status); throw e; }
});

const resumeR = createRoute({
  method: "post", path: "/{id}/resume", tags: ["Code"], summary: "Carry on after a stop", middleware: [requireAuth] as const,
  request: { params: sessionIdParam },
  responses: { 202: { content: { "application/json": { schema: z.object({ turn_id: z.string(), tier: Tier }) } }, description: "The turn started or queued." }, ...errorResponses(errors) },
});
codingSessionsRoutes.openapi(resumeR, (c) => {
  try { return c.json(resumeTurn(c.get("person"), c.req.valid("param").id), 202); } catch (e) { const f = failure(e); if (f) return c.json({ error: f.error }, f.status); throw e; }
});

const messageR = createRoute({
  method: "post", path: "/{id}/messages", tags: ["Code"], summary: "Send a message: it starts a turn, or joins the message queue while the agent works", middleware: [requireAuth] as const,
  request: { params: sessionIdParam, body: { content: { "application/json": { schema: z.object({ text: z.string().min(1).max(200_000), /** Objects (a picture or a file, for every worker) or, for the local coder, the names of files already uploaded into the session folder. */ attachments: z.union([AttachmentList, z.array(z.string().max(200)).max(10)]).optional() }).strict() } } } },
  responses: {
    202: { content: { "application/json": { schema: z.object({ turn_id: z.string().optional(), tier: Tier.optional(), queued_message_id: z.string().optional(), position: z.number().optional(), /** Present when attachments came with the message and the agent is an outside one: who receives them. */ attachment_notice: z.string().nullable().optional() }) } }, description: "A turn started or queued, or the message waits in the session's queue." },
    ...errorResponses(errors),
  },
});
codingSessionsRoutes.openapi(messageR, async (c) => {
  try {
    const person = c.get("person"); const id = c.req.valid("param").id; const body = c.req.valid("json");
    autoFixPersonSpoke(person, id); // CODE-PR-07: the person's own message turns Fix by itself off
    const names = body.attachments?.length && typeof body.attachments[0] === "string" ? (body.attachments as string[]) : null;
    if (names) return c.json(sendMessage(person, id, await withLocalAttachments(person, id, body.text, names)), 202);
    const attachments = body.attachments?.length ? prepareAttachments(person, id, body.attachments as Parameters<typeof prepareAttachments>[2]) : undefined;
    const sent = sendMessage(person, id, body.text, attachments);
    return c.json(attachments ? { ...sent, attachment_notice: attachmentNoticeFor(getSessionRow(person.id, id)?.worker) } : sent, 202);
  } catch (e) { const f = failure(e); if (f) return c.json({ error: f.error }, f.status); throw e; }
});

const spokenLineR = createRoute({
  method: "get", path: "/{id}/spoken-line", tags: ["Code"], summary: "The line spoken when a turn the person started by voice ends, built from what Home checked", middleware: [requireAuth] as const,
  request: { params: sessionIdParam },
  responses: { 200: { content: { "application/json": { schema: z.object({ line: z.string() }) } }, description: "The line." }, ...errorResponses(errors) },
});
codingSessionsRoutes.openapi(spokenLineR, async (c) => {
  const person = c.get("person");
  const refusal = codingSessionRefusal(person); if (refusal) return c.json({ error: refusal }, 403);
  const line = await spokenLineFor(person, c.req.valid("param").id);
  return line === null ? c.json({ error: "That session was not found. It may have been deleted." }, 404) : c.json({ line }, 200);
});

// P2-T9: the person's own pick on a companion answer. The server reads the text from the thread; the client only names the message.
const sendToAgentR = createRoute({
  method: "post", path: "/{id}/send-to-agent", tags: ["Code"], summary: "Send one companion answer to the agent, labeled (the only way companion words reach it)", middleware: [requireAuth] as const,
  request: { params: sessionIdParam, body: { content: { "application/json": { schema: z.object({ message_id: z.string().min(1).max(64), part_index: z.number().int().min(0).max(200).optional() }).strict() } } } },
  responses: {
    202: { content: { "application/json": { schema: z.object({ turn_id: z.string().optional(), tier: Tier.optional(), queued_message_id: z.string().optional(), position: z.number().optional() }) } }, description: "A turn started or queued, or the text waits in the session's queue." },
    ...errorResponses(errors),
  },
});
codingSessionsRoutes.openapi(sendToAgentR, (c) => {
  try { return c.json(sendToAgent(c.get("person"), c.req.valid("param").id, c.req.valid("json")), 202); } catch (e) { const f = failure(e); if (f) return c.json({ error: f.error }, f.status); throw e; }
});
const addToProjectR = createRoute({
  method: "post", path: "/{id}/add-to-project", tags: ["Code"], summary: "Copy one companion picture into the session workspace (only on this action)", middleware: [requireAuth] as const,
  request: { params: sessionIdParam, body: { content: { "application/json": { schema: z.object({ message_id: z.string().min(1).max(64), part_index: z.number().int().min(0).max(200) }).strict() } } } },
  responses: { 200: { content: { "application/json": { schema: z.object({ path: z.string() }) } }, description: "The project-relative path of the copied file." }, ...errorResponses(errors) },
});
codingSessionsRoutes.openapi(addToProjectR, async (c) => {
  try { return c.json(await addMediaToProject(c.get("person"), c.req.valid("param").id, c.req.valid("json")), 200); } catch (e) { const f = failure(e); if (f) return c.json({ error: f.error }, f.status); throw e; }
});

const transcriptR = createRoute({
  method: "get", path: "/{id}/messages", tags: ["Code"], summary: "The transcript (credentials already removed)", middleware: [requireAuth] as const,
  request: { params: sessionIdParam, query: z.object({ after: z.coerce.number().int().nonnegative().optional() }) },
  responses: { 200: { content: { "application/json": { schema: z.array(z.object({ id: z.string(), session_id: z.string(), seq: z.number(), role: z.enum(["user", "agent", "system"]), parts: z.array(z.record(z.string(), z.any())), created_at: z.string() })) } }, description: "Oldest first. With `after`, only the messages newer than that seq." }, ...errorResponses(errors) },
});
codingSessionsRoutes.openapi(transcriptR, (c) => {
  const person = c.get("person"); const id = c.req.valid("param").id;
  const refusal = codingSessionRefusal(person); if (refusal) return c.json({ error: refusal }, 403);
  if (!getCodingSession(person, id)) return c.json({ error: "That session was not found. It may have been deleted." }, 404);
  const { after } = c.req.valid("query");
  // CODE-08 step 5a: the one reader that may read the chat copy (flag, gate and compare inside; the old reader answers on any doubt).
  return c.json(readCodingMessagesFromParts(id, person, after), 200);
});

/** W2-E: one page of the transcript for walking back through a long session. `before` is the seq to stop below (omit for the newest window); `limit` caps the page at 1..100. */
const messagePageR = createRoute({
  method: "get", path: "/{id}/messages/page", tags: ["Code"], summary: "One page of the transcript, oldest first, with whether earlier messages remain", middleware: [requireAuth] as const,
  request: { params: sessionIdParam, query: z.object({ before: z.coerce.number().int().positive().optional(), limit: z.coerce.number().int().min(1).max(100).optional() }) },
  responses: { 200: { content: { "application/json": { schema: z.object({ messages: z.array(z.object({ id: z.string(), session_id: z.string(), seq: z.number(), role: z.enum(["user", "agent", "system"]), parts: z.array(z.record(z.string(), z.any())), created_at: z.string() })), has_earlier: z.boolean() }) } }, description: "At most `limit` messages older than `before`, oldest first; has_earlier says whether more sit below." }, ...errorResponses(errors) },
});
codingSessionsRoutes.openapi(messagePageR, (c) => {
  const person = c.get("person"); const id = c.req.valid("param").id;
  const refusal = codingSessionRefusal(person); if (refusal) return c.json({ error: refusal }, 403);
  if (!getCodingSession(person, id)) return c.json({ error: "That session was not found. It may have been deleted." }, 404);
  const { before, limit } = c.req.valid("query");
  // CODE-08 step 5b: the same gate, flag and fallback as the list above; the old page reader answers on any doubt.
  return c.json(readCodingMessagePageFromParts(id, person, before, limit ?? 50), 200);
});

const okBody = z.object({ ok: z.literal(true) });
const warmR = createRoute({
  method: "post", path: "/{id}/warm", tags: ["Code"], summary: "Start the session's sandbox in the background so the next message pays no start", middleware: [requireAuth] as const,
  request: { params: sessionIdParam },
  responses: { 202: { content: { "application/json": { schema: okBody } }, description: "Warming has begun (or was not needed); nothing waits on it." }, ...errorResponses(errors) },
});
codingSessionsRoutes.openapi(warmR, (c) => {
  const person = c.get("person"); const id = c.req.valid("param").id;
  const refusal = codingSessionRefusal(person); if (refusal) return c.json({ error: refusal }, 403);
  if (!getCodingSession(person, id)) return c.json({ error: "That session was not found. It may have been deleted." }, 404);
  void warmCodingSession(person, id);
  return c.json({ ok: true as const }, 202);
});

const trailR = createRoute({
  method: "get", path: "/{id}/events", tags: ["Code"], summary: "The person's audit trail for the session", middleware: [requireAuth] as const,
  request: { params: sessionIdParam },
  responses: { 200: { content: { "application/json": { schema: z.array(CodingEvent) } }, description: "Oldest first. Owner only." }, ...errorResponses(errors) },
});
codingSessionsRoutes.openapi(trailR, (c) => {
  const person = c.get("person"); const id = c.req.valid("param").id;
  const refusal = codingSessionRefusal(person); if (refusal) return c.json({ error: refusal }, 403);
  if (!getCodingSession(person, id)) return c.json({ error: "That session was not found. It may have been deleted." }, 404);
  return c.json(listCodingEvents(person.id, id), 200);
});

const commitsR = createRoute({
  method: "get", path: "/{id}/commits", tags: ["Code"], summary: "The last 50 commits of the session's branch, newest first (read only, from a clean copy, credentials removed)", middleware: [requireAuth] as const,
  request: { params: sessionIdParam },
  responses: { 200: { content: { "application/json": { schema: z.object({ available: z.boolean(), commits: z.array(z.object({ id: z.string(), subject: z.string(), author: z.string(), at: z.string() })) }) } }, description: "Not available when the session has no branch to read." }, ...errorResponses(errors) },
});
codingSessionsRoutes.openapi(commitsR, async (c) => {
  try { c.header("cache-control", "private, no-store"); return c.json(await sessionCommits(c.get("person"), c.req.valid("param").id), 200); } catch (e) { const f = failure(e); if (f) return c.json({ error: f.error }, f.status); throw e; }
});

const commitR = createRoute({
  method: "get", path: "/{id}/commits/{commit}", tags: ["Code"], summary: "One commit's changes on the session's branch (credentials removed, long diffs cut)", middleware: [requireAuth] as const,
  request: { params: z.object({ id: sessionIdParam.shape.id, commit: z.string().regex(/^[0-9a-f]{40}$/) }) },
  responses: { 200: { content: { "application/json": { schema: z.object({ diff: z.string(), truncated: z.boolean() }) } }, description: "Against the commit's first parent." }, ...errorResponses(errors) },
});
codingSessionsRoutes.openapi(commitR, async (c) => {
  const p = c.req.valid("param");
  try { c.header("cache-control", "private, no-store"); return c.json(await sessionCommit(c.get("person"), p.id, p.commit), 200); } catch (e) { const f = failure(e); if (f) return c.json({ error: f.error }, f.status); throw e; }
});

const changesR = createRoute({
  method: "get", path: "/{id}/changes", tags: ["Code"], summary: "The session's changes against its base branch (from a clean copy, hooks off), or since the person's last message", middleware: [requireAuth] as const,
  request: { params: sessionIdParam, query: z.object({ since: z.enum(["last_message"]).optional() }) },
  responses: { 200: { content: { "application/json": { schema: z.object({ available: z.boolean(), files: z.array(z.object({ path: z.string(), additions: z.number(), deletions: z.number(), binary: z.boolean() })), diff: z.string(), truncated: z.boolean() }) } }, description: "Empty when the session has no repository." }, ...errorResponses(errors) },
});
codingSessionsRoutes.openapi(changesR, async (c) => {
  try { return c.json(await sessionChanges(c.get("person"), c.req.valid("param").id, c.req.valid("query").since), 200); } catch (e) { const f = failure(e); if (f) return c.json({ error: f.error }, f.status); throw e; }
});

// P3-FO-16: the session as a Markdown file the owner saves. Plain route like the chat export (a file, not JSON); owner only, redacted, never cached.
codingSessionsRoutes.get("/:id/export", requireAuth, (c) => {
  const id = c.req.param("id");
  if (!sessionIdParam.shape.id.safeParse(id).success) return c.json({ error: "That session was not found. It may have been deleted." }, 404);
  const result = exportCodingSession(c.get("person"), id);
  if (!result.ok) return c.json({ error: result.error }, result.status);
  c.header("Content-Type", result.contentType);
  c.header("Content-Disposition", `attachment; filename="${result.filename}"`);
  c.header("Cache-Control", "private, no-store");
  return c.body(result.body);
});

const handoffR = createRoute({
  method: "get", path: "/{id}/handoff", tags: ["Code"], summary: "A copy to continue on your own computer: the redacted transcript and the committed patch (nothing syncs back)", middleware: [requireAuth] as const,
  request: { params: sessionIdParam },
  responses: { 200: { content: { "application/json": { schema: z.object({ transcript: z.string(), patch: z.string(), left_out: z.array(z.string()), summary: z.string().describe("CODE-09: where the session stands, in plain words; also the top of the transcript.") }) } }, description: "The patch is empty when there is nothing committed." }, ...errorResponses(errors) },
});
codingSessionsRoutes.openapi(handoffR, async (c) => {
  try { c.header("cache-control", "private, no-store"); return c.json(await sessionHandoff(c.get("person"), c.req.valid("param").id), 200); } catch (e) { const f = failure(e); if (f) return c.json({ error: f.error }, f.status); throw e; }
});

const treeR = createRoute({
  method: "get", path: "/{id}/files", tags: ["Code"], summary: "The workspace's file tree (links are never followed, .git is left out)", middleware: [requireAuth] as const,
  request: { params: sessionIdParam },
  responses: { 200: { content: { "application/json": { schema: z.object({ entries: z.array(z.object({ path: z.string(), name: z.string(), depth: z.number(), kind: z.enum(["folder", "file"]) })), truncated: z.boolean() }) } }, description: "Folders and files, depth first." }, ...errorResponses(errors) },
});
codingSessionsRoutes.openapi(treeR, async (c) => {
  try { return c.json(await sessionTree(c.get("person"), c.req.valid("param").id), 200); } catch (e) { const f = failure(e); if (f) return c.json({ error: f.error }, f.status); throw e; }
});

const searchR = createRoute({
  method: "get", path: "/{id}/files/search", tags: ["Code"], summary: "Files whose path holds the words, from the whole folder (names only, links never followed, .git left out, result capped)", middleware: [requireAuth] as const,
  request: { params: sessionIdParam, query: z.object({ q: z.string().trim().min(1).max(200) }) },
  responses: { 200: { content: { "application/json": { schema: z.object({ entries: z.array(z.object({ path: z.string(), name: z.string(), depth: z.number(), kind: z.enum(["folder", "file"]) })), truncated: z.boolean() }) } }, description: "Matching files, shallowest first." }, ...errorResponses(errors) },
});
codingSessionsRoutes.openapi(searchR, async (c) => {
  try { c.header("cache-control", "private, no-store"); return c.json(await sessionFileSearch(c.get("person"), c.req.valid("param").id, c.req.valid("query").q), 200); } catch (e) { const f = failure(e); if (f) return c.json({ error: f.error }, f.status); throw e; }
});

const fileR = createRoute({
  method: "get", path: "/{id}/file", tags: ["Code"], summary: "One text file from the workspace (size-capped, binary refused, credentials removed)", middleware: [requireAuth] as const,
  request: { params: sessionIdParam, query: z.object({ path: z.string().min(1).max(500) }) },
  responses: { 200: { content: { "application/json": { schema: z.object({ path: z.string(), resolved: z.string().describe("Where the file really is inside the folder; differs from `path` when a folder link points elsewhere."), content: z.string() }) } }, description: "The file." }, ...errorResponses(errors) },
});
codingSessionsRoutes.openapi(fileR, async (c) => {
  try { return c.json(await sessionFile(c.get("person"), c.req.valid("param").id, c.req.valid("query").path), 200); } catch (e) { const f = failure(e); if (f) return c.json({ error: f.error }, f.status); throw e; }
});

// Code file panel: the same gate and folder guard as the view read above, served as a file to save (a plain route like the export: a file, not JSON).
// Text only, credentials removed, never run in the app's origin, never cached.
codingSessionsRoutes.get("/:id/file/download", requireAuth, async (c) => {
  const id = c.req.param("id");
  const path = c.req.query("path") ?? "";
  if (!sessionIdParam.shape.id.safeParse(id).success) return c.json({ error: "That session was not found. It may have been deleted." }, 404);
  if (!path || path.length > 500) return c.json({ error: "Pick a file to download, then try again." }, 400);
  try {
    const { filename, content } = await sessionDownload(c.get("person"), id, path);
    c.header("Content-Type", "text/plain; charset=utf-8");
    c.header("Content-Disposition", `attachment; filename="${filename.replace(/[^\x20-\x7e]|["\\]/g, "_")}"; filename*=UTF-8''${encodeURIComponent(filename).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)}`);
    c.header("X-Content-Type-Options", "nosniff");
    c.header("Content-Security-Policy", "default-src 'none'; sandbox");
    c.header("Cache-Control", "private, no-store");
    return c.body(content);
  } catch (e) { const f = failure(e); if (f) return c.json({ error: f.error }, f.status); throw e; }
});

// Pictures, PDF and HTML for the file panel (lib/codingFilePreview.ts): a plain route, since it answers bytes. Closed type list, never sniffed, sandboxed, never cached.
codingSessionsRoutes.get("/:id/file/preview", requireAuth, async (c) => {
  const id = c.req.param("id");
  const path = c.req.query("path") ?? "";
  if (!sessionIdParam.shape.id.safeParse(id).success) return c.json({ error: "That session was not found. It may have been deleted." }, 404);
  if (!path || path.length > 500) return c.json({ error: "Pick a file to look at, then try again." }, 400);
  try {
    const { type, body } = await sessionPreview(c.get("person"), id, path);
    c.header("Content-Type", type);
    c.header("X-Content-Type-Options", "nosniff");
    c.header("Content-Security-Policy", "default-src 'none'; sandbox");
    c.header("Cross-Origin-Resource-Policy", "same-origin");
    c.header("Cache-Control", "private, no-store");
    return c.body(body as string);
  } catch (e) { const f = failure(e); if (f) return c.json({ error: f.error }, f.status); throw e; }
});

const contextR = createRoute({
  method: "get", path: "/{id}/context", tags: ["Code"], summary: "How full the session's context is (engine numbers, or text size divided by four) and the model's window when the Stack reports one", middleware: [requireAuth] as const,
  request: { params: sessionIdParam },
  responses: { 200: { content: { "application/json": { schema: z.object({ used_tokens: z.number(), window_tokens: z.number().nullable(), source: z.enum(["engine", "estimate"]), model_name: z.string().nullable() }) } }, description: "Token figures." }, ...errorResponses(errors) },
});
codingSessionsRoutes.openapi(contextR, async (c) => {
  try { return c.json(await sessionContext(c.get("person"), c.req.valid("param").id), 200); } catch (e) { const f = failure(e); if (f) return c.json({ error: f.error }, f.status); throw e; }
});

const nextR = createRoute({
  method: "post", path: "/{id}/next-suggestion", tags: ["Code"], summary: "The message the person is likely to send next, from the last exchange (adults only; null when there is nothing to offer)", middleware: [requireAuth] as const,
  request: { params: sessionIdParam },
  responses: { 200: { content: { "application/json": { schema: z.object({ suggestion: z.string().nullable() }) } }, description: "The suggestion, or null." }, ...errorResponses(errors) },
});
codingSessionsRoutes.openapi(nextR, async (c) => {
  const person = c.get("person");
  const id = c.req.valid("param").id;
  if (!getSessionRow(person.id, id)) return c.json({ error: "There is no session like that." }, 404);
  if (speakerAgeBand(person, new Date()) !== "adult" || activeTurnOf(id)) return c.json({ suggestion: null }, 200);
  const recent = pageCodingMessages(person.id, id, undefined, 20).messages;
  const said = (role: "user" | "agent") => {
    const message = recent.findLast((m) => m.role === role && m.parts.some((p) => p.type === "text" && !("author" in p && p.author)));
    return message ? message.parts.flatMap((p) => (p.type === "text" && !("author" in p && p.author) ? [String(p.text)] : [])).join("\n") : "";
  };
  const user = said("user"), agent = said("agent");
  return c.json({ suggestion: user && agent ? await generateNextCodeMessage(user, agent) : null }, 200);
});

const compactR = createRoute({
  method: "post", path: "/{id}/compact", tags: ["Code"], summary: "Compact the earlier part of this thread, keeping the latest messages", middleware: [requireAuth] as const,
  request: { params: sessionIdParam, body: { content: { "application/json": { schema: z.object({ keep_last: z.number().int().min(1).max(20).optional() }) } } } },
  responses: { 200: { content: { "application/json": { schema: z.object({ message: z.string() }) } }, description: "Compaction result." }, ...errorResponses(errors) },
});
codingSessionsRoutes.openapi(compactR, async (c) => {
  try { return c.json(await compactCodingSession(c.get("person"), c.req.valid("param").id, c.req.valid("json")?.keep_last), 200); } catch (e) { const f = failure(e); if (f) return c.json({ error: f.error }, f.status); throw e; }
});

const uploadR = createRoute({
  method: "post", path: "/{id}/upload", tags: ["Code"], summary: "Add one file to the session's workspace (uploads folder; size and type capped, text scanned for credentials, never overwrites)", middleware: [requireAuth] as const,
  request: { params: sessionIdParam, body: { content: { "multipart/form-data": { schema: z.object({ file: z.any() }) } } } },
  responses: { 201: { content: { "application/json": { schema: z.object({ path: z.string(), bytes: z.number() }) } }, description: "Where the file now is, relative to the workspace." }, ...errorResponses(errors) },
});
codingSessionsRoutes.openapi(uploadR, async (c) => {
  try {
    const form = await c.req.formData(); const file = form.get("file");
    if (!(file instanceof File)) return c.json({ error: "No file came with that request. Choose a file and try again." }, 400);
    return c.json(await uploadToWorkspace(c.get("person"), c.req.valid("param").id, file.name, new Uint8Array(await file.arrayBuffer())), 201);
  } catch (e) { const f = failure(e); if (f) return c.json({ error: f.error }, f.status); throw e; }
});

const stopR = createRoute({
  method: "post", path: "/{id}/stop", tags: ["Code"], summary: "Stop: cancels a queued turn, aborts a running one, clears the message queue", middleware: [requireAuth] as const,
  request: { params: sessionIdParam },
  responses: { 200: { content: { "application/json": { schema: okBody } }, description: "Stopped." }, ...errorResponses(errors) },
});
codingSessionsRoutes.openapi(stopR, (c) => stopCodingSession(c.get("person"), c.req.valid("param").id, { keepQueue: true }) ? c.json({ ok: true as const }, 200) : c.json({ error: "That session was not found. It may have been deleted." }, 404));

const backgroundRow = z.object({ id: z.string(), name: z.string(), description: z.string().nullable(), monitor: z.boolean(), can_stop: z.boolean() });
const backgroundR = createRoute({
  method: "get", path: "/{id}/background", tags: ["Code"], summary: "The commands, servers and monitors the running turn has in the background", middleware: [requireAuth] as const,
  request: { params: sessionIdParam },
  responses: { 200: { content: { "application/json": { schema: z.array(backgroundRow) } }, description: "Empty when nothing runs. The list ends with the turn." }, ...errorResponses(errors) },
});
codingSessionsRoutes.openapi(backgroundR, (c) => {
  const person = c.get("person"); const id = c.req.valid("param").id;
  const refusal = codingSessionRefusal(person); if (refusal) return c.json({ error: refusal }, 403);
  if (!getCodingSession(person, id)) return c.json({ error: "That session was not found. It may have been deleted." }, 404);
  return c.json(listBackground(id), 200);
});

const stopBackgroundR = createRoute({
  method: "post", path: "/{id}/background/{task}/stop", tags: ["Code"], summary: "Stops one background command; the turn keeps running", middleware: [requireAuth] as const,
  request: { params: sessionIdParam.extend({ task: z.string().min(1).max(200) }) },
  responses: { 200: { content: { "application/json": { schema: okBody } }, description: "Stopped." }, ...errorResponses(errors) },
});
codingSessionsRoutes.openapi(stopBackgroundR, async (c) => {
  const person = c.get("person"); const { id, task } = c.req.valid("param");
  const refusal = codingSessionRefusal(person); if (refusal) return c.json({ error: refusal }, 403);
  if (!getCodingSession(person, id)) return c.json({ error: "That session was not found. It may have been deleted." }, 404);
  const outcome = await stopBackground(id, task);
  if (outcome === "stopped") return c.json({ ok: true as const }, 200);
  if (outcome === "gone") return c.json({ error: "That command already ended. Look at the list again." }, 404);
  return c.json({ error: "That command did not stop. Stop the whole reply instead." }, 409);
});

const deleteR = createRoute({
  method: "delete", path: "/{id}", tags: ["Code"], summary: "Delete a session: it moves to the household Trash for 30 days and POST /api/trash/coding_session/{id}/restore brings it back", middleware: [requireAuth] as const,
  request: { params: sessionIdParam },
  responses: { 200: { content: { "application/json": { schema: okBody } }, description: "Deleted." }, ...errorResponses(errors) },
});
codingSessionsRoutes.openapi(deleteR, async (c) => {
  const id = c.req.valid("param").id;
  if (!(await deleteCodingSession(c.get("person"), id))) return c.json({ error: "That session was not found. It may have been deleted." }, 404);
  // W3-G: the allowances go with the session, so restoring the record starts with a clean sheet.
  dropAllowancesFor(id);
  return c.json({ ok: true as const }, 200);
});

/** W3-G: what this session already allows. Owner only; another person gets the same not-found as a missing session (rule 6a). */
const allowanceRow = z.object({ id: z.string(), effect: z.string(), detail: z.string() });
const allowancesR = createRoute({
  method: "get", path: "/{id}/allowances", tags: ["Code"], summary: "What the session already allows for commands and file writes",
  middleware: [requireAuth] as const,
  request: { params: sessionIdParam },
  responses: { 200: { content: { "application/json": { schema: z.array(allowanceRow) } }, description: "Oldest first, credentials removed. Empty when nothing is allowed yet." }, ...errorResponses(errors) },
});
codingSessionsRoutes.openapi(allowancesR, (c) => {
  const person = c.get("person"); const id = c.req.valid("param").id;
  const refusal = codingSessionRefusal(person); if (refusal) return c.json({ error: refusal }, 403);
  if (!getCodingSession(person, id)) return c.json({ error: "That session was not found. It may have been deleted." }, 404);
  return c.json(listAllowances(id), 200);
});

const removeAllowanceR = createRoute({
  method: "delete", path: "/{id}/allowances/{allowance}", tags: ["Code"], summary: "Take one allowance back, so the same ask shows a card again",
  middleware: [requireAuth] as const,
  request: { params: z.object({ id: sessionIdParam.shape.id, allowance: z.string().regex(/^callow-[a-z0-9]+$/) }) },
  responses: { 200: { content: { "application/json": { schema: okBody } }, description: "Taken back." }, ...errorResponses(errors) },
});
codingSessionsRoutes.openapi(removeAllowanceR, (c) => {
  const person = c.get("person"); const p = c.req.valid("param");
  const refusal = codingSessionRefusal(person); if (refusal) return c.json({ error: refusal }, 403);
  if (!getCodingSession(person, p.id)) return c.json({ error: "That session was not found. It may have been deleted." }, 404);
  return removeAllowance(p.id, p.allowance, person.id) ? c.json({ ok: true as const }, 200) : c.json({ error: "That allowance is not on the list any more. Open the sheet again to see what stands." }, 404);
});

const answerR = createRoute({
  method: "post", path: "/{id}/requests/{request}", tags: ["Code"], summary: "Answer a held request from the agent (allow or deny), and how long an allow lasts",
  middleware: [requireAuth] as const,
  request: { params: z.object({ id: sessionIdParam.shape.id, request: z.string().regex(/^creq-[a-z0-9]+$/) }), body: { content: { "application/json": { schema: z.object({ answer: z.enum(["allow", "deny"]), scope: z.enum(["once", "session"]).default("once"), instead: z.string().trim().max(2000).optional() }).strict() } } } },
  responses: { 200: { content: { "application/json": { schema: okBody } }, description: "Answered." }, ...errorResponses(errors) },
});
codingSessionsRoutes.openapi(answerR, (c) => {
  const p = c.req.valid("param");
  try { answerHostRequest(c.get("person"), p.id, p.request, c.req.valid("json").answer, c.req.valid("json").scope, c.req.valid("json").instead); return c.json({ ok: true as const }, 200); } catch (e) { const f = failure(e); if (f) return c.json({ error: f.error }, f.status); throw e; }
});

/** W2-A: the person answers one of the agent's numbered questions. The answer goes out as the next message, so queueing and limits apply. */
const questionR = createRoute({
  method: "post", path: "/{id}/questions/{request}", tags: ["Code"], summary: "Answer one of the agent's numbered questions", middleware: [requireAuth] as const,
  request: { params: z.object({ id: sessionIdParam.shape.id, request: z.string().regex(/^creq-[a-z0-9]+$/) }), body: { content: { "application/json": { schema: z.object({ answer: z.string().trim().min(1).max(200_000) }).strict() } } } },
  responses: {
    202: { content: { "application/json": { schema: z.object({ turn_id: z.string().optional(), tier: Tier.optional(), queued_message_id: z.string().optional(), position: z.number().optional() }) } }, description: "A turn started or queued, or the answer waits in the session's queue." },
    ...errorResponses(errors),
  },
});
codingSessionsRoutes.openapi(questionR, (c) => {
  const p = c.req.valid("param");
  try { return c.json(answerQuestion(c.get("person"), p.id, p.request, c.req.valid("json").answer), 202); } catch (e) { const f = failure(e); if (f) return c.json({ error: f.error }, f.status); throw e; }
});

/** W2-I: the person marks one of the agent's review requests reviewed. With a reply it goes out as the next message through the existing send path, so queueing and limits apply. Owner only. */
const reviewR = createRoute({
  method: "post", path: "/{id}/reviews/{request}", tags: ["Code"], summary: "Mark one of the agent's review requests reviewed, with an optional reply", middleware: [requireAuth] as const,
  request: { params: z.object({ id: sessionIdParam.shape.id, request: z.string().regex(/^creq-[a-z0-9]+$/) }), body: { content: { "application/json": { schema: z.object({ reply: z.string().trim().min(1).max(200_000).optional() }).strict() } } } },
  responses: {
    202: { content: { "application/json": { schema: z.object({ done: z.boolean(), turn_id: z.string().optional(), tier: Tier.optional(), queued_message_id: z.string().optional(), position: z.number().optional() }) } }, description: "Marked reviewed, and a reply started a turn or joined the message queue." },
    ...errorResponses(errors),
  },
});
codingSessionsRoutes.openapi(reviewR, (c) => {
  const p = c.req.valid("param");
  try {
    requireCodingAccess(c.get("person"));
    assertReviewWaiting(c.get("person").id, p.id, p.request);
    const reply = c.req.valid("json").reply;
    // The reply goes first: if it cannot be sent (too many waiting), the review stays waiting and nothing is lost.
    const sent = reply === undefined ? {} : sendMessage(c.get("person"), p.id, reply);
    markReviewDone(c.get("person").id, p.id, p.request);
    return c.json({ done: true, ...sent }, 202);
  } catch (e) { const f = failure(e); if (f) return c.json({ error: f.error }, f.status); throw e; }
});

const cancelQueuedR = createRoute({
  method: "delete", path: "/{id}/queue/{message}", tags: ["Code"], summary: "Take back a queued message", middleware: [requireAuth] as const,
  request: { params: z.object({ id: sessionIdParam.shape.id, message: z.string().regex(/^cqm-[a-z0-9]+$/) }) },
  responses: { 200: { content: { "application/json": { schema: okBody } }, description: "Taken back." }, ...errorResponses(errors) },
});
codingSessionsRoutes.openapi(cancelQueuedR, (c) => {
  const p = c.req.valid("param");
  return cancelQueuedMessage(c.get("person"), p.id, p.message) ? c.json({ ok: true as const }, 200) : c.json({ error: "That message is not waiting any more." }, 404);
});

/** W2-F: Send now. The message moves to the front of the queue; a running turn stops at its next completed tool event and the message runs next. */
const sendNowR = createRoute({
  method: "post", path: "/{id}/queue/{message}/now", tags: ["Code"], summary: "Send a waiting message ahead of the run in flight", middleware: [requireAuth] as const,
  request: { params: z.object({ id: sessionIdParam.shape.id, message: z.string().regex(/^cqm-[a-z0-9]+$/) }) },
  responses: { 200: { content: { "application/json": { schema: okBody } }, description: "The message leads the queue; the running turn stops at its next tool step." }, ...errorResponses(errors) },
});
codingSessionsRoutes.openapi(sendNowR, (c) => {
  const p = c.req.valid("param");
  try { sendNow(c.get("person"), p.id, p.message); return c.json({ ok: true as const }, 200); } catch (e) { const f = failure(e); if (f) return c.json({ error: f.error }, f.status); throw e; }
});

const pushR = createRoute({
  method: "post", path: "/{id}/push", tags: ["Code"], summary: "Push the session's own branch after the secret check (the person's confirmation)", middleware: [requireAuth] as const,
  request: { params: sessionIdParam, body: { content: { "application/json": { schema: z.object({ confirm: z.boolean() }).strict() } } } },
  responses: { 200: { content: { "application/json": { schema: okBody } }, description: "Pushed." }, ...errorResponses(errors) },
});
codingSessionsRoutes.openapi(pushR, async (c) => {
  try { await pushCodingSession(c.get("person"), c.req.valid("param").id, c.req.valid("json").confirm); noteBranchPushed(c.get("person"), { sessionId: c.req.valid("param").id }); return c.json({ ok: true as const }, 200); } catch (e) { const f = failure(e); if (f) return c.json({ error: f.error }, f.status); throw e; }
});

const undoPreviewR = createRoute({
  method: "get", path: "/{id}/undo/preview", tags: ["Code"], summary: "What Undo would change; nothing is touched", middleware: [requireAuth] as const,
  request: { params: sessionIdParam, query: z.object({ checkpoint_id: z.string() }) },
  responses: { 200: { content: { "application/json": { schema: z.object({ available: z.boolean(), files: z.array(z.string()), count: z.number() }) } }, description: "The files; available is false when the engine cannot list them." }, ...errorResponses(errors) },
});
codingSessionsRoutes.openapi(undoPreviewR, async (c) => {
  try { return c.json(await previewUndo(c.get("person"), c.req.valid("param").id, c.req.valid("query").checkpoint_id), 200); } catch (e) { const f = failure(e); if (f) return c.json({ error: f.error }, f.status); throw e; }
});

const undoR = createRoute({
  method: "post", path: "/{id}/undo", tags: ["Code"], summary: "Undo on a receipt: restore a checkpoint", middleware: [requireAuth] as const,
  request: { params: sessionIdParam, body: { content: { "application/json": { schema: z.object({ checkpoint_id: z.string() }).strict() } } } },
  responses: { 200: { content: { "application/json": { schema: okBody } }, description: "Restored." }, ...errorResponses(errors) },
});
codingSessionsRoutes.openapi(undoR, async (c) => {
  try { await undoToCheckpoint(c.get("person"), c.req.valid("param").id, c.req.valid("json").checkpoint_id); return c.json({ ok: true as const }, 200); } catch (e) { const f = failure(e); if (f) return c.json({ error: f.error }, f.status); throw e; }
});

/** CODE-REWIND-01 (docs/design/code-rewind-fork-2026-12-26.md): rewind to one of the person's own messages, undo that, and fork a new chat from it. Each is the person's tap and needs `confirm: true`. */
const rewindBody = z.object({ message_id: z.string().min(1).max(80), confirm: z.literal(true) }).strict();
const rewindR = createRoute({
  method: "post", path: "/{id}/rewind", tags: ["Code"], summary: "Put the files back as they were before one of your messages; the thread keeps every turn", middleware: [requireAuth] as const,
  request: { params: sessionIdParam, body: { content: { "application/json": { schema: rewindBody } } } },
  responses: { 200: { content: { "application/json": { schema: z.object({ marker_id: z.string(), prefill: z.string(), safety_checkpoint_id: z.string().nullable() }) } }, description: "Rewound. `prefill` is the message's words, for the composer." }, ...errorResponses(errors) },
});
codingSessionsRoutes.openapi(rewindR, async (c) => {
  try { const b = c.req.valid("json"); return c.json(await rewindToMessage(c.get("person"), c.req.valid("param").id, b.message_id, { confirm: b.confirm }), 200); } catch (e) { const f = failure(e); if (f) return c.json({ error: f.error }, f.status); throw e; }
});
const previewRewindR = createRoute({
  method: "post", path: "/{id}/rewind/preview", tags: ["Code"], summary: "The files a rewind to one of your messages would change; nothing is touched", middleware: [requireAuth] as const,
  request: { params: sessionIdParam, body: { content: { "application/json": { schema: z.object({ message_id: z.string().min(1).max(80) }).strict() } } } },
  responses: { 200: { content: { "application/json": { schema: z.object({ files: z.array(z.string()), count: z.number(), thread_only: z.boolean() }) } }, description: "The file list (at most 200 names) and the count; `thread_only` means no file would change." }, ...errorResponses(errors) },
});
codingSessionsRoutes.openapi(previewRewindR, async (c) => {
  try { return c.json(await previewRewind(c.get("person"), c.req.valid("param").id, c.req.valid("json").message_id), 200); } catch (e) { const f = failure(e); if (f) return c.json({ error: f.error }, f.status); throw e; }
});
const undoRewindR = createRoute({
  method: "post", path: "/{id}/rewind/undo", tags: ["Code"], summary: "Undo a rewind: the files and the whole thread come back", middleware: [requireAuth] as const,
  request: { params: sessionIdParam, body: { content: { "application/json": { schema: z.object({ marker_id: z.string().min(1).max(80), confirm: z.literal(true) }).strict() } } } },
  responses: { 200: { content: { "application/json": { schema: z.object({ marker_id: z.string() }) } }, description: "Undone." }, ...errorResponses(errors) },
});
codingSessionsRoutes.openapi(undoRewindR, async (c) => {
  try { const b = c.req.valid("json"); return c.json(await undoRewind(c.get("person"), c.req.valid("param").id, b.marker_id, { confirm: b.confirm }), 200); } catch (e) { const f = failure(e); if (f) return c.json({ error: f.error }, f.status); throw e; }
});
const forkR = createRoute({
  method: "post", path: "/{id}/fork", tags: ["Code"], summary: "Start a new chat and branch from the files before one of your messages; this chat stays as it is", middleware: [requireAuth] as const,
  request: { params: sessionIdParam, body: { content: { "application/json": { schema: rewindBody } } } },
  responses: { 200: { content: { "application/json": { schema: z.object({ session_id: z.string(), prefill: z.string() }) } }, description: "Forked. `prefill` is the message's words, for the new chat's composer." }, ...errorResponses(errors) },
});
codingSessionsRoutes.openapi(forkR, async (c) => {
  try { const b = c.req.valid("json"); return c.json(await forkFromMessage(c.get("person"), c.req.valid("param").id, b.message_id, { confirm: b.confirm }), 200); } catch (e) { const f = failure(e); if (f) return c.json({ error: f.error }, f.status); throw e; }
});

/** "Apply to folder": a hub folder session's copy goes back into the person's own folder. Own session only; an unknown or foreign id is the same not-found. */
const applyPlanBody = z.object({ added: z.array(z.string()), modified: z.array(z.string()), deleted: z.array(z.string()), applied: z.boolean() });
/** The two apply POSTs run from the person's own browser session. A paired device's session has no session key (routes/codingTerminal.ts checks the same way). */
const deviceRefusalLine = (cookie: string | undefined): string | null =>
  sessionKeyOf(cookie) === null ? "A paired device cannot apply into a folder. Do it from the app on your own screen." : null;

const applyPlanR = createRoute({
  method: "get", path: "/{id}/apply", tags: ["Code"], summary: "What applying this session's copy into your folder would change, and whether an apply already ran", middleware: [requireAuth] as const,
  request: { params: sessionIdParam },
  responses: { 200: { content: { "application/json": { schema: applyPlanBody } }, description: "The three lists plus whether a finished apply sits behind them." }, ...errorResponses(errors) },
});
codingSessionsRoutes.openapi(applyPlanR, async (c) => {
  try { return c.json(await applyPlanFor(c.get("person").id, c.req.valid("param").id), 200); } catch (e) { const f = failure(e); if (f) return c.json({ error: f.error }, f.status); throw e; }
});

const applyR = createRoute({
  method: "post", path: "/{id}/apply", tags: ["Code"], summary: "Write the session's changes into the person's folder", middleware: [requireAuth] as const,
  request: { params: sessionIdParam },
  responses: { ...errorResponses(errors), 200: { content: { "application/json": { schema: applyPlanBody } }, description: "Applied, with what changed." }, 409: { content: { "application/json": { schema: z.object({ error: z.string(), files: z.array(z.string()).optional() }) } }, description: "The apply refused; the files that caused it are named." } },
});
codingSessionsRoutes.openapi(applyR, async (c) => {
  const device = deviceRefusalLine(getCookie(c, "session")); if (device) return c.json({ error: device }, 403);
  try { return c.json(await applyFor(c.get("person").id, c.req.valid("param").id), 200); }
  catch (e) {
    if (e instanceof ApplyRefusal) return c.json({ error: e.message, files: e.files }, 409);
    const f = failure(e); if (f) return c.json({ error: f.error }, f.status); throw e;
  }
});

const applyUndoR = createRoute({
  method: "post", path: "/{id}/apply/undo", tags: ["Code"], summary: "Put the folder back the way the last finished apply left it", middleware: [requireAuth] as const,
  request: { params: sessionIdParam },
  responses: { ...errorResponses(errors), 200: { content: { "application/json": { schema: okBody } }, description: "Restored." }, 409: { content: { "application/json": { schema: z.object({ error: z.string(), files: z.array(z.string()).optional() }) } }, description: "The undo refused; the files that caused it are named." } },
});
codingSessionsRoutes.openapi(applyUndoR, async (c) => {
  const device = deviceRefusalLine(getCookie(c, "session")); if (device) return c.json({ error: device }, 403);
  try { await undoFor(c.get("person").id, c.req.valid("param").id); return c.json({ ok: true as const }, 200); }
  catch (e) {
    if (e instanceof ApplyRefusal) return c.json({ error: e.message, files: e.files }, 409);
    const f = failure(e); if (f) return c.json({ error: f.error }, f.status); throw e;
  }
});


// CODE-UI-04 (AV7): the project note a session's agent saved, for the Notes tab: read it, undo the last save, or remove it. The note belongs to the
// person and the session's project (folder or repository); a session with no project has no note.
const NoteView = z.object({ project: z.string().nullable(), note: z.object({ text: z.string(), updated_at: z.string() }).nullable() });
function noteViewFor(personId: string, sessionId: string): { project: string | null; note: { text: string; updated_at: string } | null } | null {
  const row = getSessionRow(personId, sessionId);
  if (!row) return null;
  const project = projectKeyOf(row.repo as { kind?: string; path?: string | null; url?: string | null } | null | undefined);
  if (!project) return { project: null, note: null };
  const live = getProjectNote(personId, project);
  return { project, note: live ? { text: live.text, updated_at: live.updated_at } : null };
}
const noteR = createRoute({
  method: "get", path: "/{id}/note", tags: ["Code"], summary: "The project note this session's project carries into new sessions", middleware: [requireAuth] as const,
  request: { params: sessionIdParam },
  responses: { 200: { content: { "application/json": { schema: NoteView } }, description: "The note, or null when there is none." }, ...errorResponses(errors) },
});
codingSessionsRoutes.openapi(noteR, (c) => {
  const view = noteViewFor(c.get("person").id, c.req.valid("param").id);
  return view ? c.json(view, 200) : c.json({ error: "That session was not found." }, 404);
});
const noteUndoR = createRoute({
  method: "post", path: "/{id}/note/undo", tags: ["Code"], summary: "Put back the project note as it was before its last save", middleware: [requireAuth] as const,
  request: { params: sessionIdParam },
  responses: { 200: { content: { "application/json": { schema: NoteView } }, description: "The note as it is now." }, ...errorResponses(errors) },
});
codingSessionsRoutes.openapi(noteUndoR, (c) => {
  const personId = c.get("person").id, id = c.req.valid("param").id;
  const view = noteViewFor(personId, id);
  if (!view) return c.json({ error: "That session was not found." }, 404);
  if (view.project) undoProjectNote(personId, view.project);
  return c.json(noteViewFor(personId, id)!, 200);
});
const noteRemoveR = createRoute({
  method: "delete", path: "/{id}/note", tags: ["Code"], summary: "Remove the project note so new sessions start without it", middleware: [requireAuth] as const,
  request: { params: sessionIdParam },
  responses: { 200: { content: { "application/json": { schema: NoteView } }, description: "The note is gone." }, ...errorResponses(errors) },
});
codingSessionsRoutes.openapi(noteRemoveR, (c) => {
  const personId = c.get("person").id, id = c.req.valid("param").id;
  const view = noteViewFor(personId, id);
  if (!view) return c.json({ error: "That session was not found." }, 404);
  if (view.project) removeProjectNote(personId, view.project);
  return c.json(noteViewFor(personId, id)!, 200);
});

// CODE-PR-05: the two taps on a failed-checks card. Fix it needs `confirm: true` (only a person's own request starts the fix turn, through submitTurn); both are the owner's, adults only.
const checksFixR = createRoute({
  method: "post", path: "/{id}/checks/fix", tags: ["Code"], summary: "Fix it: send the failing checks to the session as one normal turn (the person's confirmation)", middleware: [requireAuth] as const,
  request: { params: sessionIdParam, body: { content: { "application/json": { schema: z.object({ confirm: z.literal(true) }).strict() } }, required: true } },
  responses: { 200: { content: { "application/json": { schema: z.object({ turn_id: z.string() }) } }, description: "The fix turn was queued." }, ...errorResponses(errors) },
});
codingSessionsRoutes.openapi(checksFixR, (c) => {
  try { return c.json(fixFailedChecks(c.get("person"), c.req.valid("param").id), 200); } catch (e) { const f = failure(e); if (f) return c.json({ error: f.error }, f.status); throw e; }
});
const checksDismissR = createRoute({
  method: "post", path: "/{id}/checks/dismiss", tags: ["Code"], summary: "Not now: keep the failed-checks card and clear the waiting state", middleware: [requireAuth] as const,
  request: { params: sessionIdParam },
  responses: { 200: { content: { "application/json": { schema: z.object({ ok: z.literal(true) }) } }, description: "The card was set aside." }, ...errorResponses(errors) },
});
codingSessionsRoutes.openapi(checksDismissR, (c) => {
  try { dismissChecksCard(c.get("person"), c.req.valid("param").id); return c.json({ ok: true as const }, 200); } catch (e) { const f = failure(e); if (f) return c.json({ error: f.error }, f.status); throw e; }
});

const checksRecheckR = createRoute({
  method: "post", path: "/{id}/checks/recheck", tags: ["Code"], summary: "Check again: watch the pull request's checks again now (paced by the git host bucket)", middleware: [requireAuth] as const,
  request: { params: sessionIdParam },
  responses: { 200: { content: { "application/json": { schema: z.object({ ok: z.literal(true) }) } }, description: "Watching again." }, ...errorResponses(errors) },
});
codingSessionsRoutes.openapi(checksRecheckR, (c) => {
  try {
    if (!checkAgain(c.get("person"), c.req.valid("param").id)) return c.json({ error: "This session has no open pull request to check. Open one from the session first." }, 404);
    return c.json({ ok: true as const }, 200);
  } catch (e) { const f = failure(e); if (f) return c.json({ error: f.error }, f.status); throw e; }
});
// CODE-PR-07: "Fix failing checks by itself". Off by default; only the owning adult's own request with `confirm: true` turns it on for this one session (never the model or a tool call).
const autoFixOn = z.object({ enabled: z.boolean() });
const autoFixResponses = { 200: { content: { "application/json": { schema: autoFixOn } }, description: "Whether Fix by itself is on for this session." }, ...errorResponses(errors) };
const autoFixOnR = createRoute({
  method: "post", path: "/{id}/checks/auto-fix", tags: ["Code"], summary: "Turn on Fix by itself for this session (the owner's confirmation; never pushes)", middleware: [requireAuth] as const,
  request: { params: sessionIdParam, body: { content: { "application/json": { schema: z.object({ confirm: z.literal(true) }).strict() } }, required: true } }, responses: autoFixResponses,
});
codingSessionsRoutes.openapi(autoFixOnR, (c) => {
  try { return c.json(enableAutoFix(c.get("person"), c.req.valid("param").id, c.req.valid("json").confirm), 200); } catch (e) { const f = failure(e); if (f) return c.json({ error: f.error }, f.status); throw e; }
});
const autoFixOffR = createRoute({
  method: "delete", path: "/{id}/checks/auto-fix", tags: ["Code"], summary: "Turn off Fix by itself for this session", middleware: [requireAuth] as const,
  request: { params: sessionIdParam }, responses: autoFixResponses,
});
codingSessionsRoutes.openapi(autoFixOffR, (c) => {
  try { return c.json(disableAutoFix(c.get("person"), c.req.valid("param").id), 200); } catch (e) { const f = failure(e); if (f) return c.json({ error: f.error }, f.status); throw e; }
});
const autoFixGetR = createRoute({
  method: "get", path: "/{id}/checks/auto-fix", tags: ["Code"], summary: "Whether Fix by itself is on for this session", middleware: [requireAuth] as const,
  request: { params: sessionIdParam }, responses: autoFixResponses,
});
codingSessionsRoutes.openapi(autoFixGetR, (c) => {
  try { return c.json(autoFixState(c.get("person"), c.req.valid("param").id), 200); } catch (e) { const f = failure(e); if (f) return c.json({ error: f.error }, f.status); throw e; }
});
// CODE-PR-08: the git host's review comments for the session's stored pull request, for the Changes tab. Read only; the owning adult only; the host's words are plain text.
const reviewCommentsR = createRoute({
  method: "get", path: "/{id}/review-comments", tags: ["Code"], summary: "The git host's review comments on this session's pull request (read only, plain text, bounded)", middleware: [requireAuth] as const,
  request: { params: sessionIdParam },
  responses: { 200: { content: { "application/json": { schema: z.object({
    comments: z.array(z.object({ path: z.string(), line: z.number().nullable(), side: z.enum(["left", "right"]), author: z.string(), body: z.string().describe("Plain text from the host. Never render it as HTML or markdown."), created_at: z.string(), resolved: z.boolean(), outdated: z.boolean() })),
    message: z.string().nullable().describe("One sentence when the host could not be read, else null."),
    partial: z.boolean().optional().describe("True when some comments were read and a later call failed."),
  }) } }, description: "The comments, oldest first." }, ...errorResponses(errors) },
});
codingSessionsRoutes.openapi(reviewCommentsR, async (c) => {
  try { c.header("Cache-Control", "private, no-store"); return c.json(await readReviewComments(c.get("person"), c.req.valid("param").id), 200); } catch (e) { const f = failure(e); if (f) return c.json({ error: f.error }, f.status); throw e; }
});
const prR = createRoute({
  method: "post", path: "/{id}/pull-request", tags: ["Code"], summary: "Open a pull request for the session's branch (the person's confirmation; the secret check runs first)", middleware: [requireAuth] as const,
  request: { params: sessionIdParam, body: { content: { "application/json": { schema: z.object({ confirm: z.boolean(), title: z.string().trim().min(1).max(200).optional(), draft: z.boolean().optional() }).strict() } } } },
  responses: { 201: { content: { "application/json": { schema: z.object({ url: z.string(), number: z.number(), draft: z.boolean() }) } }, description: "The pull request." }, ...errorResponses(errors) },
});
codingSessionsRoutes.openapi(prR, async (c) => {
  try { const b = c.req.valid("json"); const made = await createCodingPullRequest(c.get("person"), c.req.valid("param").id, b); noteBranchPushed(c.get("person"), { sessionId: c.req.valid("param").id }); return c.json(made, 201); } catch (e) { const f = failure(e); if (f) return c.json({ error: f.error }, f.status); throw e; }
});
