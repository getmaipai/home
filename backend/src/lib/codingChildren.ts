// P2-T8 (decision 26): a session keeps one main worker and hands parts of its work to sub-sessions. A child is a real Code session with its own record, its own worktree
// (when the parent works in a project), its own lane (the local queue, or the outside-agent lane that `coding.max_external_sessions` caps) and a parent link on its row.
// Rules, in one place:
//   - one level: a child never starts children (depth limit 1);
//   - at most `coding.max_children_per_session` live children per session (default 4);
//   - an outside agent (Claude Code, Codex, the Claude API worker) never starts another outside agent: the Home tool it is offered starts a LOCAL helper only;
//   - the Home tool is offered to Codex and Claude Code through MCP passthrough; Pi has no MCP, so the local coder gets the code agent's own start_local_helper tool instead (lib/codingPi.ts);
//   - a minor never starts an outside child (createCodingSession's own check).
// The wire, the approval bridge and the turn host read the link through lib/codingChildLinks.ts. Rule 6a: log lines here carry ids and counts, never a brief or a title.
import { and, eq, isNull } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db";
import { codingProjects, codingSessions } from "@/db/schema";
import { CodingSessionError, createCodingSession, getCodingSession, getSessionRow, markSessionDeleted, requireCodingAccess, type CodingSessionWire } from "@/lib/codingSessions";
import { isSessionTainted, markSessionTainted } from "@/lib/codingBridge";
import { stopCountOf } from "@/lib/codingLocalChildren";
import { assignPlanItem, currentPlanTaskId } from "@/lib/codingPlan";
import { childAggregates, childIdsOf } from "@/lib/codingChildLinks";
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
const isOutside = (worker: string | null | undefined): boolean => !!worker && worker !== "local";

/** Starts a child session of one of the person's own sessions and sends it its brief. `via` says who asked: the person (the route) or the parent's own agent (the Home tool). */
export async function spawnChild(person: PersonRow, parentId: string, input: SpawnChildInput, opts: { via?: "person" | "agent"; signal?: AbortSignal } = {}): Promise<SpawnResult> {
  requireCodingAccess(person);
  const parent = getSessionRow(person.id, parentId);
  if (!parent) throw new CodingSessionError("not_found", "That session was not found. It may have been deleted.");
  const parsed = SpawnChildInput.safeParse(input);
  if (!parsed.success) throw new CodingSessionError("bad_input", "A helper needs a short brief saying what to do. Write it, then try again.");
  const body = parsed.data;
  if (parent.parentSessionId) throw new CodingSessionError("not_allowed", "A helper cannot start helpers of its own. Ask the main session to start it.");
  if (isOutside(body.worker) && (isOutside(parent.worker) || opts.via === "agent")) {
    throw new CodingSessionError("not_allowed", "An outside agent cannot start another outside agent. Start a local helper instead, or start the other agent yourself from the main chat.");
  }
  const full = helperCapRefusal(person.id, parent.id);
  if (full) throw new CodingSessionError("busy", full);
  const stoppedBefore = stopCountOf(parent.id);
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
const START_LOCAL_HELPER: HomeTool = {
  name: "start_local_helper",
  description: "Start a helper session on this home's own local coder to do part of the work, in its own worktree. Give it a short brief. It reports back in its own session; you cannot start another outside agent this way.",
  inputSchema: { type: "object", additionalProperties: false, required: ["brief"], properties: { brief: { type: "string", description: "What the helper should do." }, title: { type: "string", description: "A short name for the helper." } } },
};
/** The Home tools a worker is offered over MCP passthrough: Codex and Claude Code only. Pi runs the local coder and the Claude API worker and has no MCP, so it is offered none. */
export function homeToolsFor(worker: string | null | undefined): HomeTool[] {
  return worker === "codex" || worker === "claude-code" ? [START_LOCAL_HELPER] : [];
}
const StartLocalHelperArgs = z.object({ brief: z.string(), title: z.string().optional() }).strict();

/** One call of a Home tool from the agent of `sessionId`. The session must be the person's own and its worker must be offered the tool. */
export async function callHomeTool(person: PersonRow, sessionId: string, name: string, args: unknown): Promise<{ child_session_id: string; turn_id: string }> {
  const session = getSessionRow(person.id, sessionId);
  if (!session) throw new CodingSessionError("not_found", "That session was not found. It may have been deleted.");
  if (!homeToolsFor(session.worker).some((t) => t.name === name)) throw new CodingSessionError("not_allowed", "That tool is not offered to this session's agent.");
  const parsed = StartLocalHelperArgs.safeParse(args);
  if (!parsed.success) throw new CodingSessionError("bad_input", "start_local_helper only starts a local helper. It takes a brief and an optional title, nothing else.");
  const made = await spawnChild(person, sessionId, { worker: "local", brief: parsed.data.brief, ...(parsed.data.title ? { title: parsed.data.title } : {}) }, { via: "agent" });
  return { child_session_id: made.child.id, turn_id: made.turn_id };
}
