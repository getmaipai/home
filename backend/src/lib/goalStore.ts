// HOME-09: goals with a guided review and a daily practice. This file is the one store; /api/goals (routes/goals.ts) and the assistant's
// goal_add action (lib/assistant/tool.ts) both read and write through it, so a rule lives here once.
//
// Reuse check, nothing parallel:
//  - a review is a guided session (HOME-07, lib/guidedSessionStore.ts) in a chat of its own; when it is done the person's replies become a dated note here;
//  - "Done today" is a row in a personal tracker (HOME-11, lib/trackerStore.ts) with a Day and a Done column, and the streak is read back from its rows;
//  - the daily nudge is one turn schedule (lib/schedules/turnSchedules.ts) that always notifies: a practice reminder is fixed, never "quiet when unchanged".
//
// Who sees what: a goal is its person's alone (not even an admin reads it); anyone else gets 404. A child or guest has no goals (403).
// A teen may keep goals, a practice and a streak, but a teen cannot schedule, so a teen's practice makes no nudge.
// The streak is a plain number of days in a row. A day with no mark sets it back to 0 without a word: nothing here says "missed".
import { and, asc, desc, eq, isNull } from "drizzle-orm";
import { db } from "@/db";
import { isAdultRole, isTeenBand } from "@/lib/audience";
import { conversationTurns, conversations, goalReviews, goals, guidedSessions, scheduledTasks } from "@/db/schema";
import { createConversation } from "@/lib/conversationHistory";
import { getCurrentGuided, startGuidedSession, type GuidedStepDef } from "@/lib/guidedSessionStore";
import { nextHlc } from "@/lib/hlc";
import { newGoalId, newGoalReviewId } from "@/lib/id";
import type { Result } from "@/lib/result";
import { defaultZone } from "@/lib/schedules/store";
import { cancelTurnSchedule, createTurnSchedule, setTurnSchedulePaused, updateTurnSchedule } from "@/lib/schedules/turnSchedules";
import { TRACKER_ROWS_MAX, addRow, createTracker, deleteRow, getTracker, type TrackerColumn } from "@/lib/trackerStore";
import type { PersonRow } from "@/types";

export const GOAL_MAX = 30;
export const GOAL_TITLE_MAX = 80;
export const GOAL_WHY_MAX = 200;
export const GOAL_PRACTICE_MAX = 120;
export const GOAL_STATUSES = ["active", "paused", "done"] as const;
export type GoalStatus = (typeof GOAL_STATUSES)[number];

/** The four fixed steps of a review. The guided session keeps the person on one at a time. */
export const GOAL_REVIEW_STEPS: readonly GuidedStepDef[] = [
  { title: "What moved", text: "Ask what has moved since the last review, or since the goal began. Small things count. Listen and reflect it back in a sentence." },
  { title: "What got in the way", text: "Ask what got in the way. Be curious and kind, never critical. Name it plainly without blame." },
  { title: "One small next step", text: "Help the person choose one small next step they can do this week. Keep it so small it feels easy." },
  { title: "Adjust the target", text: "Ask whether the target date or the daily practice should change, and help them adjust it if so. Then say the review is finished." },
] as const;

export type Actor = { id: string; role: string };
export type GoalResult<T> = Result<T, 400 | 403 | 404>;
export interface GoalView {
  id: string; title: string; why: string; target_date: string | null; practice: string | null; practice_time: string | null; status: GoalStatus;
  /** A daily nudge is set up and running. */
  nudge: boolean;
  /** Days in a row ending today or yesterday; 0 otherwise. */
  streak: number; done_today: boolean; review_count: number; last_review_at: string | null;
  provenance: string; created_at: string; updated_at: string;
}
export interface GoalInput { title?: unknown; why?: unknown; target_date?: unknown; practice?: unknown; practice_time?: unknown; source?: "hub" | "chat" }
export interface GoalPatch extends GoalInput { status?: unknown }
export interface ReviewNote { id: string; created_at: string; state: "open" | "saved"; answers: { title: string; answer: string }[] }
export interface ReviewStart { review_id: string; conversation_id: string; session_id: string; ask: string }

type GoalRow = typeof goals.$inferSelect;
const fail = <S extends 400 | 403 | 404>(status: S, error: string): { ok: false; status: S; error: string } => ({ ok: false, status, error });
const notFound = () => fail(404, "That goal is not there any more. Refresh and try again.");
const NOT_FOR_CHILD = "That isn't available here. Goals are for adults and teens.";
const allowed = (actor: Actor): boolean => isAdultRole(actor.role) || isTeenBand(actor.role);
const stamp = (now: Date): string => now.toISOString();

// ---- streak ------------------------------------------------------------------------------------------------------------------------

const DAY_MS = 86_400_000;
const dayNumber = (day: string): number => Date.parse(`${day}T00:00:00Z`) / DAY_MS;

/** Days in a row that end today, or yesterday while today is still open. Anything older is 0. Days are YYYY-MM-DD in the person's own zone. */
export function streakOf(days: readonly string[], today: string): number {
  const set = new Set(days.map(dayNumber));
  const end = dayNumber(today);
  let cursor = set.has(end) ? end : set.has(end - 1) ? end - 1 : Number.NaN;
  if (Number.isNaN(cursor)) return 0;
  let count = 0;
  while (set.has(cursor)) { count += 1; cursor -= 1; }
  return count;
}

/** The calendar day in the person's own time zone, as YYYY-MM-DD. */
export function dayIn(personId: string, now: Date): string {
  let zone = defaultZone(personId);
  try { new Intl.DateTimeFormat("en-CA", { timeZone: zone }); } catch { zone = "UTC"; }
  return new Intl.DateTimeFormat("en-CA", { timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
}

// ---- validation --------------------------------------------------------------------------------------------------------------------

const text = (value: unknown): string => (typeof value === "string" ? value.trim() : "");
function validDate(value: string): boolean {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  return !!m && new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]))).toISOString().slice(0, 10) === value;
}

interface Fields { title: string; why: string; targetDate: string | null; practice: string | null; practiceTime: string | null }
function checkFields(input: GoalInput): GoalResult<Fields> {
  const title = text(input.title);
  if (!title) return fail(400, "Give the goal a title.");
  if (title.length > GOAL_TITLE_MAX) return fail(400, `A goal title can be at most ${GOAL_TITLE_MAX} characters.`);
  const why = text(input.why);
  if (!why) return fail(400, "Say why this goal matters to you, in one sentence.");
  if (why.length > GOAL_WHY_MAX) return fail(400, `Keep the why to one sentence, at most ${GOAL_WHY_MAX} characters.`);
  const date = input.target_date === null || input.target_date === undefined ? "" : text(input.target_date);
  if (date && !validDate(date)) return fail(400, "A target date needs to be written YYYY-MM-DD, like 2027-05-01.");
  const practice = input.practice === null || input.practice === undefined ? "" : text(input.practice);
  if (practice.length > GOAL_PRACTICE_MAX) return fail(400, `A daily practice can be at most ${GOAL_PRACTICE_MAX} characters.`);
  const time = input.practice_time === null || input.practice_time === undefined ? "" : text(input.practice_time);
  if (time && !practice) return fail(400, "Write the daily practice before giving it a time.");
  if (time && !/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) return fail(400, "Give the time as hours and minutes, like 07:30.");
  return { ok: true, value: { title, why, targetDate: date || null, practice: practice || null, practiceTime: time || null } };
}

const liveGoals = (personId: string): GoalRow[] => db.select().from(goals).where(and(eq(goals.personId, personId), isNull(goals.deletedAt))).orderBy(asc(goals.createdAt)).all();
const ownGoal = (actor: Actor, id: string, includeDeleted = false): GoalRow | undefined => {
  const row = db.select().from(goals).where(and(eq(goals.id, id), eq(goals.personId, actor.id))).get();
  return row && (includeDeleted || !row.deletedAt) ? row : undefined;
};

/** Why this goal could not be saved, in plain words, or null when it can. Checked without writing; the chat card uses it. */
export function checkGoalDraft(actor: Actor, input: GoalInput): string | null {
  if (!allowed(actor)) return NOT_FOR_CHILD;
  const fields = checkFields(input);
  if (!fields.ok) return fields.error;
  return liveGoals(actor.id).length >= GOAL_MAX ? `You already have ${GOAL_MAX} goals. Finish or delete one first.` : null;
}
export function goalDraftSummary(actor: Actor, input: GoalInput): { title: string; why: string; target_date: string | null; practice: string | null; practice_time: string | null } | null {
  if (!allowed(actor)) return null;
  const fields = checkFields(input);
  return fields.ok ? { title: fields.value.title, why: fields.value.why, target_date: fields.value.targetDate, practice: fields.value.practice, practice_time: fields.value.practiceTime } : null;
}

// ---- the daily nudge ---------------------------------------------------------------------------------------------------------------

const nudgeText = (row: Pick<GoalRow, "title" | "practice">): string =>
  `A friendly reminder in one short sentence, no questions, for my daily practice on the goal "${row.title}": ${row.practice}`.slice(0, 500);
const liveTask = (personId: string, taskId: string | null): boolean => !!taskId && !!db.select({ id: scheduledTasks.id }).from(scheduledTasks).where(and(eq(scheduledTasks.id, taskId), eq(scheduledTasks.person, personId), isNull(scheduledTasks.deletedAt))).get();

/** Makes the goal's nudge match the goal: one daily turn schedule while the goal is active with a practice and a time, none otherwise. Adults only. */
function syncNudge(actor: Actor, row: GoalRow, now: Date): GoalRow {
  const wanted = row.status === "active" && !row.deletedAt && !!row.practice && !!row.practiceTime;
  let taskId = liveTask(actor.id, row.practiceTaskId) ? row.practiceTaskId : null;
  if (!wanted) {
    if (taskId) cancelTurnSchedule(actor.id, taskId, now);
    taskId = null;
  } else if (taskId) {
    const updated = updateTurnSchedule(actor.id, taskId, { text: nudgeText(row), time: row.practiceTime!, days: [1, 2, 3, 4, 5, 6, 7], alwaysNotify: true }, now);
    if (updated.ok) setTurnSchedulePaused(actor.id, taskId, false, now);
    else taskId = null;
  } else {
    const made = createTurnSchedule({ person: { id: actor.id, role: actor.role }, text: nudgeText(row), time: row.practiceTime!, days: [1, 2, 3, 4, 5, 6, 7], alwaysNotify: true, now });
    taskId = made.ok ? made.task.id : null;
  }
  if (taskId === row.practiceTaskId) return row;
  const next = { practiceTaskId: taskId, updatedAt: stamp(now), hlc: nextHlc() };
  db.update(goals).set(next).where(eq(goals.id, row.id)).run();
  return { ...row, ...next };
}

// ---- views -------------------------------------------------------------------------------------------------------------------------

interface PracticeReading { days: string[]; rows: Map<string, string> }
/** The days marked in the goal's tracker, and the row id of each (an untouched or removed tracker reads as no days). */
function readPractice(actor: Actor, row: GoalRow): PracticeReading {
  const out: PracticeReading = { days: [], rows: new Map() };
  if (!row.practiceTrackerId) return out;
  const tracker = getTracker(actor, row.practiceTrackerId);
  if (!tracker.ok) return out;
  const dayColumn = tracker.value.columns.find((c) => c.name === "Day");
  const doneColumn = tracker.value.columns.find((c) => c.name === "Done");
  if (!dayColumn || !doneColumn) return out;
  for (const r of tracker.value.rows) {
    const day = r.cells[dayColumn.id];
    if (typeof day === "string" && r.cells[doneColumn.id] === true && !out.rows.has(day)) { out.days.push(day); out.rows.set(day, r.id); }
  }
  return out;
}

function reviewCount(goalId: string): { count: number; last: string | null } {
  const saved = db.select().from(goalReviews).where(and(eq(goalReviews.goalId, goalId), eq(goalReviews.state, "saved"))).orderBy(desc(goalReviews.createdAt)).all();
  return { count: saved.length, last: saved[0]?.createdAt ?? null };
}

function toView(actor: Actor, row: GoalRow, now: Date): GoalView {
  const practice = readPractice(actor, row);
  const today = dayIn(actor.id, now);
  const reviews = reviewCount(row.id);
  return {
    id: row.id, title: row.title, why: row.why, target_date: row.targetDate, practice: row.practice, practice_time: row.practiceTime, status: row.status,
    nudge: liveTask(actor.id, row.practiceTaskId), streak: streakOf(practice.days, today), done_today: practice.rows.has(today),
    review_count: reviews.count, last_review_at: reviews.last, provenance: row.provenance, created_at: row.createdAt, updated_at: row.updatedAt,
  };
}

// ---- goals -------------------------------------------------------------------------------------------------------------------------

export function listGoals(actor: Actor, now: Date = new Date()): GoalResult<GoalView[]> {
  if (!allowed(actor)) return fail(403, NOT_FOR_CHILD);
  for (const row of liveGoals(actor.id)) settleReviews(actor, row.id);
  return { ok: true, value: liveGoals(actor.id).map((row) => toView(actor, row, now)) };
}

export function createGoal(actor: Actor, input: GoalInput, now: Date = new Date()): GoalResult<GoalView> {
  if (!allowed(actor)) return fail(403, NOT_FOR_CHILD);
  const fields = checkFields(input);
  if (!fields.ok) return fields;
  if (liveGoals(actor.id).length >= GOAL_MAX) return fail(400, `You already have ${GOAL_MAX} goals. Finish or delete one first.`);
  const at = stamp(now);
  const row: GoalRow = {
    id: newGoalId(), personId: actor.id, title: fields.value.title, why: fields.value.why, targetDate: fields.value.targetDate, practice: fields.value.practice,
    practiceTime: fields.value.practiceTime, status: "active", practiceTrackerId: null, practiceTaskId: null, provenance: input.source ?? "hub",
    hlc: nextHlc(), createdAt: at, updatedAt: at, deletedAt: null,
  };
  db.insert(goals).values(row).run();
  return { ok: true, value: toView(actor, syncNudge(actor, row, now), now) };
}

export function updateGoal(actor: Actor, id: string, patch: GoalPatch, now: Date = new Date()): GoalResult<GoalView> {
  if (!allowed(actor)) return fail(403, NOT_FOR_CHILD);
  const row = ownGoal(actor, id);
  if (!row) return notFound();
  const merged = checkFields({
    title: patch.title ?? row.title, why: patch.why ?? row.why,
    target_date: patch.target_date === undefined ? row.targetDate : patch.target_date,
    practice: patch.practice === undefined ? row.practice : patch.practice,
    practice_time: patch.practice_time === undefined ? row.practiceTime : patch.practice_time,
  });
  if (!merged.ok) return merged;
  if (patch.status !== undefined && !GOAL_STATUSES.includes(patch.status as GoalStatus)) return fail(400, "A goal is active, paused or done.");
  // Clearing the practice also clears its time.
  const practiceTime = merged.value.practice ? merged.value.practiceTime : null;
  const next = {
    title: merged.value.title, why: merged.value.why, targetDate: merged.value.targetDate, practice: merged.value.practice, practiceTime,
    status: (patch.status as GoalStatus | undefined) ?? row.status, updatedAt: stamp(now), hlc: nextHlc(),
  };
  db.update(goals).set(next).where(eq(goals.id, id)).run();
  return { ok: true, value: toView(actor, syncNudge(actor, { ...row, ...next }, now), now) };
}

export function deleteGoal(actor: Actor, id: string, now: Date = new Date()): GoalResult<{ id: string }> {
  if (!allowed(actor)) return fail(403, NOT_FOR_CHILD);
  const row = ownGoal(actor, id);
  if (!row) return notFound();
  const next = { deletedAt: stamp(now), updatedAt: stamp(now), hlc: nextHlc() };
  db.update(goals).set(next).where(eq(goals.id, id)).run();
  syncNudge(actor, { ...row, ...next }, now);
  return { ok: true, value: { id } };
}

/** Undo for a delete: the goal comes back, and its nudge with it. */
export function restoreGoal(actor: Actor, id: string, now: Date = new Date()): GoalResult<GoalView> {
  if (!allowed(actor)) return fail(403, NOT_FOR_CHILD);
  const row = ownGoal(actor, id, true);
  if (!row) return notFound();
  if (!row.deletedAt) return { ok: true, value: toView(actor, row, now) };
  if (liveGoals(actor.id).length >= GOAL_MAX) return fail(400, `You already have ${GOAL_MAX} goals. Finish or delete one first.`);
  const next = { deletedAt: null, updatedAt: stamp(now), hlc: nextHlc() };
  db.update(goals).set(next).where(eq(goals.id, id)).run();
  return { ok: true, value: toView(actor, syncNudge(actor, { ...row, ...next }, now), now) };
}

// ---- the daily practice log --------------------------------------------------------------------------------------------------------

const PRACTICE_COLUMNS = [{ name: "Day", kind: "date" as const }, { name: "Done", kind: "check" as const }];
const needsPractice = () => fail(400, "This goal has no daily practice yet. Add one by editing the goal.");

/** The personal tracker that holds this goal's marks, made the first time it is needed. */
function practiceTracker(actor: Actor, row: GoalRow): GoalResult<{ id: string; day: TrackerColumn; done: TrackerColumn; row: GoalRow }> {
  if (row.practiceTrackerId) {
    const found = getTracker(actor, row.practiceTrackerId);
    const day = found.ok ? found.value.columns.find((c) => c.name === "Day") : undefined;
    const done = found.ok ? found.value.columns.find((c) => c.name === "Done") : undefined;
    if (found.ok && day && done) return { ok: true, value: { id: row.practiceTrackerId, day, done, row } };
  }
  const made = createTracker(actor, { title: `Practice: ${row.title}`.slice(0, 80), columns: PRACTICE_COLUMNS, scope: "person", source: "hub" });
  if (!made.ok) return fail(400, made.error);
  const next = { practiceTrackerId: made.value.id, updatedAt: new Date().toISOString(), hlc: nextHlc() };
  db.update(goals).set(next).where(eq(goals.id, row.id)).run();
  return { ok: true, value: { id: made.value.id, day: made.value.columns[0]!, done: made.value.columns[1]!, row: { ...row, ...next } } };
}

/** "Done today": one mark per day, so tapping twice counts once. */
export function markPracticeDone(actor: Actor, id: string, now: Date = new Date()): GoalResult<GoalView> {
  if (!allowed(actor)) return fail(403, NOT_FOR_CHILD);
  const row = ownGoal(actor, id);
  if (!row) return notFound();
  if (!row.practice) return needsPractice();
  const tracker = practiceTracker(actor, row);
  if (!tracker.ok) return tracker;
  const today = dayIn(actor.id, now);
  const reading = readPractice(actor, tracker.value.row);
  if (!reading.rows.has(today)) {
    // The log holds at most TRACKER_ROWS_MAX days: at the cap the oldest day makes room, so Done today never stops working.
    const live = getTracker(actor, tracker.value.id);
    if (live.ok && live.value.rows.length >= TRACKER_ROWS_MAX) {
      const oldest = [...reading.rows.keys()].sort()[0]!;
      deleteRow(actor, tracker.value.id, reading.rows.get(oldest)!);
    }
    const added = addRow(actor, tracker.value.id, { [tracker.value.day.id]: today, [tracker.value.done.id]: true });
    if (!added.ok) return fail(400, added.error);
  }
  return { ok: true, value: toView(actor, tracker.value.row, now) };
}

/** Undo for "Done today": today's mark is taken back. */
export function undoPracticeToday(actor: Actor, id: string, now: Date = new Date()): GoalResult<GoalView> {
  if (!allowed(actor)) return fail(403, NOT_FOR_CHILD);
  const row = ownGoal(actor, id);
  if (!row) return notFound();
  const rowId = readPractice(actor, row).rows.get(dayIn(actor.id, now));
  if (rowId && row.practiceTrackerId) {
    const gone = deleteRow(actor, row.practiceTrackerId, rowId);
    if (!gone.ok) return fail(400, gone.error);
  }
  return { ok: true, value: toView(actor, row, now) };
}

// ---- reviews: a guided session, then a dated note -----------------------------------------------------------------------------------

const answersOf = (row: typeof goalReviews.$inferSelect): { title: string; answer: string }[] => {
  try { const parsed = JSON.parse(row.answers) as unknown; return Array.isArray(parsed) ? (parsed as { title: string; answer: string }[]) : []; } catch { return []; }
};

/** The person's replies in the review chat, after the opening one, laid against the four steps in order. More replies than steps join the last answer. */
function collectAnswers(personId: string, conversationId: string): { title: string; answer: string }[] {
  const turns = db.select({ userText: conversationTurns.userText }).from(conversationTurns)
    .where(and(eq(conversationTurns.conversationId, conversationId), eq(conversationTurns.personId, personId))).orderBy(asc(conversationTurns.createdAt)).all();
  const replies = turns.slice(1).map((t) => t.userText.trim()).filter(Boolean);
  const last = GOAL_REVIEW_STEPS.length - 1;
  return GOAL_REVIEW_STEPS.map((step, i) => ({ title: step.title, answer: (i === last ? replies.slice(last) : replies.slice(i, i + 1)).join("\n") }));
}

/** Turns each open review whose guided session has finished into a saved note (or drops it when the session was stopped). Safe to call often. */
function settleReviews(actor: Actor, goalId: string): void {
  for (const review of db.select().from(goalReviews).where(and(eq(goalReviews.goalId, goalId), eq(goalReviews.state, "open"))).all()) {
    const session = db.select({ state: guidedSessions.state }).from(guidedSessions).where(eq(guidedSessions.id, review.sessionId)).get();
    if (session?.state === "done") {
      db.update(goalReviews).set({ state: "saved", answers: JSON.stringify(collectAnswers(actor.id, review.conversationId)), updatedAt: new Date().toISOString(), hlc: nextHlc() }).where(eq(goalReviews.id, review.id)).run();
    } else if (!session || session.state === "cancelled") {
      db.update(goalReviews).set({ state: "stopped", updatedAt: new Date().toISOString(), hlc: nextHlc() }).where(eq(goalReviews.id, review.id)).run();
    }
  }
}

/** "Review this goal": a chat of its own with a guided session over the four fixed steps. Asking again while one is open returns it. */
export function startGoalReview(actor: Actor, id: string, now: Date = new Date()): GoalResult<ReviewStart> {
  if (!allowed(actor)) return fail(403, NOT_FOR_CHILD);
  const goal = ownGoal(actor, id);
  if (!goal) return notFound();
  settleReviews(actor, id);
  const ask = `Let's review my goal: ${goal.title}.`;
  const open = db.select().from(goalReviews).where(and(eq(goalReviews.goalId, id), eq(goalReviews.state, "open"))).orderBy(desc(goalReviews.createdAt)).get();
  if (open && getCurrentGuided(actor.id, open.conversationId)) return { ok: true, value: { review_id: open.id, conversation_id: open.conversationId, session_id: open.sessionId, ask } };
  if (open) db.update(goalReviews).set({ state: "stopped", updatedAt: stamp(now), hlc: nextHlc() }).where(eq(goalReviews.id, open.id)).run();
  const conversation = createConversation(actor as PersonRow);
  if (!conversation.ok) return fail(400, conversation.error);
  const conversationId = conversation.value.id;
  db.update(conversations).set({ title: `Review: ${goal.title}`.slice(0, 80), titleSource: "user", updatedAt: stamp(now), hlc: nextHlc() }).where(eq(conversations.id, conversationId)).run();
  const steps = GOAL_REVIEW_STEPS.map((step) => ({ title: step.title, text: `${step.text} The goal is "${goal.title}". Why it matters to the person: ${goal.why}${goal.practice ? ` Daily practice: ${goal.practice}.` : ""}` }));
  const session = startGuidedSession(actor as PersonRow, { conversationId, packageId: "goals", title: `Review: ${goal.title}`.slice(0, 80), steps });
  if (!session.ok) return fail(400, session.error);
  const at = stamp(now);
  const review = { id: newGoalReviewId(), goalId: id, personId: actor.id, conversationId, sessionId: session.value.id, state: "open" as const, answers: "[]", provenance: "hub", hlc: nextHlc(), createdAt: at, updatedAt: at };
  db.insert(goalReviews).values(review).run();
  return { ok: true, value: { review_id: review.id, conversation_id: conversationId, session_id: session.value.id, ask } };
}

/** The goal's saved review notes, newest first. A review still running shows up once it is finished. */
export function listGoalReviews(actor: Actor, id: string): GoalResult<ReviewNote[]> {
  if (!allowed(actor)) return fail(403, NOT_FOR_CHILD);
  if (!ownGoal(actor, id)) return notFound();
  settleReviews(actor, id);
  const rows = db.select().from(goalReviews).where(and(eq(goalReviews.goalId, id), eq(goalReviews.state, "saved"))).orderBy(desc(goalReviews.createdAt)).all();
  return { ok: true, value: rows.map((row) => ({ id: row.id, created_at: row.createdAt, state: "saved" as const, answers: answersOf(row) })) };
}

/** One line per goal for the assistant: what it is and how it is going. */
export function goalLines(actor: Actor, now: Date = new Date()): string[] {
  const list = listGoals(actor, now);
  return list.ok ? list.value.map((g) => `goal ${g.id}: "${g.title}" (${g.status}${g.practice ? `, daily practice: ${g.practice}, ${g.streak} days in a row` : ""})`) : [];
}
