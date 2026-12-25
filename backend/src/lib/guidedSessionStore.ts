// HOME-07: guided sessions. A package that walks a person through "step N of M" over several turns stores one session per conversation
// here; the chat chip, the `guided_step` tool (lib/guidedSessionTool.ts) and /api/guided-sessions all read and change it through this file.
// The arithmetic is lib/guidedSession.ts (the shared step counter). Home-only runtime state: no spec record, so no spec change.
//
// An advance asked for by the tool is only a request (`pending_advance_turn`). It applies when that turn's answer is stored with text in it,
// so the person always hears about the move; a turn that fails, answers with nothing, or is replaced by a later turn applies nothing.
import { and, eq, inArray } from "drizzle-orm";
import { db } from "@/db";
import { conversationTurns, conversations, guidedSessions } from "@/db/schema";
import { nextHlc } from "@/lib/hlc";
import { randomSuffix } from "@/lib/id";
import { advance, goBack, startGuided, stepLabel } from "@/lib/guidedSession";
import { loadManifestOnly, meetsMinRole } from "@/lib/plugins";
import { mayUse } from "@/lib/filter/pass";
import type { PersonRow } from "@/types";

export const GUIDED_MAX_STEPS = 50;
export const GUIDED_TITLE_MAX = 80;
export const GUIDED_STEP_TEXT_MAX = 2000;
export const GUIDED_PACKAGE_ID_MAX = 100;

export type GuidedState = "running" | "paused" | "done" | "cancelled";
/** `check` is an optional line for the assistant: what to confirm before it moves the person on. */
export interface GuidedStepDef { title: string; text: string; check?: string }
export const GUIDED_CHECK_MAX = 500;
export interface GuidedView {
  id: string; conversation_id: string; person_id: string; package_id: string; title: string;
  total_steps: number; current_step: number; steps: GuidedStepDef[]; state: GuidedState;
  /** "Step 2 of 5", or "Done: 5 of 5 steps". */
  label: string; current_title: string; created_at: string; updated_at: string;
}
export type GuidedResult<T> = { ok: true; value: T } | { ok: false; status: 400 | 404 | 409; error: string };

type Row = typeof guidedSessions.$inferSelect;
const OPEN: GuidedState[] = ["running", "paused"];
const fail = (status: 400 | 404 | 409, error: string): { ok: false; status: 400 | 404 | 409; error: string } => ({ ok: false, status, error });

function stepsOf(row: Row): GuidedStepDef[] {
  try { const parsed = JSON.parse(row.steps) as unknown; return Array.isArray(parsed) ? (parsed as GuidedStepDef[]) : []; } catch { return []; }
}
function toView(row: Row): GuidedView {
  const steps = stepsOf(row);
  const done = row.state === "done";
  return {
    id: row.id, conversation_id: row.conversationId, person_id: row.personId, package_id: row.packageId, title: row.title,
    total_steps: row.totalSteps, current_step: row.currentStep, steps, state: row.state,
    label: stepLabel({ step: row.currentStep, total: row.totalSteps, done }), current_title: steps[row.currentStep - 1]?.title ?? "",
    created_at: row.createdAt, updated_at: row.updatedAt,
  };
}
const byId = (id: string): Row | undefined => db.select().from(guidedSessions).where(eq(guidedSessions.id, id)).get();

function write(row: Row, patch: Partial<Pick<Row, "currentStep" | "state" | "pendingAdvanceTurn">>): Row {
  const next = { ...patch, updatedAt: new Date().toISOString(), hlc: nextHlc() };
  db.update(guidedSessions).set(next).where(eq(guidedSessions.id, row.id)).run();
  return { ...row, ...next };
}

/** The turns with an advance request waiting. The column holds a JSON list of turn ids (an older row holds one bare id). */
function pendingOf(row: Row): string[] {
  const raw = row.pendingAdvanceTurn;
  if (!raw) return [];
  if (!raw.startsWith("[")) return [raw];
  try { const parsed = JSON.parse(raw) as unknown; return Array.isArray(parsed) ? parsed.filter((id): id is string => typeof id === "string") : []; } catch { return []; }
}
const encodePending = (ids: string[]): string | null => (ids.length === 0 ? null : JSON.stringify(ids));
/** A turn still "running" after this long died without storing its answer; its request is dropped. */
const STALE_TURN_MS = 30 * 60 * 1000;
const NORMAL_ANSWER_SOURCES = new Set(["model", "plugin"]);

/** Apply or drop the tool's advance requests, each by its own turn (a request is judged only by the turn that made it). `turnId` is the turn now
 * reading: a request whose turn left no row at all is dropped when another turn reads. An advance applies only for a stored, normal, non-empty
 * answer: a refused, policy, failed, cancelled or empty answer never moves the person. */
function settle(row: Row, turnId?: string): Row {
  const pending = pendingOf(row);
  if (pending.length === 0) return row;
  if (row.state !== "running") return write(row, { pendingAdvanceTurn: null });
  let current = row.currentStep;
  let state: GuidedState = row.state;
  const keep: string[] = [];
  for (const id of pending) {
    const answer = db.select({ replyText: conversationTurns.replyText, status: conversationTurns.status, source: conversationTurns.source, safetyAction: conversationTurns.safetyAction, createdAt: conversationTurns.createdAt })
      .from(conversationTurns).where(and(eq(conversationTurns.id, id), eq(conversationTurns.conversationId, row.conversationId))).get();
    if (!answer) { if (turnId === undefined || turnId === id) keep.push(id); continue; }
    // A real turn row exists from the moment the turn begins, with status "running" and no text: the answer is not stored yet, so wait for it.
    if (answer.status === "running") { if (Date.now() - Date.parse(answer.createdAt) < STALE_TURN_MS) keep.push(id); continue; }
    const normal = answer.status === "done" && NORMAL_ANSWER_SOURCES.has(answer.source) && answer.safetyAction !== "refuse" && answer.replyText.trim() !== "";
    if (!normal || state !== "running") continue;
    const moved = advance({ step: current, total: row.totalSteps, done: false });
    current = moved.step;
    if (moved.done) state = "done";
  }
  if (current === row.currentStep && state === row.state && JSON.stringify(keep) === JSON.stringify(pending)) return row;
  return write(row, { currentStep: current, state, pendingAdvanceTurn: state === "done" ? null : encodePending(keep) });
}

function openRow(personId: string, conversationId: string, turnId?: string): Row | undefined {
  const row = db.select().from(guidedSessions)
    .where(and(eq(guidedSessions.conversationId, conversationId), eq(guidedSessions.personId, personId), inArray(guidedSessions.state, OPEN))).get();
  return row ? settle(row, turnId) : undefined;
}

/** The person's open (running or paused) session in a conversation, or null. A finished request is applied first. */
export function getCurrentGuided(personId: string, conversationId: string, turnId?: string): GuidedView | null {
  const row = openRow(personId, conversationId, turnId);
  return row && OPEN.includes(row.state) ? toView(row) : null;
}
/** The route's read: 404 unless the chat is the person's own, else the open session or null. */
export function currentGuidedFor(actor: PersonRow, conversationId: string): GuidedResult<GuidedView | null> {
  const convo = db.select({ personId: conversations.personId, status: conversations.status }).from(conversations).where(eq(conversations.id, conversationId)).get();
  if (!convo || convo.status === "deleted" || convo.personId !== actor.id) return fail(404, "conversation not found");
  return { ok: true, value: getCurrentGuided(actor.id, conversationId) };
}
/** Whether the guided_step tool may be offered: a running (not paused) session in this conversation. */
export function hasRunningGuided(personId: string, conversationId: string | undefined): boolean {
  return Boolean(conversationId) && getCurrentGuided(personId, conversationId!)?.state === "running";
}

export interface StartInput { conversationId: string; packageId: string; title: string; steps: GuidedStepDef[] }
export function startGuidedSession(actor: PersonRow, input: StartInput): GuidedResult<GuidedView> {
  const convo = db.select().from(conversations).where(eq(conversations.id, input.conversationId)).get();
  if (!convo || convo.status === "deleted" || convo.personId !== actor.id) return fail(404, "conversation not found");
  const packageId = typeof input.packageId === "string" ? input.packageId.trim() : "";
  if (!packageId || packageId.length > GUIDED_PACKAGE_ID_MAX) return fail(400, `package_id is required (up to ${GUIDED_PACKAGE_ID_MAX} characters)`);
  const title = typeof input.title === "string" ? input.title.trim() : "";
  if (!title || title.length > GUIDED_TITLE_MAX) return fail(400, `title is required (up to ${GUIDED_TITLE_MAX} characters)`);
  const steps = Array.isArray(input.steps) ? input.steps : [];
  try { startGuided(steps.length); } catch { return fail(400, `a guided session needs 1 to ${GUIDED_MAX_STEPS} steps`); }
  const clean: GuidedStepDef[] = [];
  for (const step of steps) {
    const stepTitle = typeof step?.title === "string" ? step.title.trim() : "";
    const text = typeof step?.text === "string" ? step.text.trim() : "";
    if (!stepTitle || stepTitle.length > GUIDED_TITLE_MAX) return fail(400, `each step title is required (up to ${GUIDED_TITLE_MAX} characters)`);
    if (!text || text.length > GUIDED_STEP_TEXT_MAX) return fail(400, `each step text is required (up to ${GUIDED_STEP_TEXT_MAX} characters)`);
    const check = typeof step?.check === "string" ? step.check.trim() : "";
    if (check.length > GUIDED_CHECK_MAX) return fail(400, `a step check can be up to ${GUIDED_CHECK_MAX} characters`);
    clean.push(check ? { title: stepTitle, text, check } : { title: stepTitle, text });
  }
  if (openRow(actor.id, input.conversationId)) return fail(409, "this chat already has a guided session; finish or stop it first");
  const now = new Date().toISOString();
  const row: Row = {
    id: `guided-${randomSuffix(10)}`, conversationId: input.conversationId, personId: actor.id, packageId, title, totalSteps: clean.length,
    currentStep: 1, steps: JSON.stringify(clean), state: "running", pendingAdvanceTurn: null,
    provenance: `${actor.id} (self, package ${packageId})`, hlc: nextHlc(), createdAt: now, updatedAt: now,
  };
  try { db.insert(guidedSessions).values(row).run(); } catch { return fail(409, "this chat already has a guided session; finish or stop it first"); }
  return { ok: true, value: toView(row) };
}

/** A session a package declares in its manifest (`contributes.guided_sessions`): the person starts it by id, the steps come from the package. */
export interface StartDeclaredInput { conversationId: string; packageId: string; sessionId: string }
export function startDeclaredGuidedSession(actor: PersonRow, input: StartDeclaredInput): GuidedResult<GuidedView> {
  const packageId = typeof input.packageId === "string" ? input.packageId.trim() : "";
  const loaded = packageId ? loadManifestOnly(packageId) : null;
  if (!loaded || !loaded.ok || !mayUse(actor, packageId) || !meetsMinRole(actor.role, loaded.value.min_role)) return fail(404, "that package is not available to you");
  const declared = (loaded.value.contributes as { guided_sessions?: unknown } | undefined)?.guided_sessions;
  const matches = Array.isArray(declared) ? declared.filter((item) => (item as { id?: unknown })?.id === input.sessionId) as Record<string, unknown>[] : [];
  const entry = matches[0];
  if (!entry) return fail(404, `${packageId} does not declare a guided session called ${String(input.sessionId).slice(0, 80)}`);
  if (matches.length > 1) return fail(400, `${packageId} declares the guided session ${String(input.sessionId).slice(0, 80)} more than once; the package needs one entry with that id`);
  const stepIds = (Array.isArray(entry.steps) ? entry.steps : []).map((raw) => (raw as { id?: unknown } | null)?.id).filter((id): id is string => typeof id === "string");
  if (new Set(stepIds).size !== stepIds.length) return fail(400, `${packageId} uses the same step id twice in ${String(input.sessionId).slice(0, 80)}; each step needs its own id`);
  const steps = Array.isArray(entry.steps) ? entry.steps.map((raw) => {
    const step = (raw ?? {}) as Record<string, unknown>;
    return { title: step.title, text: step.prompt, check: step.check } as GuidedStepDef;
  }) : [];
  return startGuidedSession(actor, { conversationId: input.conversationId, packageId, title: String(entry.title ?? ""), steps });
}

export type GuidedVerb = "advance" | "back" | "restart" | "pause" | "resume" | "cancel";
/** A person's own change to their session (the chip buttons and the API). Ownership is checked here: anyone else gets 404. */
export function changeGuidedSession(actor: PersonRow, id: string, verb: GuidedVerb): GuidedResult<GuidedView> {
  const found = byId(id);
  if (!found || found.personId !== actor.id) return fail(404, "guided session not found");
  const row = settle(found);
  if (!OPEN.includes(row.state)) return fail(409, `this guided session is ${row.state}`);
  if (verb === "cancel") return { ok: true, value: toView(write(row, { state: "cancelled", pendingAdvanceTurn: null })) };
  if (verb === "pause") {
    if (row.state !== "running") return fail(409, "it is already paused");
    return { ok: true, value: toView(write(row, { state: "paused", pendingAdvanceTurn: null })) };
  }
  if (verb === "resume") {
    if (row.state !== "paused") return fail(409, "it is not paused");
    return { ok: true, value: toView(write(row, { state: "running" })) };
  }
  if (row.state !== "running") return fail(409, "it is paused; resume it first");
  if (verb === "restart") return { ok: true, value: toView(write(row, { currentStep: 1, pendingAdvanceTurn: null })) };
  if (verb === "back") {
    if (row.currentStep <= 1) return fail(409, "already on the first step");
    return { ok: true, value: toView(write(row, { currentStep: row.currentStep - 1, pendingAdvanceTurn: null })) };
  }
  const moved = advance({ step: row.currentStep, total: row.totalSteps, done: false });
  return { ok: true, value: toView(write(row, { currentStep: moved.step, state: moved.done ? "done" : "running", pendingAdvanceTurn: null })) };
}

/** The tool's advance: a request that applies only once this turn's answer is stored (see the header). */
export function requestGuidedAdvance(personId: string, conversationId: string, turnId: string): GuidedView | null {
  const row = openRow(personId, conversationId, turnId);
  if (!row || row.state !== "running") return null;
  return toView(write(row, { pendingAdvanceTurn: encodePending([...new Set([...pendingOf(row), turnId])]) }));
}

/** The model's own back and start over (guided_step actions). Applied now: the tool result tells the model to say where the person is. */
export function moveGuidedByTool(personId: string, conversationId: string, verb: "back" | "restart", turnId: string): GuidedResult<GuidedView> {
  const row = openRow(personId, conversationId, turnId);
  if (!row || row.state !== "running") return fail(404, "There is no guided session running in this chat.");
  if (verb === "back") {
    if (row.currentStep <= 1) return fail(409, "The person is already on the first step.");
    const moved = goBack({ step: row.currentStep, total: row.totalSteps, done: false });
    return { ok: true, value: toView(write(row, { currentStep: moved.step })) };
  }
  return { ok: true, value: toView(write(row, { currentStep: 1 })) };
}
