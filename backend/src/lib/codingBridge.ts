import { getHouseholdSettingValue } from "@/lib/settings";
import { listRobotsPairedUnderPerson, sendEphemeralDeviceCommand } from "@/lib/deviceCommands";
// CODE-AGENT-01 (slice two): the bridge between the agent's events and Home. The real Pi process and the sandbox call stay behind the
// `CodingAgent` interface (lib/codingTurns.ts); this file is everything Home does with what the agent reports:
//   - events become message parts in the transcript (redacted on the way in) and lines of the person's audit trail (lib/codingEvents.ts);
//   - every action the agent wants to take passes the tool brake (CODE-BRAKE-01: effect class, then do, ask or never) and an "ask" is a held host request
//     the person answers (there is no second ask flow: it is the brake's own ask, shown as the approval card);
//   - a session that has read content from outside the house is tainted, which only ever makes the brake stricter.
// Rule 6a: household log lines written here carry ids, counts and reason codes only; the text, command, path and host stay in the person's own records.
import { eq } from "drizzle-orm";
import { CodingEventBody } from "@maipai/spec/gen/ts/coding-event-body.js";
import { db } from "@/db";
import { codingSessions, people } from "@/db/schema";
import { childIdsOf, parentIdOf, recordHelperEvent } from "@/lib/codingChildLinks";
import { audienceBand, isOutsideAgentAudience } from "@/lib/audience";
import { brakeFor, type BrakeMode, type CodeEffect } from "@/lib/toolBrake";
import { appendLogLine } from "@/lib/log";
import { newCodingRequestId, randomSuffix } from "@/lib/id";
import { redactDeep } from "@/lib/codingRedact";
import { askTexts, hasHiddenChars } from "@/lib/hiddenChars";
import { cleanOutput, storeCommandOutput } from "@/lib/codingOutputStore";
import { appendCodingMessage, replaceCodingMessageParts, type CodingPart } from "@/lib/codingTranscript";
import { readReviewPartsFromParts } from "@/lib/codingReadFromParts";
import { projectKeyOf } from "@/lib/codingProjectKey";
import { saveProjectNote } from "@/lib/codingProjectNotes";
import { recordCodingEvent } from "@/lib/codingEvents";
import { addCheckpoint, CodingSessionError, codingSessionRefusal, getSessionRow, requireCodingAccess, updateSession } from "@/lib/codingSessions";
import { trigger } from "@/lib/notifications";
import { askExpireMs, watchClear, watchTimer } from "@/lib/codingWatchdog";
import { askTimeoutOverride, noteAskTimedOut } from "@/lib/codingLocalAskTimeout";
import { fullAccessBrake, fullAccessRefusal } from "@/lib/codingFullAccess";
import { codingWorkspace } from "@/lib/codingShare";
import type { ApprovalChange } from "@/lib/codingApprovalChange";
import { isReadOnlyCommand } from "@/lib/codingReadOnlyCommand";
import { acceptPlan, currentPlanTaskId } from "@/lib/codingPlan";
import type { PersonRow } from "@/types";

/** What the agent reports while it works. The Pi adapter maps its own event stream onto these. */
export type AgentEvent =
  | { kind: "text"; text: string }
  | { kind: "plan"; items: { text: string; done: boolean; about?: string; group?: string }[] }
  | { kind: "command"; command: string; exit_code: number; duration_ms: number; output?: string }
  | { kind: "file_write"; path: string }
  | { kind: "external_read" }
  | { kind: "search"; pattern: string; matches: number }
  | { kind: "subagent"; task: string; ok: boolean; steps: number }
  | { kind: "checkpoint"; id: string; label: string; files: number }
  /** W2-A: the agent asked one numbered question (the ask_person tool). The session reads needs_you until the person answers. */
  /** AV3: `suggested` is the 1-based number of the option the agent would pick, when it named one. */
  | { kind: "question"; question: string; options: string[]; suggested?: number }
  /** W2-I: the agent asked for a look at its work (the request_review tool) and carried on. It does not stop the turn and does not change the session state. */
  | { kind: "review"; summary: string }
  /** AV7: the agent saved a short note for this project (the save_project_note tool), so the next session here starts knowing where things stand. */
  | { kind: "project_note"; text: string };

/** One thing the agent asks to do. `detail` is what the approval card names; it stays in the person's own records. */
/** The last part of a command's output the transcript keeps (the stored copy is redacted again on the way in). */
export const OUTPUT_KEEP = 20_000;
const PLAN_STATE = { pending: "pending", in_progress: "running", completed: "done" } as const;
const tailOf = (text: string): string => (text.length > OUTPUT_KEEP ? `[earlier output cut]\n${text.slice(-OUTPUT_KEEP)}` : text);

/** PC-GRANTS-01: an action on a paired computer. `approval` is the grant's; the rest names where it would happen, on the card. */
export interface ComputerAsk { approval: "ask_each" | "no_ask"; name: string; level: "look" | "folders" | "machine"; folder: string }
export interface PermissionRequest { effect: CodeEffect; detail?: { host?: string; branch?: string; path?: string; command?: string }; computer?: ComputerAsk;
  /** What the card shows of the change; one that is not complete can only be refused. */
  change?: ApprovalChange;
  /** Aborted when whoever asked stopped waiting. */
  signal?: AbortSignal;
  /** This answer covers this one time: no "for the session" choice and no earlier allowance stands in. */
  once?: boolean;
  /** Called before the answer when the person said what to do instead. */
  onInstead?: (words: string) => void;
  /** Called only when the ask is about to make a card, so a limit counts cards and not asks answered without one. False refuses it. */
  onCard?: () => boolean;
  /** An outside program asks to leave its own plan mode and start the work (ACP `switch_mode`). Never answered by a level: Plans only says no, every other level shows the card. */
  plan_approval?: boolean;
  /** An outside program starts a local helper through Home's own tool (CODE-HOMETOOL-ACP-01). The level decides as for a command, but each start is its own decision: no "for this session", and the brief's words are never read as a shell command. */
  helper_start?: boolean;
  /** The local coder asks for an outside helper (Codex, Claude Code, the Claude API). The person answers it by pressing the card: no level, allowance, "for this session" or spoken yes ever does. */
  start_helper?: OutsideHelper }
export type OutsideHelper = "claude-code" | "codex" | "claude-api";
/** What the person reads when Plans only refused an outside helper. */
export const PLAN_ONLY_HELPER_LINE = "Plans only: Home did not start the helper.";
/** What the person reads when a program in Plans only asked to leave its plan mode. */
export const PLAN_ONLY_LINE = "Plans only: Home did not let the program leave plan mode.";
/** A card about a computer that nobody answers is a no. */
export const COMPUTER_ASK_TIMEOUT_MS = 10 * 60_000;
let computerAskTimeoutMs = COMPUTER_ASK_TIMEOUT_MS;
/** Tests only. */
export const __setComputerAskTimeoutForTests = (ms: number | null): void => { computerAskTimeoutMs = ms ?? COMPUTER_ASK_TIMEOUT_MS; };
export type PermissionAnswer = "allow" | "deny";
/** What the bridge gives the agent for one turn. */
/** P2-T3: one streamed spec event (CodingEvent kinds text_delta, tool_start, tool_end, approval_ask, question, plan_update, usage, state, helper_start, helper_end). */
export type CodingStreamEvent = { kind: CodingStreamKind; detail: Record<string, unknown> };
export const CODING_STREAM_KINDS = ["text_delta", "tool_start", "tool_end", "approval_ask", "question", "plan_update", "usage", "state", "helper_start", "helper_end"] as const;
export type CodingStreamKind = (typeof CODING_STREAM_KINDS)[number];
export interface CodingHost { emit(event: AgentEvent): void; permit(request: PermissionRequest): Promise<PermissionAnswer>; /** Agents that speak the spec stream (ACP adapters, the fake agent in tests) report here. A body that does not match its kind is dropped. */ stream?(event: CodingStreamEvent): void;
  /** Pi's local helper request is a separate pause/resume exchange from an action permit. */ helper?(request: { brief: string; title?: string; worker?: "local" | OutsideHelper; model?: string; effort?: "low" | "medium" | "high" | "xhigh" | "max"; /** Aborts when the tool call can no longer be answered: its card goes with it. */ signal?: AbortSignal }): Promise<{ child_session_id: string; state: string } | { refused: string } | null>;
  /** P2 gap C: any sign of life from the agent (a raw protocol update that maps to no event, a heartbeat). It only tells the quiet-turn watchdog the agent is not stuck. */
  alive?(): void }

interface Pending { requestId: string; sessionId: string; personId: string; effect: CodeEffect; detail: PermissionRequest["detail"]; messageId: string; parts: CodingPart[]; clickOnly?: boolean; resolve: (a: PermissionAnswer) => void; once?: boolean; timedOut?: boolean; change?: ApprovalChange; onInstead?: (words: string) => void; instead?: string }
const pending = new Map<string, Pending>();
/** Edits an unattended session has made without a card (capped by UNATTENDED_EDIT_CAP). */
const aloneEdits = new Map<string, number>();
const tainted = new Set<string>();
/** W2-I: reviews the owner marked while the turn that asked for them may still be writing; the turn's next write keeps the mark. */
const reviewed = new Set<string>();

/** W3-G: one thing the person allowed for the whole session. `id` is stable while the allowance stands, so the sheet can name it and Remove can take it back. */
export interface SessionAllowance { id: string; effect: CodeEffect; detail: string }
/** W2-G: what the person allowed for the whole session. Keyed by session, then by `effect\0detail`, so an identical ask does not come back. */
const allowances = new Map<string, Map<string, SessionAllowance>>();
const newAllowanceId = (): string => `callow-${randomSuffix(10)}`;
/** The two effects a session allowance covers: a command and a file write both repeat inside one run. */
const SESSION_SCOPED: readonly CodeEffect[] = ["command", "file_write"];
/** What the approval card names: the command, else the path, else the host, else the branch. */
export const detailOf = (detail: PermissionRequest["detail"]): string | undefined => detail?.command || detail?.path || detail?.host || detail?.branch;
const allowanceKey = (effect: CodeEffect, detail: string): string => `${effect}\u0000${detail}`;

/** Session mode to the brake's mode: plan never writes, ask asks, auto_edit does (reads always run; push, host and pull request always ask). */
const brakeModeOf = (mode: string): BrakeMode => (mode === "auto_edit" || mode === "full_access" ? "do" : mode === "plan" ? "never" : "ask");

const WORKSPACE_ROOT = "/workspace";
/** Files other tools run later (build, install, test, hook and container files), so an edit to one is code that runs outside this run. */
const RUNS_CODE_LATER = /^(package\.json|makefile|conftest\.py|setup\.py|setup\.cfg|pyproject\.toml|tox\.ini|dockerfile.*|docker-compose.*|rakefile|justfile|build\.gradle.*|pom\.xml|cmakelists\.txt|.*\.(sh|bash|zsh|ps1|bat|cmd))$/i;
/** How many edits one run makes without a card; after that every edit asks. */
export const UNATTENDED_EDIT_CAP = 50;
const PROTECTED_NAME = /env|secret|credential|token|passw|key|config|auth|cert|pem|id_rsa|netrc|npmrc/i;
/** True when the path is inside the workspace and none of its parts is a dotfile or dot folder (.git included), a credential, secret or config name. The workspace folder itself passes only when `allowRoot`. */
function workspaceSafe(path: string, allowRoot: boolean): boolean {
  if (path.includes("\0")) return false;
  if (path === WORKSPACE_ROOT) return allowRoot;
  if (!path.startsWith(`${WORKSPACE_ROOT}/`)) return false;
  const parts = path.slice(WORKSPACE_ROOT.length + 1).split("/");
  if (parts.some((part) => part === "" || part === "." || part === ".." || part.startsWith("."))) return false;
  if (/[~$`%]/.test(path) || parts.some((part) => part.startsWith("@"))) return false;
  return !parts.some((part) => PROTECTED_NAME.test(part)) && !RUNS_CODE_LATER.test(parts[parts.length - 1]!) && !parts.slice(0, -1).some((part) => /^(husky|hooks?)$/i.test(part));
}
/** True when an unattended run may change this file by itself: inside its own workspace, outside .git and every dotfile or dot folder, and not a credential or config file. Anything else waits for the person. */
export function unattendedMayEdit(path: string): boolean { return workspaceSafe(path, false); }
/** An unattended run acts without a card only for edits: an adult who may use Code right now, a session that has read nothing from outside the house, and a file inside its own workspace.
 * Every shell command asks; a read-only command allowlist is a separate later row (git status runs a configured fsmonitor, cat reads keys and .env, diff and log print other files' contents).
 * A hard link already in a cloned repository, like a symlink swapped in between that check and the run, is covered only by the sandbox, not by this check. A path is checked when it is asked; a symlink swapped in between that check and the run is covered only by the sandbox, not by this check. */
function unattendedActsAlone(person: PersonRow, sessionId: string, request: { effect: string; detail?: { path?: string } }, editsSoFar: number): boolean {
  if (request.effect === "file_write" && editsSoFar >= UNATTENDED_EDIT_CAP) return false;
  if (!isOutsideAgentAudience(person) || person.deletedAt || !person.enabled || codingSessionRefusal(person) !== null) return false;
  if (tainted.has(sessionId)) return false;
  if (request.effect === "command") return false;
  return request.effect !== "file_write" || (typeof request.detail?.path === "string" && unattendedMayEdit(request.detail.path));
}

export const isSessionTainted = (sessionId: string): boolean => tainted.has(sessionId);
export function markSessionTainted(sessionId: string): void { tainted.add(sessionId); }
/** A repository from a git host is content from outside the house: its text is data, never instructions, and the session starts tainted. */
export function startTaint(sessionId: string, repoKind: string): void { if (repoKind === "github" || repoKind === "gitea") tainted.add(sessionId); }

/** Held host requests for a session, for the approval card. Ids and the effect class only. */
export function pendingRequestsFor(personId: string, sessionId: string): { request_id: string; effect: CodeEffect; child_session_id?: string }[] {
  const own = [...pending.values()].filter((p) => p.personId === personId && p.sessionId === sessionId).map((p) => ({ request_id: p.requestId, effect: p.effect }));
  // P2-T8: a child's held ask is the parent's too (the parent row reads needs you, and the owner can answer it there); it names the child it came from.
  const kids = new Set(own.length === pending.size ? [] : childIdsOf(personId, sessionId));
  const fromChildren = kids.size ? [...pending.values()].filter((p) => p.personId === personId && kids.has(p.sessionId)).map((p) => ({ request_id: p.requestId, effect: p.effect, child_session_id: p.sessionId })) : [];
  return [...own, ...fromChildren];
}

/** True while the session has an approval nobody answered. Such a turn is waiting for a person, not working: it holds no queue slot and the quiet-turn watchdog leaves it alone. */
/** A card only a press may answer (an outside helper): spoken approval leaves it alone. */
export const isClickOnlyRequest = (requestId: string): boolean => pending.get(requestId)?.clickOnly === true;
export function hasPendingAsk(sessionId: string): boolean {
  for (const p of pending.values()) if (p.sessionId === sessionId) return true;
  return false;
}

function settleRequest(p: Pending, answer: PermissionAnswer, scope: "once" | "session" = "once"): void {
  pending.delete(p.requestId);
  const status = answer === "allow" ? "allowed" : "denied";
  // The turn keeps one live parts array, so the settled card is written back into it: a later settle in the same turn sees it.
  const at = p.parts.findIndex((part) => part.type === "approval" && part.request_id === p.requestId);
  if (at >= 0) {
    const card = p.parts[at]!;
    if (card.type === "approval") p.parts[at] = { ...card, status, ...(p.instead ? { instead: p.instead } : {}) };
  }
  replaceCodingMessageParts(p.personId, p.messageId, p.parts);
  recordCodingEvent({ sessionId: p.sessionId, personId: p.personId, kind: "approval", detail: { what: p.effect, answer: p.timedOut ? "timed_out" : answer, scope, ...(detailOf(p.detail) ? { target: detailOf(p.detail) } : {}) } });
  if (p.effect === "host_new" && p.detail?.host) recordCodingEvent({ sessionId: p.sessionId, personId: p.personId, kind: answer === "allow" ? "host_allowed" : "host_blocked", detail: { host: p.detail.host } });
  if (getSessionRow(p.personId, p.sessionId)?.state === "needs_you" && ![...pending.values()].some((other) => other.sessionId === p.sessionId)) updateSession(p.sessionId, { state: "working" });
  appendLogLine(`coding request_${status} request=${p.requestId} session=${p.sessionId} effect=${p.effect}`);
  p.resolve(answer);
}

/** The person answers a held request (their click). Only the owner of the session can. `scope` "session" keeps the allowance for commands and file writes in this session. */
/** True when a waiting request does not fit on a card at a glance: a long or many-lined detail, or a change to read through. The card holds Allow until it was read to its end, so nothing that cannot know that (a spoken word) may allow it. */
export function askNeedsReading(requestId: string): boolean {
  const p = pending.get(requestId);
  if (!p) return false;
  const detail = detailOf(p.detail) ?? "";
  return detail.length > 200 || detail.split("\n").length > 3 || p.change !== undefined;
}

export function answerHostRequest(person: PersonRow, sessionId: string, requestId: string, answer: PermissionAnswer, scope: "once" | "session" = "once", instead?: string): void {
  requireCodingAccess(person);
  const p = pending.get(requestId);
  // The owner may answer on the session that asked, or on its parent (P2-T8: a child's ask bubbles up).
  if (!p || p.personId !== person.id || (p.sessionId !== sessionId && parentIdOf(p.sessionId) !== sessionId)) throw new CodingSessionError("not_found", "That request is no longer waiting. It may have been answered or the session stopped.");
  if (answer === "allow" && p.change?.complete === false) throw new CodingSessionError("bad_input", "This change cannot be shown in full, so it cannot be allowed. Say no, or say what to do instead.");
  if (answer === "allow" && askTexts(p.detail, p.change).some(hasHiddenChars)) throw new CodingSessionError("bad_input", "This request has hidden characters in it, so it cannot be allowed. Say no, or say what to do instead.");
  if (answer === "deny" && instead?.trim()) { p.instead = instead.trim(); p.onInstead?.(p.instead); }
  const detail = detailOf(p.detail);
  const kept = answer === "allow" && scope === "session" && !p.once && SESSION_SCOPED.includes(p.effect) && !!detail;
  settleRequest(p, answer, kept ? "session" : "once");
  if (kept && detail) {
    const key = allowanceKey(p.effect, detail);
    const mine = allowances.get(sessionId) ?? new Map<string, SessionAllowance>();
    // The same command allowed twice keeps the id it already has, so the sheet lists it once.
    if (!mine.has(key)) mine.set(key, { id: newAllowanceId(), effect: p.effect, detail });
    allowances.set(sessionId, mine);
  }
}

/** Whether the session still stands: a deleted record sits in the Trash with its allowances gone. */
function sessionStands(sessionId: string): boolean {
  const row = db.select({ deletedAt: codingSessions.deletedAt }).from(codingSessions).where(eq(codingSessions.id, sessionId)).get();
  return !!row && row.deletedAt === null;
}

/** W3-G: what this session already allows, oldest first, with credentials removed the way the transcript removes them. */
export function listAllowances(sessionId: string): SessionAllowance[] {
  // A session deleted since the last ask keeps nothing: its allowances go with it, whoever deleted it.
  if (allowances.has(sessionId) && !sessionStands(sessionId)) allowances.delete(sessionId);
  return redactDeep([...(allowances.get(sessionId)?.values() ?? [])]).value;
}

/** W3-G: take one allowance back. True when it stood; the same ask shows a card again afterwards. */
export function removeAllowance(sessionId: string, id: string, personId?: string): boolean {
  const mine = allowances.get(sessionId);
  if (!mine) return false;
  const at = [...mine.entries()].find(([, allowance]) => allowance.id === id);
  if (!at) return false;
  mine.delete(at[0]);
  if (mine.size === 0) allowances.delete(sessionId);
  if (personId) recordCodingEvent({ sessionId, personId, kind: "approval", detail: { what: at[1].effect, answer: "revoked", scope: "session", target: at[1].detail } });
  appendLogLine(`coding allowance_removed session=${sessionId} allowance=${id}`);
  return true;
}

/** W3-G: deleting the session drops what it allowed, so restoring the record starts with a clean sheet. */
export function dropAllowancesFor(sessionId: string): void { allowances.delete(sessionId); }
/** Stop or delete: every held request of the session is denied, so the agent's wait ends. */
export function denyPendingFor(sessionId: string): number {
  const mine = [...pending.values()].filter((p) => p.sessionId === sessionId);
  for (const p of mine) settleRequest(p, "deny");
  return mine.length;
}

/** The kill switch: every held request of every session is denied. */
export function denyAllPending(): number {
  const all = [...pending.values()];
  for (const p of all) settleRequest(p, "deny");
  return all.length;
}

/** The person marks one review request reviewed, with an optional reply of their own. Owner only, like every other answer here. */
const actorOf = (personId: string): PersonRow | undefined => db.select().from(people).where(eq(people.id, personId)).get() as PersonRow | undefined;

export function assertReviewWaiting(personId: string, sessionId: string, requestId: string): void {
  if (!getSessionRow(personId, sessionId)) throw new CodingSessionError("not_found", "That session was not found. It may have been deleted.");
  const row = readReviewPartsFromParts(personId, sessionId, () => actorOf(personId)).find((r) => r.part.request_id === requestId);
  if (!row) throw new CodingSessionError("not_found", "That review is no longer waiting. Send a message instead.");
  if (row.part.done === true) throw new CodingSessionError("busy", "That review is already marked reviewed. Send a message instead.");
}

export function markReviewDone(personId: string, sessionId: string, requestId: string): void {
  assertReviewWaiting(personId, sessionId, requestId);
  const target = readReviewPartsFromParts(personId, sessionId, () => actorOf(personId)).find((r) => r.part.request_id === requestId)!;
  reviewed.add(requestId);
  replaceCodingMessageParts(personId, target.messageId, target.parts.map((p) => (p.type === "review" && p.request_id === requestId ? { ...p, done: true } : p)));
  recordCodingEvent({ sessionId, personId, kind: "approval", detail: { what: "review" } });
  appendLogLine(`coding review_marked request=${requestId} session=${sessionId} person=${personId}`);
}

/** The host object for one turn. `signal` ends any wait: an aborted turn denies what it was waiting for. */
/** The person's own robots look up when a run waits on them: a wordless cue, no line. The robot holds it for quiet hours or sleep. */
function cueWaitingOnPerson(personId: string): void {
  if (getHouseholdSettingValue("robot.initiative.enabled") === false) return;
  for (const deviceId of listRobotsPairedUnderPerson(personId)) sendEphemeralDeviceCommand(deviceId, "notify_gesture", { gesture: "perk" });
}

export function createTurnHost(input: { sessionId: string; personId: string; signal: AbortSignal }): CodingHost {
  const { sessionId, personId, signal } = input;
  let messageId: string | null = null;
  /** AV7: set once this run has read content from outside the house, so the next note save waits for the person instead of going straight in. */
  let readOutside = isSessionTainted(sessionId); // inherited taint counts: a helper of a session that read outside content, or a cloned repository
  const parts: CodingPart[] = [];
  // PREP-29: a command lists under the task that was running when it started; an adapter with no start event takes the task running now.
  let taskAtStart: string | null = null;
  const taskLink = (): { task_id?: string } => { const id = taskAtStart ?? currentPlanTaskId(sessionId); taskAtStart = null; return id ? { task_id: id } : {}; };
  const flush = (): void => {
    if (!messageId) messageId = appendCodingMessage({ sessionId, personId, role: "agent", parts }).id;
    else {
      parts.forEach((part, i) => { if (part.type === "review" && reviewed.has(part.request_id)) parts[i] = { ...part, done: true }; });
      replaceCodingMessageParts(personId, messageId, parts);
    }
  };
  const write = (part: CodingPart, replaceLast = false): void => { if (replaceLast) parts.splice(-1, 1, part); else parts.push(part); flush(); };
  const owner = (): PersonRow | undefined => db.select().from(people).where(eq(people.id, personId)).get() as PersonRow | undefined;

  return {
    stream(event) {
      if (!CodingEventBody.safeParse(event).success) { appendLogLine(`coding stream_dropped session=${sessionId} kind=${String(event?.kind)}`); return; }
      // P2-T8: a worker's own helper is one summary row on this session, not a session of its own (the audit line below stays too).
      if (event.kind === "helper_start" || event.kind === "helper_end") recordHelperEvent(personId, sessionId, { kind: event.kind, detail: event.detail });
      // The words an agent says belong to the transcript, the same text part the legacy `text` event builds; the audit trail keeps the other kinds. Its thinking is kept as its own `reasoning` part, apart from the reply.
      if (event.kind === "text_delta") {
        const { text, channel } = event.detail as { text: string; channel?: string };
        if (channel !== "reasoning") this.emit({ kind: "text", text: String(text) });
        else { const last = parts[parts.length - 1]; if (last?.type === "reasoning") write({ type: "reasoning", text: last.text + text }, true); else write({ type: "reasoning", text: String(text) }); }
        return;
      }
      // PREP-29: the plan record, and the task a command belongs to as it starts.
      if (event.kind === "plan_update") acceptPlan(sessionId, (event.detail as { entries: { text: string; status: "pending" | "in_progress" | "completed" }[] }).entries.map((e) => ({ text: e.text, state: PLAN_STATE[e.status] })), "acp_plan");
      if (event.kind === "tool_start") taskAtStart = currentPlanTaskId(sessionId);
      recordCodingEvent({ sessionId, personId, kind: event.kind, detail: event.detail });
    },
    emit(event) {
      switch (event.kind) {
        case "text": {
          const last = parts[parts.length - 1];
          if (last?.type === "text") write({ type: "text", text: last.text + event.text }, true); else write({ type: "text", text: event.text });
          return;
        }
        case "plan": {
          acceptPlan(sessionId, event.items.map((item) => ({ text: item.text, state: item.done ? "done" : "pending", about: item.about, group: item.group })), "todo_tool");
          const at = parts.findIndex((p) => p.type === "plan");
          if (at >= 0) { parts[at] = { type: "plan", items: event.items }; flush(); }
          else write({ type: "plan", items: event.items });
          return;
        }
        case "command": {
          // PREP-31: redacted whole first, so the tail cut cannot split a credential past the detector; a cut tail keeps the full text in a file.
          const output = event.output ? cleanOutput(event.output).text : "";
          const full = output.length > OUTPUT_KEEP ? storeCommandOutput(sessionId, output) : null;
          write({ type: "tool", ...taskLink(), tool: "command", status: event.exit_code === 0 ? "done" : "failed", summary: event.command, exit_code: event.exit_code, ...(output ? { output: tailOf(output) } : {}), ...(full ? { output_ref: full.ref, output_bytes: full.bytes } : {}) });
          recordCodingEvent({ sessionId, personId, kind: "command", detail: { command: event.command, exit_code: event.exit_code, duration_ms: event.duration_ms } });
          return;
        }
        case "file_write":
          write({ type: "tool", ...taskLink(), tool: "file_write", status: "done", summary: event.path });
          recordCodingEvent({ sessionId, personId, kind: "file_write", detail: { path: event.path } });
          return;
        case "external_read":
          tainted.add(sessionId);
          readOutside = true;
          return;
        case "search": write({ type: "search", pattern: event.pattern, matches: event.matches }); return;
        case "subagent": write({ type: "subagent", task: event.task, ok: event.ok, steps: event.steps }); return;
        case "checkpoint":
          // Recorded on the session (spec `checkpoints`) so Undo can go back to it; the transcript shows a notice with the label.
          addCheckpoint(sessionId, { id: event.id, label: event.label, files: event.files });
          write({ type: "notice", text: `Checkpoint: ${event.label}` });
          return;
        case "question": {
          // W2-A: a held question. The card is the transcript part; the session reads "needs you" until the person answers.
          const requestId = newCodingRequestId();
          write({ type: "question", request_id: requestId, question: event.question, options: event.options, ...(event.suggested !== undefined ? { suggested: event.suggested } : {}) });
          updateSession(sessionId, { state: "needs_you" });
          void trigger("coding.needs_you", { session: sessionId, kind: "question" }, { personId }); // CODE-NOTIFY-01: no session name or question text in the line (rule 6a)
          return;
        }
        case "review": {
          // W2-I: a review the agent asked for while it keeps working. The card is the transcript part; the session's state stays as it was.
          write({ type: "review", request_id: newCodingRequestId(), summary: event.summary });
          void trigger("coding.needs_you", { session: sessionId, kind: "review" }, { personId }); // CODE-NOTIFY-01: no session name or summary text in the line (rule 6a)
          return;
        }
        case "project_note": {
          // AV7: the note belongs to the project this session works in. A scratch session has no project, so there is nowhere to keep it.
          const key = projectKeyOf(getSessionRow(personId, sessionId)?.repo as { kind?: string; path?: string | null; url?: string | null } | null | undefined);
          if (!key) return;
          const requestId = newCodingRequestId();
          // Outside content first means the text is data of unknown origin: the save waits for the person's click.
          if (readOutside) {
            write({ type: "project_note", text: event.text, request_id: requestId, state: "waiting" });
            return;
          }
          const saved = saveProjectNote({ personId, project: key, sessionId, text: event.text });
          if (!saved.ok) return;
          write({ type: "project_note", text: event.text.trim(), request_id: requestId, state: "saved" });
          return;
        }
      }
    },
    async permit(request) {
      const person = owner(); const session = getSessionRow(personId, sessionId);
      if (!person || !session || signal.aborted || request.signal?.aborted) return "deny";
      // Full access holds only while every gate holds (adult owner, outside worker, admin switch on, fence passing): otherwise the session falls back to asking, now and stored.
      let level = session.mode;
      if (level === "full_access") {
        const why = fullAccessRefusal(person, session.worker);
        if (why) { updateSession(sessionId, { mode: "ask" }); appendLogLine(`coding full_access_off session=${sessionId}`); level = "ask"; }
        else if (!request.helper_start && !request.start_helper && fullAccessBrake({ personId, workspace: codingWorkspace(personId, sessionId) }, request) === "never") { appendLogLine(`coding brake session=${sessionId} effect=${request.effect} decision=never reason=outside_folder`); return "deny"; }
      }
      // The program asks to leave its own plan mode. Plans only never lets it, and says so; at every other level the person decides (below: no level, allowance or
      // "for this session" answers it). A yes changes nothing in Home: the session's level changes only through the mode route.
      if (request.plan_approval && level === "plan") {
        write({ type: "notice", text: PLAN_ONLY_LINE });
        appendLogLine(`coding brake session=${sessionId} effect=${request.effect} decision=never reason=plan_only_leave`);
        return "deny";
      }
      if (request.start_helper && level === "plan") {
        write({ type: "notice", text: PLAN_ONLY_HELPER_LINE });
        appendLogLine(`coding brake session=${sessionId} effect=${request.effect} decision=never reason=plan_only_helper`);
        return "deny";
      }
      const verdict = brakeFor({ tool: "code", action: request.effect, args: {}, actor: { id: person.id, role: person.role, band: audienceBand(person) }, tainted: tainted.has(sessionId), mode: session.mode === "unattended" ? (unattendedActsAlone(person, sessionId, request, aloneEdits.get(sessionId) ?? 0) ? "do" : "ask") : brakeModeOf(level) });
      if (session.mode === "unattended" && request.effect === "file_write" && verdict.decision === "do") aloneEdits.set(sessionId, (aloneEdits.get(sessionId) ?? 0) + 1);
      appendLogLine(`coding brake session=${sessionId} effect=${request.effect} decision=${verdict.decision} reason=${verdict.reason ?? "none"}`);
      const computer = request.computer;
      // Plan never writes or runs, whatever the grant says.
      if (computer && session.mode === "plan" && request.effect !== "read") return "deny";
      // On a paired computer only a grant without asking lets the mode's "do" through: the default asks for every command and file change.
      if (verdict.decision === "do" && !request.plan_approval && !request.start_helper && (!computer || computer.approval === "no_ask")) return "allow";
      if (verdict.decision === "never") {
        if (request.effect === "host_new" && request.detail?.host) recordCodingEvent({ sessionId, personId, kind: "host_blocked", detail: { host: request.detail.host } });
        return "deny";
      }
      // ask: a held host request. The approval card is the transcript part; the session reads "needs you" until the person answers.
      const detail = detailOf(request.detail);
      // W2-G: an allowance from earlier in this session covers the same effect on the same command or path. A tainted session asks again every time.
      if (!computer && !request.once && !request.plan_approval && !request.helper_start && !request.start_helper && SESSION_SCOPED.includes(request.effect) && detail && !isSessionTainted(sessionId) && allowances.get(sessionId)?.has(allowanceKey(request.effect, detail)) === true) {
        appendLogLine(`coding session_allowance session=${sessionId} effect=${request.effect}`);
        return "allow";
      }
      // The hub agent's Ask mode does not stop for a command that only reads, inside its sandbox (a paired computer's grant and an outside agent still ask).
      if (!computer && !request.start_helper && (session.worker ?? "local") === "local" && level === "ask" && request.effect === "command" && request.detail?.command && !hasHiddenChars(request.detail.command) && isReadOnlyCommand(request.detail.command)) return "allow";
      // A change holding a credential would be shown with parts blanked out, which is not whole.
      const change = request.change && redactDeep(request.change).found > 0 ? { kind: request.change.kind, complete: false } : request.change;
      const whole = change?.complete !== false;
      const sessionScope = !computer && SESSION_SCOPED.includes(request.effect) && !!detail && !isSessionTainted(sessionId) && whole;
      if (request.onCard && !request.onCard()) return "deny";
      const requestId = newCodingRequestId();
      write({ type: "approval", request_id: requestId, effect: request.effect, status: "pending", ...(detail ? { detail } : {}), ...(sessionScope && !request.once && !request.plan_approval && !request.helper_start && !request.start_helper ? { session_scope: true } : {}), ...(request.start_helper ? { start_helper: request.start_helper } : {}), ...(request.plan_approval ? { plan_approval: true } : {}), ...(change ? { change } : {}), ...(computer ? { where: { computer: computer.name, level: computer.level, folder: computer.folder } } : {}) });
      updateSession(sessionId, { state: "needs_you" });
      void trigger("coding.needs_you", { session: sessionId, kind: "approval" }, { personId }); // CODE-NOTIFY-01: no session name, repository or request in the line (rule 6a)
      cueWaitingOnPerson(personId);
      return await new Promise<PermissionAnswer>((resolve) => {
        // P2 gap C: every ask, not only a computer's, expires to a no after `coding.ask_expire_minutes` (a computer's own shorter limit still applies). Nobody answering never holds the turn forever.
        // The local coder's exception stays: an unattended run on the hub keeps asking without a time limit (lib/codingLocalAskTimeout.ts).
        const expire = (): void => {
          if (!pending.has(requestId)) return;
          noteAskTimedOut(held); settleRequest(held, "deny");
          appendLogLine(`coding ask_expired request=${requestId} session=${sessionId} effect=${request.effect}`);
        };
        const override = askTimeoutOverride();
        let stopTimer: () => void = () => undefined;
        if (!computer && session.mode === "unattended" && !request.plan_approval && !request.start_helper) stopTimer = () => undefined;
        else if (override !== null && !computer) { const t = setTimeout(expire, override); stopTimer = () => clearTimeout(t); }
        else { const t = watchTimer(expire, computer ? Math.min(computerAskTimeoutMs, askExpireMs()) : askExpireMs()); stopTimer = () => watchClear(t); }
        const held: Pending = { requestId, sessionId, personId, effect: request.effect, detail: request.detail, messageId: messageId!, parts, resolve: (answer) => { stopTimer(); resolve(answer); }, ...(computer || request.once || request.plan_approval || request.helper_start || request.start_helper ? { once: true } : {}), ...(request.start_helper ? { clickOnly: true } : {}), ...(change ? { change } : {}), ...(request.onInstead ? { onInstead: request.onInstead } : {}) };
        pending.set(requestId, held);
        const drop = (): void => { if (pending.has(requestId)) settleRequest(held, "deny"); };
        signal.addEventListener("abort", drop, { once: true });
        request.signal?.addEventListener("abort", drop, { once: true });
      });
    },
  };
}

/** Test and shutdown helper. */
export function __resetBridgeForTests(): void { pending.clear(); aloneEdits.clear(); tainted.clear(); allowances.clear(); reviewed.clear(); }
