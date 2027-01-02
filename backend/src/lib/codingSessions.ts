// CODE-AGENT-01 (first slice) and CODE-TIER-03: the Code session store and its lifecycle (create, list, get, stop, delete). A session record is the
// spec `coding-session`. Its `tier` is the person's stored wish: it survives a restart, and every turn clamps it again and writes the corrected value
// back (`correctStoredTier`). `model_id` is provenance written from the agent's reply, never a choice, and Home never maps a tier to a model (rule E).
// Turns, the queue, the Max lease and the agent live in lib/codingTurns.ts. Rule 6a: nothing here puts a title, repository or path in a log or a job.
import { statusChanged } from "@/lib/codingStatusSignal";
import { effortLevelsKnown } from "@/lib/effortLevels";
import { clearRunningPlanItems } from "@/lib/codingPlan";
import { outsideCredentialReady, outsidePolicyRefusal, outsideSetupLine } from "@/lib/codingOutside";
import { workerOutLine } from "@/lib/codingWorkerOut";
import { and, desc, eq, gt, inArray, isNotNull, isNull, lte, ne, sql } from "drizzle-orm";
import { z } from "zod";
import { CodingSession } from "@maipai/spec/gen/ts/coding-session.js";
import { db, sqlite } from "@/db";
import { codingSessions, people } from "@/db/schema";
import { newCodingSessionId } from "@/lib/id";
import { nextHlc } from "@/lib/hlc";
import { codeAdmission, revokeAllSessionKeys, revokeSessionKeys } from "@/lib/apiKeys";
import { computerOfEnvironment, listOwnComputers } from "@/lib/codingComputers";
import { gitConnectionRefusal, listGitConnections } from "@/lib/gitConnections";
import { authorizeTier, isTier, readSlot, type Tier, type TierChoice } from "@/lib/tiers";
import { missingCodingPiece } from "@/lib/stackCodingPieces";
import { parseStoredRepoPath } from "@/lib/codingImportRoots";
import { appendLogLine } from "@/lib/log";
import { codingFailureLine } from "@/lib/codingFailureCopy";
import { bumpTranscriptGeneration } from "@/lib/codingTranscriptGeneration";
import { appendCodingMessage, countWaitingReviews, errorStopOfNewest, listCodingMessages, questionPartsOf, replaceCodingMessageParts, waitingReviewsOf, type CodingMessageWire } from "@/lib/codingTranscript";
import { listReadContext, readFromPartsPeek, readLastErrorStopFromParts, readQuestionPartsFromParts, type ListReadContext } from "@/lib/codingReadFromParts";
import { pendingRequestsFor } from "@/lib/codingBridge";
import { getHubComputerLabel } from "@/lib/hubIdentity";
import { mirrorSessionToConversation } from "@/lib/codeWorkspaceConversations";
import { trigger } from "@/lib/notifications";
import type { PersonRow } from "@/types";
import { toolAudit } from "@/db/schema";
import { recordToolAudit } from "@/lib/toolAudit";
import { audienceBand, isOutsideAgentAudience } from "@/lib/audience";
import { fullAccessRefusal } from "@/lib/codingFullAccess";
import { childAggregates, type ChildAggregate } from "@/lib/codingChildLinks";
import { pullRequestWireForSession, pullRequestWiresForSessions, type PullRequestWire } from "@/lib/codingPullRequestWire";

type Row = typeof codingSessions.$inferSelect;
/** CODE-UX-01: the spec record plus the owner's own list state. These three are Home's, not shared fields, so they ride beside the spec shape (additive). */
export const CodingSessionListed = CodingSession.extend({
  mode: z.enum(["plan", "ask", "auto_edit", "unattended", "measure_first", "full_access"]),
  state: z.enum(["queued", "starting", "working", "needs_you", "idle", "paused", "done", "failed", "blocked", "archived"]),
  tests: z.object({ exit: z.number().int(), summary: z.string(), command: z.string(), at: z.string().optional() }).nullable(),
  /** The session that started this one, or null for a top-level session. */
  parent_session_id: z.string().nullable(),
  /** Which agent runs it: local, codex, claude_code or claude_helper. */
  agent_kind: z.enum(["local", "codex", "claude_code", "claude_helper", "claude_api"]),
  /** P2-T8: this session's own tokens plus its children's (a child has none of its own children, so it equals `usage`). `usage` itself is never changed by a child. */
  usage_with_children: z.object({ input_tokens: z.number(), output_tokens: z.number() }),
  /** When the owner pinned it, or null. Pinned sessions lead the list, newest pin first. */
  pinned_at: z.string().nullable(),
  /** When the owner archived it, or null. Archived sessions stay out of the default list. */
  archived_at: z.string().nullable(),
  /** The session finished a turn, failed or asked for the owner since the owner last opened it. */
  unread: z.boolean(),
  /** CODE-FIX-01: why the last turn stopped, as a plain sentence with the next step, or null. Set while the session is failed, and after a restart or an open settled it to idle with the reason kept. Retry is offered whenever this is set. */
  failure: z.string().nullable(),
  /** W2-H: why the session waits on the owner, set while it reads needs_you: the question's own text, else the plain line for the held effect. Owner view only (rule 6a). */
  waiting_reason: z.string().nullable(),
  /** P2-T3 gap D: the account the agent signs in with was signed out partway through; the screen says "reconnect your account" (not a generic failure). Clears after a good turn. */
  needs_reconnect: z.boolean(),
  /** W2-I: how many reviews the agent asked for and the owner has not marked reviewed yet. It counts over the whole transcript, whatever state the session is in. */
  reviews_waiting: z.number(),
});
const CodingSessionHomeWire = CodingSession.extend({ mode: z.enum(["plan", "ask", "auto_edit", "unattended", "measure_first", "full_access"]), state: z.enum(["queued", "starting", "working", "needs_you", "idle", "paused", "done", "failed", "blocked", "archived"]), tests: z.object({ exit: z.number().int(), summary: z.string(), command: z.string(), at: z.string().optional() }).nullable() });
export type CodingSessionWire = z.infer<typeof CodingSessionListed>;
export type CodingSessionState = Row["state"];

/** How long a deleted session stays recoverable (a guess, see the slice notes: the design names a trash window but no length). */
/** The reasoning-effort levels the spec session view names (coding-session.effort); a stored effort outside them is not shown there. */
const EFFORT_LEVELS = ["low", "medium", "high", "xhigh", "max"] as const;
export const TRASH_DAYS = 30;

export class CodingSessionError extends Error {
  constructor(readonly code: "not_allowed" | "not_found" | "bad_input" | "busy", message: string) { super(message); }
}

export const CreateCodingSessionInput = z.object({
  title: z.string().trim().min(1).max(120),
  repo: CodingSession.shape.repo,
  /** `computer:<id>` is a paired computer; the record keeps it as `cenv-<id>` (spec coding-session). */
  environment_id: z.string().regex(/^(cenv-[a-z0-9]{6,}|computer:pc[a-z0-9]{6,})$/),
  /** The folder name on a paired computer. Never a path. */
  folder: z.string().max(100).optional(),
  mode: z.enum(["plan", "ask", "auto_edit", "unattended", "measure_first"]).default("ask"),
  /** Who does the work; absent means the local coder. Fixed for the life of the session. */
  worker: z.enum(["local", "claude-code", "codex", "claude-api"]).optional(),
  /** The model and effort the person picked for an outside worker; absent keeps the program's own default. */
  model_id: z.string().max(200).regex(/^[A-Za-z0-9][A-Za-z0-9._:/\[\]-]*$/).optional(),
  effort: z.string().max(60).regex(/^[A-Za-z0-9_-]+$/).optional(),
  /** Absent means the tier the person used last in Code (design 3.2), clamped to what they may run now. */
  tier: z.enum(["standard", "boost", "max"]).optional(),
  network: CodingSession.shape.network.default({ policy: "none", hosts: [] }),
  mounts: CodingSession.shape.mounts,
  /** The second yes for the riskiest modes (CODE-11). Recorded in the audit trail when it is the one that allows. */
  confirm: z.literal("allow").optional(),
}).strict();

/** Why this person may not use Code sessions now, or null. Follows the Coding switch and `use:code`, like git connections; the personal API-key toggle does not apply to the app. */
export function codingSessionRefusal(person: PersonRow): string | null {
  const admission = codeAdmission(person);
  if (admission === "not_allowed") return "Coding is not allowed for you. Ask an admin to check your Coding access in Settings.";
  if (admission === "coding_off") return "Coding is turned off for this household. Ask an admin to turn it on in Settings, AI and media, Coding.";
  if (admission === "coding_paused") return "Coding is paused for this household. Try again when an admin resumes it.";
  if (admission === "piece_missing") return missingCodingPiece() ?? "A Coding piece is not installed yet. Ask an admin to finish the Coding setup in Settings.";
  return null;
}

/** Throws the household's admission copy when this person may not use Code now (a revoked grant, a guest, an ungranted minor, Coding off). Stop and delete skip it so a running turn can always be ended. */
export function requireCodingAccess(person: PersonRow): void {
  const refusal = codingSessionRefusal(person);
  if (refusal) throw new CodingSessionError("not_allowed", refusal);
}

/** Settled states a person can come back to: unread means one of these was reached after the owner last opened the session. A working turn is not unread yet. */
const UNREAD_STATES: readonly CodingSessionState[] = ["idle", "done", "failed", "needs_you", "paused"];
export const isUnread = (row: Pick<Row, "state" | "lastActivityAt" | "lastOpenedAt" | "archivedAt">): boolean =>
  !row.archivedAt && UNREAD_STATES.includes(row.state) && row.lastOpenedAt !== null && row.lastActivityAt > row.lastOpenedAt;

/** W2-H: the plain line for a held effect, said the way the approval card asks it. */
function effectWaitingLine(effect: string): string {
  switch (effect) {
    case "command": return "Allow running the command?";
    case "file_write": return "Allow changing a file?";
    case "host_new": return "Allow reaching a new website?";
    case "push": return "Allow pushing this branch?";
    case "pull_request": return "Allow opening a pull request?";
    case "delete_session": return "Allow deleting this session?";
    default: return "Allow this action?";
  }
}

/** W2-H: why this session waits on the owner, or null. The newest unanswered question wins; else the first held request's effect line. Rule 6a: this rides on the owner's view only. */
export function waitingReason(row: Row, ctx?: ListReadContext, checks?: ReadonlyMap<string, string>): string | null {
  if (row.state !== "needs_you") return null;
  const question = readQuestionPartsFromParts(row.personId, row.id, ctx ? ctx.actor : () => ownerOf(row.personId), ctx).filter((q) => q.part.answered === undefined).at(-1);
  if (question) return question.part.question;
  const held = pendingRequestsFor(row.personId, row.id)[0];
  if (held) return effectWaitingLine(held.effect);
  // CODE-PR-05: a failed check on the pull request waits for Fix it or Not now (a `checks` part with status waiting).
  const status = (checks ?? openChecksFor(row.personId, [row.id])).get(row.id);
  return !status ? null : status === "ready" ? "Fix is ready: push it" : "Checks failed on your pull request";
}

/** The newest `checks` card still waiting or ready, per session, in one statement whatever the number of sessions. */
function openChecksFor(personId: string, sessionIds: readonly string[]): Map<string, string> {
  const out = new Map<string, string>();
  const marks = sessionIds.map(() => "?").join(",");
  const found = sqlite.query(`SELECT m.session_id AS sid, m.parts AS parts FROM coding_messages m WHERE m.person_id = ? AND m.session_id IN (${marks}) AND m.parts LIKE '%"type":"checks"%' ORDER BY m.session_id, m.seq`).all(personId, ...sessionIds) as { sid: string; parts: string }[];
  for (const f of found) for (const part of JSON.parse(f.parts) as { type: string; status?: string }[]) if (part.type === "checks" && (part.status === "waiting" || part.status === "ready")) out.set(f.sid, part.status);
  return out;
}

/** The failure line of a session row, from its kept error stop (the one definition the list, a session and the Code filter rows share). */
function failureLineOf(row: Row, found: { code: string; at: string } | null): string | null {
  const kept = found && (row.state === "failed" || row.lastActivityAt <= found.at) ? found : null;
  const blockedReason = row.state === "blocked" ? row.unattendedCycles?.at(-1)?.reason ?? "Stopped after repeated failing test cycles." : null;
  return blockedReason ?? (kept ? codingFailureLine(kept.code) : (row.state === "failed" ? codingFailureLine(null) : null));
}

/** CODE-09: the failure line and the waiting line of a page of one person's session rows, for the Code filter's rows. The same derivations as the Code list (failureLineOf, the newest
 *  unanswered question, else the first held request), read in two grouped statements whatever the page size, never one per session. */
export function codeRowLines(rows: Row[]): Map<string, { failure: string | null; waiting_reason: string | null }> {
  const out = new Map<string, { failure: string | null; waiting_reason: string | null }>();
  for (const r of rows) out.set(r.id, { failure: null, waiting_reason: null });
  const person = rows[0]?.personId;
  if (!person) return out;
  const marks = (n: number) => Array.from({ length: n }, () => "?").join(",");
  const tails = rows.filter((r) => r.state === "failed" || r.state === "idle");
  const newest = new Map<string, { code: string; at: string } | null>();
  {
    // Both grouped statements always run for a non-empty page (an empty id list binds nothing), so the statements per call do not depend on the mix of states.
    const ids = tails.map((r) => r.id);
    const found = sqlite.query(`SELECT m.session_id AS sid, m.role AS role, m.parts AS parts, m.created_at AS created_at FROM coding_messages m WHERE m.person_id = ? AND m.session_id IN (${marks(ids.length)}) AND m.seq = (SELECT MAX(seq) FROM coding_messages WHERE session_id = m.session_id AND person_id = m.person_id)`).all(person, ...ids) as { sid: string; role: string; parts: string; created_at: string }[];
    for (const f of found) newest.set(f.sid, errorStopOfNewest({ role: f.role, parts: JSON.parse(f.parts), createdAt: f.created_at }));
  }
  const asking = rows.filter((r) => r.state === "needs_you");
  const questions = new Map<string, string | null>();
  {
    const ids = asking.map((r) => r.id);
    const found = sqlite.query(`SELECT m.session_id AS sid, m.id AS id, m.parts AS parts FROM coding_messages m WHERE m.person_id = ? AND m.session_id IN (${marks(ids.length)}) AND m.parts LIKE '%"type":"question"%' ORDER BY m.session_id, m.seq`).all(person, ...ids) as { sid: string; id: string; parts: string }[];
    const bySid = new Map<string, CodingMessageWire[]>();
    for (const f of found) bySid.set(f.sid, [...(bySid.get(f.sid) ?? []), { id: f.id, parts: JSON.parse(f.parts) } as CodingMessageWire]);
    for (const [sid, messages] of bySid) questions.set(sid, questionPartsOf(messages).filter((q) => q.part.answered === undefined).at(-1)?.part.question ?? null);
  }
  for (const r of rows) {
    const held = r.state === "needs_you" ? pendingRequestsFor(r.personId, r.id)[0] : undefined;
    out.set(r.id, {
      failure: failureLineOf(r, newest.get(r.id) ?? null),
      waiting_reason: r.state !== "needs_you" ? null : questions.get(r.id) ?? (held ? effectWaitingLine(held.effect) : null),
    });
  }
  return out;
}

/** A session's parent link and agent kind. The real columns win (P2-T8); a Phase 1 demo row that still carries them only in two keys of its `ledger` JSON reads from there, so it keeps its card. */
const AGENT_KINDS = ["local", "codex", "claude_code", "claude_helper", "claude_api"] as const;
const SESSION_ID = /^csess-[a-z0-9]{6,}$/;
function subSessionOf(row: Pick<Row, "ledger" | "worker" | "parentSessionId" | "parentKind">): { parent_session_id: string | null; agent_kind: (typeof AGENT_KINDS)[number]; parent: { session_id: string; kind: "delegate" | "helper" | "review" } | null } {
  const l = (row.ledger ?? {}) as { parent_session_id?: unknown; agent_kind?: unknown };
  const seeded = AGENT_KINDS.find((k) => k === l.agent_kind);
  const parentId = row.parentSessionId ?? (typeof l.parent_session_id === "string" ? l.parent_session_id : null);
  const kind = row.parentKind ?? (seeded === "claude_helper" ? "helper" : "delegate");
  const agent_kind = row.worker === "codex" ? "codex" : row.worker === "claude-code" ? (kind === "helper" ? "claude_helper" : "claude_code") : row.worker === "claude-api" ? "claude_api" : row.worker ? "local" : seeded ?? "local";
  return { parent_session_id: parentId, agent_kind, parent: parentId && SESSION_ID.test(parentId) ? { session_id: parentId, kind } : null };
}

const KNOWN_STATES: readonly string[] = ["queued", "starting", "working", "needs_you", "idle", "paused", "done", "failed", "blocked", "archived"];

/** A stored row whose state is not one the app knows (an old or hand-edited row) is shown as a quiet archived row, so one bad row never fails a list. */
/** A session whose live child waits on the person reads needs_you itself (derived, never stored), so the parent row asks for them too. A settled or stopped parent keeps its own state. */
const ASKED_THROUGH: readonly string[] = ["idle", "working", "queued", "starting"];
function wire(stored: Row, ctx?: ListReadContext, aggregates?: Map<string, ChildAggregate>, list?: { pulls: ReadonlyMap<string, PullRequestWire>; checks: ReadonlyMap<string, string> }): CodingSessionWire {
  const kids = (aggregates ?? childAggregates(stored.personId, [stored.id])).get(stored.id);
  const known: Row = KNOWN_STATES.includes(stored.state) ? stored : { ...stored, state: "archived" };
  const row: Row = kids?.asking && ASKED_THROUGH.includes(known.state) ? { ...known, state: "needs_you" } : known;
  const link = subSessionOf(row);
  const pullRequest = list ? list.pulls.get(row.id) ?? null : pullRequestWireForSession(row.personId, row.id); // CODE-PR-04: the stored pull request, not the old session column
  const spec = CodingSessionHomeWire.parse({
    id: row.id, person_id: row.personId, title: row.title, repo: row.repo, environment_id: row.environmentId, mode: row.mode, state: row.state, tier: row.tier, ...(row.worker ? { worker: row.worker } : {}), ...(row.workerModel && /^[A-Za-z0-9][A-Za-z0-9._:\/-]*$/.test(row.workerModel) ? { model: row.workerModel } : {}), ...(row.effort && (EFFORT_LEVELS as readonly string[]).includes(row.effort) ? { effort: row.effort as (typeof EFFORT_LEVELS)[number] } : {}),
    ...(link.parent ? { parent: link.parent } : {}),
    network: row.network, ...(row.mounts ? { mounts: row.mounts } : {}), ...(row.modelId ? { model_id: row.modelId } : {}), ...(row.checkpoints ? { checkpoints: row.checkpoints.map(({ id, at, label, files }) => ({ id, at, label, files })) } : {}), ...(pullRequest ? { pull_request: pullRequest } : {}), usage: row.usage, changes: row.changes, tests: row.tests ?? null, ...(row.plan ? { plan: row.plan } : {}), ...(row.goal ? { goal: row.goal } : {}),
    created_at: row.createdAt, last_activity_at: row.lastActivityAt, ...(row.deletedAt ? { deleted_at: row.deletedAt, trash_until: row.trashUntil } : {}),
    provenance: row.provenance, hlc: row.hlc,
  });
  // Only a failed or quiet session can hold a kept failure: the newest message is its stopped card (rule 6a: the sentence comes from the stored code).
  // A later run (a retry that worked, or a new message) moves the activity time past the card, so a kept failure never outlives a good turn.
  const found = known.state === "failed" || known.state === "idle" ? readLastErrorStopFromParts(row.personId, row.id, ctx ? ctx.actor : () => ownerOf(row.personId), ctx) : null;
  const linked = { parent_session_id: link.parent_session_id, agent_kind: link.agent_kind };
  const usage_with_children = { input_tokens: row.usage.input_tokens + (kids?.input_tokens ?? 0), output_tokens: row.usage.output_tokens + (kids?.output_tokens ?? 0) };
  return { ...spec, ...linked, needs_reconnect: found?.code === "outside_login", usage_with_children, pinned_at: row.pinnedAt, archived_at: row.archivedAt, unread: isUnread(row), failure: failureLineOf(row, found), waiting_reason: waitingReason(row, ctx, list?.checks) ?? (kids?.asking && row !== known ? "A helper is waiting for you." : null), reviews_waiting: ctx?.has(row.id) ? waitingReviewsOf(ctx.wire(row.id)) : countWaitingReviews(row.personId, row.id) };
}

/** What an admin sees (rule 6a): ids, state and tier only. No title, repository or path. */
export interface CodingSessionAdminWire { id: string; person_id: string; state: CodingSessionState; tier: Tier; created_at: string; last_activity_at: string }

export function getSessionRow(personId: string, id: string): Row | null {
  return db.select().from(codingSessions).where(and(eq(codingSessions.id, id), eq(codingSessions.personId, personId), isNull(codingSessions.deletedAt))).get() ?? null;
}
/** The model and effort chosen for a session (null: the program's own default). Read at every turn. */
export function workerChoiceOf(sessionId: string): { model_id: string | null; effort: string | null } {
  const row = db.select({ workerModel: codingSessions.workerModel, effort: codingSessions.effort }).from(codingSessions).where(eq(codingSessions.id, sessionId)).get();
  return { model_id: row?.workerModel ?? null, effort: row?.effort ?? null };
}
/** Changes the choice of one of the person's own outside sessions; applies from the next message. */
export function setWorkerChoice(personId: string, id: string, choice: { model_id?: string | null; effort?: string | null }): boolean {
  const row = getSessionRow(personId, id); if (!row || !row.worker || row.worker === "local") return false;
  db.update(codingSessions).set({ ...("model_id" in choice ? { workerModel: choice.model_id ?? null } : {}), ...("effort" in choice ? { effort: choice.effort ?? null } : {}), updatedAt: new Date().toISOString(), hlc: nextHlc() }).where(eq(codingSessions.id, id)).run();
  return true;
}
const ownerOf = (personId: string): PersonRow | undefined => db.select().from(people).where(eq(people.id, personId)).get() as PersonRow | undefined;

/** The tier a new session starts on: the one the person's latest session holds, else Standard (a stored preference of its own is not needed: the record is the memory). */
function lastTierOf(personId: string): Tier {
  const last = db.select({ tier: codingSessions.tier }).from(codingSessions).where(eq(codingSessions.personId, personId)).orderBy(desc(codingSessions.createdAt)).limit(1).get();
  return last && isTier(last.tier) ? last.tier : "standard";
}

/** The level a new session of this person really starts at: the one asked for, else their last, clamped to what they may use. */
export function codingTierFor(person: PersonRow, requested?: Tier): Tier {
  return authorizeTier({ person, category: "coding", requested: requested ?? lastTierOf(person.id) }).tier;
}

/** CODE-UX-02 (N1): the environment every new session starts in until the person picks another (spec `coding-environment`). */
export const DEFAULT_CODING_ENVIRONMENT_ID = "cenv-default";

/** CODE-UX-02 (N1): one coding environment a session can start from, and the computer it runs on. Today every environment runs on this hub; the shape is a list so a paired computer's environments can join later. */
export interface CodingEnvironmentOption { id: string; name: string; computer: string; folders?: string[]; online?: boolean; level?: "look" | "folders" | "machine" }

/** CODE-UX-02 (N1): the coding environments this person may start a session in. Today the household holds exactly one, the default, which is always present; person and household records (spec `coding-environment`) join this list as they arrive. */
export function listCodingEnvironments(person?: Pick<PersonRow, "id">): CodingEnvironmentOption[] {
  return [{ id: DEFAULT_CODING_ENVIRONMENT_ID, name: "Default", computer: getHubComputerLabel() },
    ...(person ? listOwnComputers(person.id) : []).map((c) => ({ id: `computer:${c.id}`, name: c.name, computer: c.name, folders: c.folders, online: c.online, ...(c.level ? { level: c.level } : {}) }))];
}

/** CODE-TIER-04: the tiers this person may run for coding right now (a tier they may not use is absent, never shown locked) and the one a new session starts on. */
export function offeredCodingTiers(person: PersonRow): { tiers: Tier[]; last: Tier } {
  const tiers = (["standard", "boost", "max"] as const).filter((t) => authorizeTier({ person, category: "coding", requested: t }).tier === t);
  const last = authorizeTier({ person, category: "coding", requested: lastTierOf(person.id) }).tier;
  return { tiers: tiers.length ? [...tiers] : ["standard"], last };
}

/** `opts.parent` makes the new session a child of one of the person's own sessions. Only lib/codingChildren.ts passes it, after its own checks (depth, cap, who may start whom). */
export function createCodingSession(person: PersonRow, input: z.input<typeof CreateCodingSessionInput>, opts: { parent?: { session_id: string; kind: "delegate" | "helper" | "review" } } = {}): CodingSessionWire {
  const refusal = codingSessionRefusal(person);
  if (refusal) throw new CodingSessionError("not_allowed", refusal);
  const parsed = CreateCodingSessionInput.safeParse(input);
  if (!parsed.success) throw new CodingSessionError("bad_input", "The session details are invalid. Give it a title, a repository choice and an environment, then try again.");
  const body = parsed.data;
  // A run that works alone cycles and commits on its own branch only for the local coder on this home; anywhere else it would just run, so it is not started.
  if (body.mode === "unattended" && ((body.worker && body.worker !== "local") || body.environment_id.startsWith("computer:") || computerOfEnvironment(body.environment_id))) {
    throw new CodingSessionError("bad_input", "Works alone runs with the local coder on this home. Pick this home and the local coder, then start the session again.");
  }
  // Architect condition: an outside agent is for adults. A child or teen never starts a session on one, whatever the client sent.
  if (body.worker && body.worker !== "local" && !isOutsideAgentAudience(person)) throw new CodingSessionError("not_allowed", "Only adults can use an outside coding agent. Ask an adult in your home to start the session.");
  // P2 admin: only a worker an admin turned on for this person, and never a mode above the person's ceiling.
  const policyLine = body.worker && body.worker !== "local" ? outsidePolicyRefusal(person.id, body.worker, body.mode) : null;
  if (policyLine) throw new CodingSessionError("not_allowed", policyLine);
  if (body.worker && body.worker !== "local" && !outsideCredentialReady(person.id, body.worker)) throw new CodingSessionError("not_allowed", outsideSetupLine(body.worker));
  const out = body.worker && body.worker !== "local" ? workerOutLine(person, body.worker) : null;
  if (out) throw new CodingSessionError("not_allowed", out);
  // A hub folder session names its source as `projects/<relative>` (rule 17). Anything else is bad input, said plainly.
  if (body.repo.kind === "hub_folder" && !parseStoredRepoPath(body.repo.path)) {
    throw new CodingSessionError("bad_input", "That folder path is not valid. Pick a folder inside your projects folder, then start the session again.");
  }
  if (body.repo.kind === "github" || body.repo.kind === "gitea") {
    // A minor reaches no git host (the same rule as connecting one): a connection their record held from before a role change is not theirs to use.
    const gitRefusal = gitConnectionRefusal(person);
    if (gitRefusal) throw new CodingSessionError("not_allowed", gitRefusal);
    // The connection must be the person's own and still working; the token itself is never read here (lib/gitConnections.ts keeps that one reader).
    const connection = listGitConnections(person).find((c) => c.id === body.repo.connection_id);
    if (!connection || connection.status !== "active" || connection.kind !== body.repo.kind) {
      throw new CodingSessionError("bad_input", "That git connection is not available. Reconnect it in Settings, AI and media, Coding, then start the session again.");
    }
  }
  const environmentId = body.environment_id.startsWith("computer:") ? `cenv-${body.environment_id.slice("computer:".length)}` : body.environment_id;
  let computerFolder: string | null = null;
  if (body.environment_id.startsWith("computer:") || computerOfEnvironment(environmentId)) {
    // An outside agent runs on this home with its own folder; a paired computer runs its own agent, so the two never mix under one label.
    if (body.worker && body.worker !== "local") throw new CodingSessionError("bad_input", "Claude Code and Codex run on this home, not on a paired computer. Pick this home as the place, or use the local coder on the computer.");
    // Only a computer an admin gave this person, and only a folder of that grant the computer reports right now.
    const computer = listOwnComputers(person.id).find((c) => `cenv-${c.id}` === environmentId);
    if (!computer) throw new CodingSessionError("bad_input", "You have no access to that computer. Ask an admin to give it to you, then start the session again.");
    if (body.repo.kind !== "none") throw new CodingSessionError("bad_input", "A session on your computer works in a folder there, not in a repository. Start it without one.");
    computerFolder = body.folder ?? (computer.folders.length === 1 ? computer.folders[0]! : null);
    // Whole machine needs no folder: the agent starts in the home folder there.
    if (computerFolder ? !computer.folders.includes(computerFolder) : computer.level !== "machine") throw new CodingSessionError("bad_input", "Pick a folder that the computer allows. Make sure it is connected, then start the session again.");
  }
  if (body.mode === "auto_edit" || body.mode === "unattended") requireEditsAllow(person, body.confirm === "allow");
  const tier = codingTierFor(person, body.tier);
  const at = new Date().toISOString();
  const row = db.insert(codingSessions).values({
    id: newCodingSessionId(), personId: person.id, title: body.title, repo: body.repo, environmentId, computerFolder, ...(body.worker && body.worker !== "local" ? { worker: body.worker } : {}), ...(opts.parent ? { parentSessionId: opts.parent.session_id, parentKind: opts.parent.kind } : {}), ...(body.worker && body.worker !== "local" && body.model_id ? { workerModel: body.model_id } : {}), ...(body.worker && body.worker !== "local" && body.effort ? { effort: body.effort } : {}), mode: body.mode, ledger: { entries: [] }, state: "idle", tier,
    network: body.network, mounts: body.mounts ?? null, usage: { input_tokens: 0, output_tokens: 0 }, changes: { files: 0, additions: 0, deletions: 0 },
    createdAt: at, lastActivityAt: at, lastOpenedAt: at, provenance: "Started in the Code app", hlc: nextHlc(), updatedAt: at,
  }).returning().get();
  appendLogLine(`coding session_created session=${row.id} person=${person.id} tier=${tier}`);
  return wire(row);
}

export function listCodingSessions(person: Pick<PersonRow, "id">): CodingSessionWire[] {
  const rows = db.select().from(codingSessions).where(and(eq(codingSessions.personId, person.id), isNull(codingSessions.deletedAt))).orderBy(desc(codingSessions.lastActivityAt)).all();
  // CODE-08 step 6d: one context for the whole list, so the statements do not grow with the sessions (actor, chats, messages and copy rows load in batches).
  // Only these states read the copy (the question finder, the failure line); the others only need their messages for the review count.
  const wanted = rows.filter((r) => r.state === "needs_you" || r.state === "failed" || r.state === "idle").map((r) => r.id);
  // Flag off: no context at all, the list runs the old per-session statements exactly (no batch message load, no transcripts held in memory).
  const ctx = readFromPartsPeek() ? listReadContext(person.id, rows.map((r) => r.id), wanted, () => ownerOf(person.id)) : undefined;
  const aggregates = childAggregates(person.id);
  const list = rows.length ? { pulls: pullRequestWiresForSessions(person.id, rows), checks: openChecksFor(person.id, rows.map((r) => r.id)) } : undefined;
  return rows.map((r) => wire(r, ctx, aggregates, list));
}
export function listCodingSessionsForAdmin(): CodingSessionAdminWire[] {
  return db.select().from(codingSessions).where(isNull(codingSessions.deletedAt)).all()
    .map((r) => ({ id: r.id, person_id: r.personId, state: r.state, tier: r.tier, created_at: r.createdAt, last_activity_at: r.lastActivityAt }));
}
export function getCodingSession(person: Pick<PersonRow, "id">, id: string): CodingSessionWire | null {
  const row = getSessionRow(person.id, id);
  return row ? wire(row) : null;
}

/** The one writer of a session's state and counters; every change stamps the clock. */
export function updateSession(id: string, patch: Partial<Pick<Row, "state" | "tier" | "mode" | "modelId" | "usage" | "lastActivityAt" | "changes" | "tests" | "unattendedCycles" | "title" | "pinnedAt" | "archivedAt" | "lastOpenedAt">>): void {
  // PREP-31: a test stamp says when it ran, so a later write can mark it stale.
  if (patch.tests && !patch.tests.at) patch = { ...patch, tests: { ...patch.tests, at: new Date().toISOString() } };
  const at = new Date().toISOString();
  db.update(codingSessions).set({ ...patch, updatedAt: at, hlc: nextHlc() }).where(eq(codingSessions.id, id)).run();
  // PREP-29: every way a turn ends (finished, stopped, watchdog, restart) comes through here.
  if (patch.state && !["queued", "starting", "working", "needs_you"].includes(patch.state)) clearRunningPlanItems(id);
  if (patch.state || patch.tests !== undefined || patch.title !== undefined) statusChanged(id);
}

/** Append in one SQLite write: the JSON array length and insertion are evaluated under the same write lock. */
export function appendSessionLedger(id: string, entry: { verb: "measure" | "fix" | "verify" | "note"; text: string; evidence?: string; fixes?: number[] }): number | null {
  const at = new Date().toISOString();
  // Drizzle's bun-sqlite .run() is typed void. Use SQLite directly so the
  // conditional append and its change count come from the same atomic write.
  const changes = sqlite.query(`
    UPDATE coding_sessions
    SET ledger = json_insert(ledger, '$.entries[#]', json_object(
      'n', json_array_length(ledger, '$.entries') + 1,
      'verb', ?, 'text', ?${entry.evidence !== undefined ? ", 'evidence', ?" : ""}${entry.fixes !== undefined ? ", 'fixes', json(?)" : ""}
    )), updated_at = ?, hlc = ?
    WHERE id = ?
  `).run(...[
    entry.verb, entry.text,
    ...(entry.evidence !== undefined ? [entry.evidence] : []),
    ...(entry.fixes !== undefined ? [JSON.stringify(entry.fixes)] : []),
    at, nextHlc(), id,
  ]).changes;
  if (!changes) return null;
  const stored = db.select({ ledger: codingSessions.ledger }).from(codingSessions).where(eq(codingSessions.id, id)).get();
  return stored?.ledger.entries.at(-1)?.n ?? null;
}

/** Checkpoints kept per session; the oldest drop off first. */
export const MAX_CHECKPOINTS = 50;
/** Records a sandbox snapshot on the session (spec `checkpoints`). Returns false for a bad id or a missing session. */
export function addCheckpoint(sessionId: string, checkpoint: { id: string; label: string; files: number }): boolean {
  const row = db.select().from(codingSessions).where(eq(codingSessions.id, sessionId)).get();
  if (!row || !/^[A-Za-z0-9_.-]{1,80}$/.test(checkpoint.id)) return false;
  const list = [...(row.checkpoints ?? []).filter((c) => c.id !== checkpoint.id), { id: checkpoint.id, at: new Date().toISOString(), label: checkpoint.label.slice(0, 120) || "Checkpoint", files: Math.max(0, Math.floor(checkpoint.files)) }].slice(-MAX_CHECKPOINTS);
  db.update(codingSessions).set({ checkpoints: list, updatedAt: new Date().toISOString(), hlc: nextHlc() }).where(eq(codingSessions.id, sessionId)).run();
  statusChanged(sessionId);
  return true;
}

/** The person switches the stored tier now; it applies at the next turn (design 3.2). A tier the person may not run is refused, never lowered silently. */
export function setSessionTier(person: PersonRow, id: string, requested: Tier): CodingSessionWire {
  requireCodingAccess(person);
  const row = getSessionRow(person.id, id);
  if (!row) throw new CodingSessionError("not_found", "That session was not found. It may have been deleted.");
  const choice = authorizeTier({ person, category: "coding", requested });
  if (choice.tier !== requested) throw new CodingSessionError("not_allowed", "You cannot use that level for coding. Pick another level.");
  updateSession(id, { tier: requested });
  return wire(getSessionRow(person.id, id)!);
}

/** CODE-11: true when this person has a recorded Allow for edits by itself (any earlier one counts for an unattended start). */
export function hasRecordedEditsAllow(personId: string): boolean {
  return db.select({ id: toolAudit.id }).from(toolAudit).where(and(eq(toolAudit.personId, personId), eq(toolAudit.tool, "code"), eq(toolAudit.action, "mode:auto_edit"), eq(toolAudit.decision, "answered_yes"))).limit(1).get() !== undefined;
}
function recordEditsAllow(person: PersonRow): void {
  recordToolAudit({ personId: person.id, tool: "code", action: "mode:auto_edit", decision: "answered_yes", band: audienceBand(person) });
}
/** A start in a mode that edits and runs commands by itself needs the owner's Allow: given in this call, or recorded before. */
function requireEditsAllow(person: PersonRow, given: boolean): void {
  if (given) { recordEditsAllow(person); return; }
  if (!hasRecordedEditsAllow(person.id)) throw new CodingSessionError("not_allowed", "Edits by itself needs your Allow first. Choose Allow in the mode picker, then start the session again.");
}

/** The person switches the permission mode now; it applies at the next turn (the engine config is built per turn). */
export function setSessionMode(person: PersonRow, id: string, mode: "plan" | "ask" | "auto_edit" | "measure_first" | "full_access", confirm?: "allow"): CodingSessionWire {
  requireCodingAccess(person);
  const row = getSessionRow(person.id, id);
  if (!row) throw new CodingSessionError("not_found", "That session was not found. It may have been deleted.");
  // P2 admin: raising an outside session above the person's ceiling is refused here too, not only at the next send.
  const policyLine = row.worker && row.worker !== "local" ? outsidePolicyRefusal(person.id, row.worker as "claude-code" | "codex" | "claude-api", mode) : null;
  if (policyLine) throw new CodingSessionError("not_allowed", policyLine);
  if (mode === "full_access") {
    // The owner's own second yes, for this one session. Never a default, never kept for the next session.
    if (confirm !== "allow") throw new CodingSessionError("not_allowed", "Full access needs your Allow first. Choose Allow to let it, or keep asking.");
    const refusal = fullAccessRefusal(person, row.worker);
    if (refusal) throw new CodingSessionError(refusal.code, refusal.message);
    recordToolAudit({ personId: person.id, tool: "code", action: "mode:full_access", decision: "answered_yes", band: audienceBand(person) });
  }
  if (mode === "auto_edit") {
    if (confirm !== "allow") throw new CodingSessionError("not_allowed", "Edits by itself needs your Allow first. Choose Allow to let it, or keep asking.");
    recordEditsAllow(person);
  }
  updateSession(id, { mode });
  return wire(getSessionRow(person.id, id)!);
}

/** Each turn runs `clampTier` again (design 3.2): the stored tier is a wish, the turn's tier is the truth. A lowered value is written back at once. */
export function correctStoredTier(row: Pick<Row, "id" | "personId" | "tier">): TierChoice {
  const person = ownerOf(row.personId);
  if (!person) return { tier: "standard", note: "not_for_this_person" };
  const choice = authorizeTier({ person, category: "coding", requested: row.tier });
  // PREP-52: an unread level list is not a reason to rewrite the stored level.
  if (choice.tier !== row.tier && (choice.note !== "slot_off" || effortLevelsKnown())) {
    updateSession(row.id, { tier: choice.tier });
    appendLogLine(`coding tier_corrected session=${row.id} from=${row.tier} to=${choice.tier} reason=${choice.note ?? "none"}`);
  }
  return choice;
}

/** CODE-UX-01: rename. The same trimmed 1 to 120 character title a new session takes. */
export function renameSession(person: PersonRow, id: string, title: unknown): CodingSessionWire {
  requireCodingAccess(person);
  const row = getSessionRow(person.id, id);
  if (!row) throw new CodingSessionError("not_found", "That session was not found. It may have been deleted.");
  const parsed = CreateCodingSessionInput.shape.title.safeParse(title);
  if (!parsed.success) throw new CodingSessionError("bad_input", "A session name needs 1 to 120 characters. Type a name and try again.");
  updateSession(id, { title: parsed.data });
  mirrorSessionToConversation(id, { title: parsed.data });
  return wire(getSessionRow(person.id, id)!);
}

/** CODE-UX-01: pin or unpin. Pinning keeps the order of the list otherwise (the activity time is not touched). */
export function setSessionPinned(person: PersonRow, id: string, pinned: boolean): CodingSessionWire {
  requireCodingAccess(person);
  const row = getSessionRow(person.id, id);
  if (!row) throw new CodingSessionError("not_found", "That session was not found. It may have been deleted.");
  if (pinned !== (row.pinnedAt !== null)) { updateSession(id, { pinnedAt: pinned ? new Date().toISOString() : null }); mirrorSessionToConversation(id, { pinned }); }
  return wire(getSessionRow(person.id, id)!);
}

/** CODE-UX-01: archive hides a session from the default list and unarchive brings it back. A session that is working or waiting on the owner is not archived: the state stays as it was either way. */
export function setSessionArchived(person: PersonRow, id: string, archived: boolean): CodingSessionWire {
  requireCodingAccess(person);
  const row = getSessionRow(person.id, id);
  if (!row) throw new CodingSessionError("not_found", "That session was not found. It may have been deleted.");
  if (archived && ["queued", "starting", "working", "needs_you"].includes(row.state)) throw new CodingSessionError("busy", "This session is still working or waiting for you. Stop it or answer it first, then archive it.");
  if (archived !== (row.archivedAt !== null)) { updateSession(id, { archivedAt: archived ? new Date().toISOString() : null }); mirrorSessionToConversation(id, { archived }); }
  return wire(getSessionRow(person.id, id)!);
}

/** CODE-UX-01: the owner has seen the session as it is now, so its unread dot goes. Does not touch the activity time. */
export function markSessionOpened(person: PersonRow, id: string): CodingSessionWire {
  requireCodingAccess(person);
  const row = getSessionRow(person.id, id);
  if (!row) throw new CodingSessionError("not_found", "That session was not found. It may have been deleted.");
  if (row.lastOpenedAt === null || row.lastOpenedAt < row.lastActivityAt) updateSession(id, { lastOpenedAt: row.lastActivityAt });
  // CODE-FIX-01: a failed session that has been opened is seen: it goes quiet (idle) with its reason kept in the transcript, so no red dot stays for a failure the person has read.
  if (row.state === "failed") updateSession(id, { state: "idle" });
  return wire(getSessionRow(person.id, id)!);
}

/** Soft delete: the record leaves the list and stays recoverable for TRASH_DAYS. The caller (lib/codingTurns.ts) stops a running turn and the sandbox first. */
export function markSessionDeleted(person: Pick<PersonRow, "id">, id: string): boolean {
  if (!getSessionRow(person.id, id)) return false;
  const now = new Date();
  const at = now.toISOString();
  bumpTranscriptGeneration();
  db.update(codingSessions).set({ deletedAt: at, trashUntil: new Date(now.getTime() + TRASH_DAYS * 86_400_000).toISOString(), state: "archived", updatedAt: at, hlc: nextHlc() })
    .where(eq(codingSessions.id, id)).run();
  revokeSessionKeys(id); // a deleted session's keys end here, so restoring the record never brings an old key back
  appendLogLine(`coding session_deleted session=${id} person=${person.id}`);
  return true;
}

const DEV_SEED_PROVENANCE = "dev-seed";

/** Dev workbench only: a demo session still working or waiting is moved to "just started" on every hub start, so its running step shows seconds, not the hours since it was seeded. */
function freshenDemoLiveSessions(): void {
  const live = db.select().from(codingSessions).where(and(eq(codingSessions.provenance, DEV_SEED_PROVENANCE), inArray(codingSessions.state, ["working", "needs_you"]))).all();
  const now = Date.now();
  for (const row of live) {
    const messages = sqlite.query("SELECT id FROM coding_messages WHERE session_id = ? ORDER BY seq").all(row.id) as { id: string }[];
    messages.forEach((m, i) => sqlite.query("UPDATE coding_messages SET created_at = ? WHERE id = ?").run(new Date(now - (60 - i * 10) * 1000).toISOString(), m.id));
    updateSession(row.id, { lastActivityAt: new Date(now - 5_000).toISOString() });
  }
}

/** Startup: a turn does not survive a restart (its transcript store is a later slice), so a session that was queued or working reads as idle again. The stored tier stays. */
export function settleSessionsAtStartup(): number {
  freshenDemoLiveSessions();
  // No turn outlives Home, so no turn key may: an agent on a paired computer can still be running with one.
  revokeAllSessionKeys();
  // CODE-FIX-01: a failed session is settled too: nobody can still be looking at that failure, so it gets a stopped message and goes quiet with its reason kept.
  // The dev workbench's demo sessions (provenance `dev-seed`, written only by scripts/seedCodeDemo.ts) keep the state they were seeded with: no real turn ever ran for them.
  const failed = db.select().from(codingSessions).where(and(eq(codingSessions.state, "failed"), ne(codingSessions.provenance, DEV_SEED_PROVENANCE))).all();
  for (const row of failed) {
    const kept = readLastErrorStopFromParts(row.personId, row.id, () => ownerOf(row.personId));
    appendCodingMessage({ sessionId: row.id, personId: row.personId, role: "agent", parts: [{ type: "stopped", reason: "error", code: kept?.code ?? "restarted" }] });
    updateSession(row.id, { state: "idle" });
  }
  // W1-F: a session that was mid-turn when Home stopped is settled too. An approval nobody could answer is dismissed, one stopped line says where it ended, and the
  // session goes quiet so Resume can pick it up.
  const busy = db.select().from(codingSessions).where(and(inArray(codingSessions.state, ["queued", "starting", "working", "needs_you"]), ne(codingSessions.provenance, DEV_SEED_PROVENANCE))).all();
  for (const row of busy) {
    const messages = listCodingMessages(row.personId, row.id);
    for (const message of messages) {
      if (!message.parts.some((p) => p.type === "approval" && p.status === "pending")) continue;
      replaceCodingMessageParts(row.personId, message.id, message.parts.map((p) => (p.type === "approval" && p.status === "pending" ? { ...p, status: "dismissed" } : p)));
    }
    const newestAgent = [...messages].reverse().find((m) => m.role === "agent");
    const last = newestAgent?.parts.at(-1);
    // A turn that never ran has nothing to carry on from: it gets Retry, which sends the person's own message again, not Resume.
    const code = row.state === "queued" || row.state === "starting" ? "restarted_before_start" : "restarted";
    const alreadyStopped = !!last && last.type === "stopped" && last.reason === "error" && (last.code === "restarted" || last.code === code);
    if (!alreadyStopped) appendCodingMessage({ sessionId: row.id, personId: row.personId, role: "agent", parts: [{ type: "stopped", reason: "error", code }] });
    updateSession(row.id, { state: "idle" });
  }
  return failed.length + busy.length;
}

export const TIER_NOT_OFFERED_LINE = "This level of coding is not offered on this computer. Ask an admin to turn it on in Settings, AI and media, AI and models.";
/**
 * CODE-KEYS (slice four): the tier a per-session key's requests run at. It is the session's stored tier clamped again now (and the stored value corrected), so a key cannot
 * raise it: nothing the tool sends (a header, a model name) is read. A level whose slot is off is refused with the not-offered line. A session that is gone or
 * not this person's answers as an invalid key.
 */
export function sessionTierForKey(personId: string, sessionId: string, keyTier: Tier): { ok: true; tier: Tier } | { ok: false; status: 401 | 403; code: string; message: string } {
  const row = getSessionRow(personId, sessionId);
  if (!row) return { ok: false, status: 401, code: "invalid_api_key", message: "This key is not valid or its access has changed." };
  // The key carries the tier of the turn it was minted for (a one-message Standard fallback, or a tier changed mid-turn, is already in it). It is clamped again
  // against the person's grants and can only go lower, never up to the stored tier; the stored value is not touched here.
  const owner = ownerOf(row.personId);
  if (!owner) return { ok: false, status: 401, code: "invalid_api_key", message: "This key is not valid or its access has changed." };
  const tier = authorizeTier({ person: owner, category: "coding", requested: keyTier }).tier;
  if (readSlot("coding", tier).model === "off") return { ok: false, status: 403, code: "tier_not_offered", message: TIER_NOT_OFFERED_LINE };
  return { ok: true, tier };
}

/** CODE-NOTIFY-01: how many sessions are working or waiting on the person right now (a count, for the Status row). */
export function countActiveSessions(): number {
  return db.select({ id: codingSessions.id }).from(codingSessions).where(and(isNull(codingSessions.deletedAt), inArray(codingSessions.state, ["queued", "starting", "working", "needs_you"]))).all().length;
}

/** CODE-NOTIFY-01: a deleted session still in Trash with this many days left (or fewer) is "about to expire". */
export const EXPIRY_WARNING_DAYS = 3;
const warnedExpiry = new Set<string>();
/** One `coding.workspace_expiring` notification per trashed session and trash date (kept in memory: a restart may repeat one, never lose one). Returns how many were sent. Ids only in the log (rule 6a). */
export function notifyExpiringWorkspaces(now = new Date()): number {
  const soon = new Date(now.getTime() + EXPIRY_WARNING_DAYS * 86_400_000).toISOString();
  const rows = db.select().from(codingSessions).where(and(isNotNull(codingSessions.deletedAt), isNotNull(codingSessions.trashUntil), gt(codingSessions.trashUntil, now.toISOString()), lte(codingSessions.trashUntil, soon))).all();
  let sent = 0;
  for (const row of rows) {
    const key = `${row.id}:${row.trashUntil}`;
    if (warnedExpiry.has(key)) continue;
    warnedExpiry.add(key);
    void trigger("coding.workspace_expiring", {}, { personId: row.personId });
    appendLogLine(`coding workspace_expiring session=${row.id} person=${row.personId}`);
    sent++;
  }
  return sent;
}
export function __resetExpiryWarningsForTests(): void { warnedExpiry.clear(); }
