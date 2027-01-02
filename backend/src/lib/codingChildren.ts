// P2-T8 (decision 26): a session keeps one main worker and hands parts of its work to sub-sessions. A child is a real Code session with its own record, its own worktree
// (when the parent works in a project), its own lane (the local queue, or the outside-agent lane that `coding.max_external_sessions` caps) and a parent link on its row.
// Rules, in one place:
//   - one level: a child never starts children (depth limit 1);
//   - at most `coding.max_children_per_session` live children per session (default 4);
//   - an outside agent (Claude Code, Codex, the Claude API worker) never starts another outside agent: its `start_helper` starts a LOCAL helper only;
//   - the local coder's `start_helper` may name an outside worker, and that starts only after the person presses the card (lib/codingTurns.ts), which no level or spoken yes answers;
//   - the Home tool is offered to Codex and Claude Code through MCP passthrough; Pi has no MCP, so the local coder and the Claude API worker get it from Home's own Pi extension (lib/codingPiLaunch.ts);
//   - a minor never starts an outside child (createCodingSession's own check).
// The wire, the approval bridge and the turn host read the link through lib/codingChildLinks.ts. Rule 6a: log lines here carry ids and counts, never a brief or a title.
import { and, eq, isNull } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db";
import { codingProjects, codingSessions } from "@/db/schema";
import { CodingSessionError, createCodingSession, getCodingSession, getSessionRow, markSessionDeleted, requireCodingAccess, type CodingSessionWire } from "@/lib/codingSessions";
import { isSessionTainted, markSessionTainted, type OutsideHelper } from "@/lib/codingBridge";
import { localNotReadyLine } from "@/lib/codingLocalReady";
import { outsideCredentialReady, outsidePolicyRefusal, outsideSetupLine } from "@/lib/codingOutside";
import { workerOutLine } from "@/lib/codingWorkerOut";
import { isOutsideAgentAudience } from "@/lib/audience";
import { hasHiddenChars } from "@/lib/hiddenChars";
import { redactDeep } from "@/lib/codingRedact";
import type { CodingMessageWire } from "@/lib/codingTranscript";
import { stopCountOf } from "@/lib/codingLocalChildren";
import { assignPlanItem, currentPlanTaskId } from "@/lib/codingPlan";
import { childAggregates, childIdsOf, recordChildResult } from "@/lib/codingChildLinks";
import { createWorktree, removeWorktreeFor, type WorktreeWire } from "@/lib/codingProjects";
import { submitTurn } from "@/lib/codingTurns";
import { getHouseholdSettingValue } from "@/lib/settings";
import { appendLogLine } from "@/lib/log";
import type { PersonRow } from "@/types";

export { listHelperSummaries, recordHelperEvent, type HelperSummary } from "@/lib/codingChildLinks";

/** The cap on live children of one session (`coding.max_children_per_session`, 4 unless set). */
export const DEFAULT_MAX_CHILDREN = 4;
let capOverride: number | null = null;
export function __setMaxChildrenForTests(n: number | null): void { capOverride = n; }
export function maxChildrenPerSession(): number {
  if (capOverride !== null) return capOverride;
  const v = getHouseholdSettingValue("coding.max_children_per_session");
  return typeof v === "number" && Number.isFinite(v) && v >= 1 ? Math.floor(v) : DEFAULT_MAX_CHILDREN;
}

/** Why this session cannot have one more helper now, or null. Read before a person is asked to approve one, and again when it starts. */
export function helperCapRefusal(personId: string, parentId: string): string | null {
  const cap = maxChildrenPerSession();
  return childIdsOf(personId, parentId).length < cap ? null
    : `A session can have at most ${cap} ${cap === 1 ? "helper" : "helpers"} at once. Delete one you are done with, or ask an admin to raise the limit in Settings, AI and media, Coding.`;
}

type Worker = "local" | "claude-code" | "codex" | "claude-api";
export const SpawnChildInput = z.object({
  worker: z.enum(["local", "claude-code", "codex", "claude-api"]).default("local"),
  /** What the helper should do: its first message. */
  brief: z.string().trim().min(1).max(20_000),
  title: z.string().trim().min(1).max(120).optional(),
  model: z.string().min(1).max(200).regex(/^[A-Za-z0-9][A-Za-z0-9._:/-]*$/).optional(),
  effort: z.enum(["low", "medium", "high", "xhigh", "max"]).optional(),
  /** delegate: part of the work. review: a read-only check of the parent's changes. (helper is the worker's own sub-agent, never started here.) */
  kind: z.enum(["delegate", "review"]).default("delegate"),
  /** PREP-31: the parent's plan item this helper takes on. */
  task_id: z.string().max(80).optional(),
}).strict();
export type SpawnChildInput = z.input<typeof SpawnChildInput>;

export interface SpawnResult { child: CodingSessionWire; turn_id: string; worktree: WorktreeWire | null; worktree_error: string | null }
export const isOutsideWorker = (worker: string | null | undefined): worker is OutsideHelper => !!worker && worker !== "local";

const WORKER_NAME: Record<Worker, string> = { local: "the local coder", "claude-code": "Claude Code", codex: "Codex", "claude-api": "Claude API" };
const ACCOUNT: Record<OutsideHelper, string> = { "claude-code": "your own Claude account or plan (Anthropic)", codex: "your own Codex account or plan (OpenAI)", "claude-api": "your own Claude API account, billed by use (Anthropic)" };
/** The longest brief a tool may hand to a helper: what a person can still read on the card. */
export const HELPER_BRIEF_MAX = 8_000;
/** The refusal an outside agent gets when it asks for another outside agent, with the way to do it by hand. */
export const outsideByHandLine = (worker: OutsideHelper): string =>
  `Home does not let an outside agent start another outside agent. To do it yourself: start a new session, choose ${WORKER_NAME[worker]} as who does the work, and paste the brief. You can still ask for a local helper here.`;

/** Why this person cannot have this outside helper now, or null: the same checks a new session runs, read before a card is shown. */
export function outsideHelperRefusal(person: PersonRow, worker: OutsideHelper, brief: string, title: string | undefined): string | null {
  if (!isOutsideAgentAudience(person)) return "Only adults can use an outside coding agent. Ask an adult in your home to start the session.";
  const policy = outsidePolicyRefusal(person.id, worker);
  if (policy) return policy;
  if (!outsideCredentialReady(person.id, worker)) return outsideSetupLine(worker);
  const out = workerOutLine(person, worker);
  if (out) return out;
  if (brief.length > HELPER_BRIEF_MAX) return `That brief is too long for a helper. Keep it under ${HELPER_BRIEF_MAX.toLocaleString("en-US")} characters and try again.`;
  if (hasHiddenChars(`${brief}\n${title ?? ""}`)) return "The brief has hidden characters, so it cannot be shown to the person as it is. Write it again in plain text.";
  if (redactDeep({ brief, title: title ?? "" }).found > 0) return "The brief holds something that looks like a password or key, so it is not sent to an outside agent. Take it out and ask again.";
  return null;
}

/** Everything the person reads before an outside helper starts: who, which model, where, whose account, and the whole brief. */
export function outsideHelperCard(person: PersonRow, parentId: string, ask: { worker: OutsideHelper; brief: string; title?: string; model?: string; effort?: string }): string {
  const parent = getSessionRow(person.id, parentId);
  const repo = (parent?.repo ?? {}) as { kind?: string; path?: string | null; url?: string | null };
  const project = repo.kind === "hub_folder" ? db.select().from(codingProjects).where(and(eq(codingProjects.personId, person.id), eq(codingProjects.path, String(repo.path ?? "")), eq(codingProjects.kind, "repo"))).get() : undefined;
  const folder = project ? `its own copy (worktree) of ${repo.path}` : repo.kind === "hub_folder" ? String(repo.path) : repo.kind === "github" || repo.kind === "gitea" ? `its own copy of ${repo.url ?? "this repository"}` : "its own new empty folder (it does not see this session's files)";
  const mounts = (parent?.mounts ?? []) as { path?: string }[];
  return [
    `Helper: ${WORKER_NAME[ask.worker]}`,
    `Model: ${ask.model ?? "the usual one"}${ask.effort ? `, effort ${ask.effort}` : ""}`,
    `Folder: ${folder}${mounts.length ? `, and the extra folders of this session` : ""}`,
    `Uses: ${ACCOUNT[ask.worker]}. The brief is sent to them.`,
    ...(isSessionTainted(parentId) ? ["Note: this session has read content from outside the house. Read the brief carefully."] : []),
    ...(ask.title ? [`Name: ${ask.title.replace(/\s+/g, " ")}`] : []), // one line: a name cannot draw lines of its own on the card
    "",
    "Brief:",
    ask.brief,
  ].join("\n");
}

/** Starts a child session of one of the person's own sessions and sends it its brief. `via` says who asked: the person (the route) or the parent's own agent (the Home tool).
 *  `approvedOutside` is set only by the turn host after the person pressed the card for an outside helper (lib/codingTurns.ts). */
export async function spawnChild(person: PersonRow, parentId: string, input: SpawnChildInput, opts: { via?: "person" | "agent"; signal?: AbortSignal; approvedOutside?: boolean } = {}): Promise<SpawnResult> {
  requireCodingAccess(person);
  const parent = getSessionRow(person.id, parentId);
  if (!parent) throw new CodingSessionError("not_found", "That session was not found. It may have been deleted.");
  const parsed = SpawnChildInput.safeParse(input);
  if (!parsed.success) throw new CodingSessionError("bad_input", "A helper needs a short brief saying what to do. Write it, then try again.");
  const body = parsed.data;
  if (parent.parentSessionId) throw new CodingSessionError("not_allowed", "A helper cannot start helpers of its own. Ask the main session to start it.");
  if (isOutsideWorker(body.worker) && isOutsideWorker(parent.worker)) throw new CodingSessionError("not_allowed", outsideByHandLine(body.worker));
  if (isOutsideWorker(body.worker) && opts.via === "agent" && !opts.approvedOutside) throw new CodingSessionError("not_allowed", "An outside helper starts only after the person presses its card.");
  const stoppedBefore = stopCountOf(parent.id);
  if (body.worker === "local") {
    const notReady = await localNotReadyLine(person);
    if (notReady) throw new CodingSessionError("not_allowed", notReady);
  }
  const full = helperCapRefusal(person.id, parent.id);
  if (full) throw new CodingSessionError("busy", full);
  const title = body.title ?? `Helper: ${body.brief.replace(/\s+/g, " ").slice(0, 80)}`;
  // The child asks before it edits or runs (mode ask; a review child is read-only, mode plan), whatever the parent's mode: a parent's "do it alone" is not handed down.
  const child = createCodingSession(person, {
    title, repo: parent.repo as never, environment_id: parent.environmentId, ...(parent.computerFolder ? { folder: parent.computerFolder } : {}), mode: body.kind === "review" ? "plan" : "ask",
    worker: body.worker as Worker, network: parent.network, ...(parent.mounts ? { mounts: parent.mounts } : {}),
    ...(body.model ? { model_id: body.model } : {}), ...(body.effort ? { effort: body.effort } : {}),
  }, { parent: { session_id: parent.id, kind: body.kind } });
  let worktree: WorktreeWire | null = null; let worktreeError: string | null = null;
  const project = (parent.repo as { kind?: string; path?: string | null }).kind === "hub_folder"
    ? db.select().from(codingProjects).where(and(eq(codingProjects.personId, person.id), eq(codingProjects.path, String((parent.repo as { path?: string | null }).path ?? "")), eq(codingProjects.kind, "repo"))).get() : undefined;
  if (project) {
    try { worktree = await createWorktree(person, project.id, { session_id: child.id, name: `helper-${(body.title ?? body.brief).replace(/\s+/g, " ").slice(0, 32).trim() || child.id.slice(-6)}` }); }
    catch (e) { worktreeError = e instanceof CodingSessionError ? e.message : "The helper's own worktree could not be made."; appendLogLine(`coding child_worktree_failed session=${child.id}`); }
  }
  // Making the worktree takes a while: a Stop or delete of the main session meanwhile means the helper never starts.
  if (opts.signal?.aborted || stopCountOf(parent.id) !== stoppedBefore || !getSessionRow(person.id, parent.id)) {
    markSessionDeleted(person, child.id);
    if (worktree && project) await removeWorktreeFor(person, project.id, worktree.id, true).catch(() => undefined);
    throw new CodingSessionError("busy", "The main session was stopped, so the helper was not started. Ask for it again when you carry on.");
  }
  if (isSessionTainted(parent.id)) markSessionTainted(child.id); // a brief written after reading outside content carries that with it
  try {
    // PREP-31: the helper takes on the plan item its call names; an agent that knows no ids hands over the one it was working on.
    const taskId = body.task_id ?? (opts.via === "agent" ? currentPlanTaskId(parentId) : null);
    if (taskId) assignPlanItem(parentId, taskId, child.id);
    const turn = submitTurn(person, child.id, body.brief);
    appendLogLine(`coding child_spawned parent=${parent.id} child=${child.id} via=${opts.via ?? "person"}`);
    return { child: getCodingSession(person, child.id) ?? child, turn_id: turn.turn_id, worktree, worktree_error: worktreeError };
  } catch (e) {
    // A child that cannot start (the agent is not set up) is not left behind as an empty row that would count against the cap.
    markSessionDeleted(person, child.id);
    if (worktree && project) await removeWorktreeFor(person, project.id, worktree.id, true).catch(() => undefined);
    throw e;
  }
}

export interface ChildSummary { session_id: string; title: string; worker: Worker; kind: "delegate" | "helper" | "review"; state: string; usage: { input_tokens: number; output_tokens: number }; created_at: string; last_activity_at: string }
/** A session's live children, oldest first, with their own state and tokens: what the parent card shows. Owner only. */
export function childrenOf(person: Pick<PersonRow, "id">, parentId: string): ChildSummary[] {
  return db.select().from(codingSessions).where(and(eq(codingSessions.personId, person.id), eq(codingSessions.parentSessionId, parentId), isNull(codingSessions.deletedAt))).orderBy(codingSessions.createdAt).all()
    .map((r) => ({ session_id: r.id, title: r.title, worker: (r.worker ?? "local") as Worker, kind: r.parentKind ?? "delegate", state: r.state, usage: r.usage, created_at: r.createdAt, last_activity_at: r.lastActivityAt }));
}

/** Own tokens, the children's and their sum, for the usage panel's roll-up. The accounts usage store (coding_usage) carries the same parent link per turn. */
export function usageWithChildren(person: Pick<PersonRow, "id">, sessionId: string): { own: { input_tokens: number; output_tokens: number }; children: { input_tokens: number; output_tokens: number }; with_children: { input_tokens: number; output_tokens: number } } {
  const row = getSessionRow(person.id, sessionId);
  const own = { input_tokens: row?.usage.input_tokens ?? 0, output_tokens: row?.usage.output_tokens ?? 0 };
  const kids = childAggregates(person.id, [sessionId]).get(sessionId);
  const children = { input_tokens: kids?.input_tokens ?? 0, output_tokens: kids?.output_tokens ?? 0 };
  return { own, children, with_children: { input_tokens: own.input_tokens + children.input_tokens, output_tokens: own.output_tokens + children.output_tokens } };
}

// ---------------------------------------------------------------- the Home tool

export interface HomeTool { name: string; description: string; inputSchema: Record<string, unknown> }
export const HELPER_TOOL_DESCRIPTION = "Start a helper session to do part of the work, in its own folder. Write the brief with: the goal, the files or area, what done looks like, and what not to touch. worker is local (this home's own coder, the default), codex, claude-code or claude-api; name an outside one only when the person asked for it. Its answer comes back to you as a note in a later turn.";
const START_HELPER: HomeTool = {
  name: "start_helper",
  description: HELPER_TOOL_DESCRIPTION,
  inputSchema: { type: "object", additionalProperties: false, required: ["brief"], properties: { worker: { type: "string", enum: ["local", "codex", "claude-code", "claude-api"] }, brief: { type: "string", description: "The goal, the files or area, what done looks like, what not to touch." }, title: { type: "string", description: "A short name for the helper." }, model: { type: "string" }, effort: { type: "string", enum: ["low", "medium", "high", "xhigh", "max"] } } },
};
/** The Home tools a worker is offered over MCP passthrough: Codex and Claude Code only. Pi runs the local coder and the Claude API worker and has no MCP, so it is offered none. */
export function homeToolsFor(worker: string | null | undefined): HomeTool[] {
  return worker === "codex" || worker === "claude-code" ? [START_HELPER] : [];
}
const StartHelperArgs = SpawnChildInput.pick({ brief: true, title: true, model: true, effort: true }).extend({ worker: z.enum(["local", "claude-code", "codex", "claude-api"]).optional() }).strict();

/** One call of a Home tool from the agent of `sessionId`. The session must be the person's own and its worker must be offered the tool, which for these agents starts a local helper only. */
export async function callHomeTool(person: PersonRow, sessionId: string, name: string, args: unknown): Promise<{ child_session_id: string; turn_id: string }> {
  const session = getSessionRow(person.id, sessionId);
  if (!session) throw new CodingSessionError("not_found", "That session was not found. It may have been deleted.");
  if (!homeToolsFor(session.worker).some((t) => t.name === name)) throw new CodingSessionError("not_allowed", "That tool is not offered to this session's agent.");
  const parsed = StartHelperArgs.safeParse(args);
  if (!parsed.success) throw new CodingSessionError("bad_input", "start_helper takes a brief and, if wanted, a worker, a title, a model and an effort. Write a brief and try again.");
  const { worker, ...rest } = parsed.data;
  if (isOutsideWorker(worker)) throw new CodingSessionError("not_allowed", outsideByHandLine(worker));
  const made = await spawnChild(person, sessionId, { worker: "local", ...rest }, { via: "agent" });
  return { child_session_id: made.child.id, turn_id: made.turn_id };
}

// ---------------------------------------------------------------- the helper's answer, back to the parent

const ANSWER_CLIP = 1500;
/** The first turn of a helper ended: its parent gets one summary row (the card and the next-turn note read it). A tainted helper taints its parent. */
export function reportChildResult(personId: string, childId: string, state: "done" | "failed" | "cancelled", transcript: () => CodingMessageWire[]): void {
  const child = getSessionRow(personId, childId);
  const parentId = child?.parentSessionId;
  if (!child || !parentId || !getSessionRow(personId, parentId)) return;
  const messages = transcript();
  const brief = messages.find((m) => m.role === "user")?.parts.find((p) => p.type === "text");
  const answer = messages.filter((m) => m.role === "agent").flatMap((m) => m.parts).filter((p) => p.type === "text").map((p) => (p.type === "text" ? p.text : "")).join("\n").trim();
  const clipped = String(redactDeep(answer).value).slice(-ANSWER_CLIP) || (state === "done" ? "The helper finished without a written answer." : state === "failed" ? "The helper could not finish." : "The helper was stopped before it answered.");
  const branch = (child.repo as { work_branch?: string | null }).work_branch;
  const wrote = recordChildResult(personId, parentId, { childId, name: child.title, task: brief?.type === "text" ? brief.text : null, state, summary: branch ? `${clipped}\nBranch: ${branch}` : clipped });
  if (wrote && isSessionTainted(childId)) markSessionTainted(parentId);
}
