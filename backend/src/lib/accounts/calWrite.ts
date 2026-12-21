/** CAL-WRITE-01: the calendar write policy, undo and audit on top of the CalendarSession seam.
 * The caller supplies shared/hasGuests (read from the session); this module decides, runs the write
 * through the brake, records intent/result/decision audit rows (never arguments) and an Undo receipt. */

import { and, eq, isNull } from "drizzle-orm";
import { db } from "@/db";
import { people, toolUndo } from "@/db/schema";
import { brakeFor, type BrakeMode } from "@/lib/toolBrake";
import { plainRuleDecision, type PlainRule } from "@/lib/plainRuleDecision";
import { recordToolAudit, recordToolIntent, recordToolResult } from "@/lib/toolAudit";
import { purgeExpiredUndo, recordUndo } from "@/lib/toolUndo";
import { runTaint } from "./taint";
import { JournalError, listJournal, undoJournalEntry, withJournal, type JournalRestore } from "./changeJournal";
import { buildRestoreRunners, isRestoreConflict } from "./restoreRecipes";
import { CalendarError, type CalendarEventInput, type CalendarEventPatch, type CalendarEventRef, type CalendarSession, type CalendarUndo } from "./calendarSession";

export type CalendarEffect = "write_own" | "write_shared" | "destructive" | "send";

export function calendarEffect(
  op: "add" | "change" | "remove",
  o: { shared: boolean; hasGuests: boolean },
): CalendarEffect {
  if (o.hasGuests) return "send";
  if (op === "remove") return "destructive";
  if (o.shared) return "write_shared";
  return "write_own";
}

export interface CalendarWriteRequest {
  op: "add" | "change" | "remove";
  shared: boolean;
  hasGuests: boolean;
  actor: { id: string; role: string; band: "child" | "teen" | "adult" };
  context: readonly { source: string }[];
  mode: BrakeMode;
  plainRules?: readonly PlainRule[];
}

const MINOR_ROLES = new Set(["child", "teen"]);

/** v1 policy: an event with guests is refused outright (the agent adds no guests and never edits one that has them);
 * a minor never writes a shared calendar; everything else goes through the remind brake, and a remove is never weaker than ask. */
export function decideCalendarWrite(i: CalendarWriteRequest): { decision: "do" | "ask" | "never" | "refused"; effect: CalendarEffect; reason?: string } {
  const effect = calendarEffect(i.op, { shared: i.shared, hasGuests: i.hasGuests });
  if (i.hasGuests) return { decision: "refused", effect, reason: "has_guests" };
  const minor = MINOR_ROLES.has(i.actor.band) || MINOR_ROLES.has(i.actor.role);
  if (minor && i.shared) return { decision: "never", effect, reason: "parent_required" };
  const written = plainRuleDecision(i.plainRules ?? [], i.op === "remove" ? "delete" : "change");
  if (written === "block") return { decision: "never", effect, reason: "mode_never" };
  const brake = brakeFor({
    tool: "remind",
    action: i.op === "remove" ? "delete" : "add",
    args: {},
    actor: i.actor,
    tainted: runTaint(i.context).untrusted,
    mode: written === "ask" ? "ask" : i.mode,
  });
  if (i.op === "remove" && brake.decision === "do") return { decision: "ask", effect, reason: brake.reason ?? "confirmation_required" };
  return { decision: brake.decision, effect, ...(brake.reason !== undefined ? { reason: brake.reason } : {}) };
}

export type CalendarOp =
  | { kind: "add"; input: CalendarEventInput }
  | { kind: "change"; ref: CalendarEventRef; patch: CalendarEventPatch }
  | { kind: "remove"; ref: CalendarEventRef };

/** CAL-FREEBUSY-01: replying to an invitation is class send: the mail leaves, so every reply parks a card.
 * A child or teen never replies (parent_required); everyone else is always "ask", whatever the brake mode. */
export function decideCalendarRsvp(i: {
  actor: { role: string; band?: string };
  context: readonly { source: string }[];
  mode: BrakeMode;
}): { decision: "ask" | "never"; effect: CalendarEffect; reason?: string } {
  const minor = MINOR_ROLES.has(i.actor.band ?? "") || MINOR_ROLES.has(i.actor.role);
  if (minor) return { decision: "never", effect: "send", reason: "parent_required" };
  return { decision: "ask", effect: "send" };
}

export type CalendarRsvpOutcome =
  | { status: "never"; effect: CalendarEffect }
  | { status: "done"; effect: CalendarEffect; ref: CalendarEventRef };

/** Run one approved reply through the journal as a change that cannot be undone: the mail is already out,
 * so the entry keeps a named recipe with no runner and writes no Undo receipt row. Audit rows keep no arguments. */
export async function performCalendarRsvp(i: {
  session: CalendarSession;
  personId: string;
  band: string;
  stepId: string;
  ref: CalendarEventRef;
  response: "accept" | "decline" | "maybe";
  actor: { role: string; band?: string };
  context: readonly { source: string }[];
  temporary?: boolean;
}): Promise<CalendarRsvpOutcome> {
  const { decision, effect } = decideCalendarRsvp({ actor: i.actor, context: i.context, mode: "do" });
  if (decision === "never") {
    recordToolAudit({ personId: i.personId, tool: "calendar", action: "rsvp", decision: "never", band: i.band, temporary: i.temporary });
    return { status: "never", effect };
  }
  recordToolAudit({ personId: i.personId, tool: "calendar", action: "rsvp", decision: "answered_yes", band: i.band, temporary: i.temporary });
  recordToolIntent({ personId: i.personId, tool: "calendar", stepId: i.stepId, band: i.band });
  try {
    // The journal entry keeps the request; restore stays null because a sent reply cannot be taken back.
    await withJournal(
      { personId: i.personId, actionId: i.stepId, tool: "calendar", taint: runTaint(i.context) },
      async () => ({ snapshot: { ref: i.ref, response: i.response }, what: `reply to ${i.ref.uid}` }),
      async () => {
        if (i.session.rsvp === undefined) throw new CalendarError("failed");
        await i.session.rsvp(i.ref, i.response);
        // The recipe names itself but has no runner: a sent reply cannot be taken back.
        return { result: null, restore: { kind: "calendar_rsvp_sent" } };
      },
    );
  } catch (err) {
    if (!(err instanceof JournalError)) recordToolResult({ personId: i.personId, tool: "calendar", stepId: i.stepId, band: i.band });
    throw err;
  }
  recordToolResult({ personId: i.personId, tool: "calendar", stepId: i.stepId, band: i.band });
  return { status: "done", effect, ref: i.ref };
}

/** What the approval card shows: the exact event for add, the patch fields for change, the ref for remove. Carries no secrets. */
export type CalendarWritePreview =
  | { kind: "add"; calendar: string; title: string; start: string; end: string; allDay: boolean; location?: string }
  | { kind: "change"; ref: CalendarEventRef; patch: CalendarEventPatch }
  | { kind: "remove"; ref: CalendarEventRef };

export type CalendarWriteOutcome =
  | { status: "refused" | "never"; effect: CalendarEffect }
  | { status: "needs_approval"; effect: CalendarEffect; preview: CalendarWritePreview }
  | { status: "done"; effect: CalendarEffect; ref: CalendarEventRef; undoId: string };

function previewFor(op: CalendarOp): CalendarWritePreview {
  if (op.kind === "add") return { kind: "add", ...op.input };
  if (op.kind === "change") return { kind: "change", ref: op.ref, patch: op.patch };
  return { kind: "remove", ref: op.ref };
}

/** What the journal snapshots before the write: the exact request (add input, or ref plus patch, or ref). Carries no secrets. */
function snapshotFor(op: CalendarOp): unknown {
  if (op.kind === "add") return op.input;
  if (op.kind === "change") return { ref: op.ref, patch: op.patch };
  return op.ref;
}

/** A one-line summary of the write for the entry body, built from ids only: never the event title or text. */
function whatFor(op: CalendarOp): string {
  if (op.kind === "add") return `add event on ${op.input.calendar}`;
  if (op.kind === "change") return `change ${op.ref.uid} on ${op.ref.calendar}`;
  return `remove ${op.ref.uid} on ${op.ref.calendar}`;
}

export async function performCalendarWrite(i: {
  session: CalendarSession;
  personId: string;
  band: string;
  turnId?: string;
  stepId: string;
  op: CalendarOp;
  shared: boolean;
  hasGuests: boolean;
  actor: { id: string; role: string; band: "child" | "teen" | "adult" };
  context: readonly { source: string }[];
  mode: BrakeMode;
  approved?: boolean;
  temporary?: boolean;
}): Promise<CalendarWriteOutcome> {
  const { decision, effect } = decideCalendarWrite({ op: i.op.kind, shared: i.shared, hasGuests: i.hasGuests, actor: i.actor, context: i.context, mode: i.mode });
  const audit = (d: "never" | "ask" | "answered_yes") => recordToolAudit({ personId: i.personId, tool: "calendar", action: i.op.kind, decision: d, band: i.band, temporary: i.temporary });
  if (decision === "never" || decision === "refused") {
    audit("never");
    return { status: decision, effect };
  }
  if (decision === "ask") {
    if (!i.approved) {
      audit("ask");
      return { status: "needs_approval", effect, preview: previewFor(i.op) };
    }
    audit("answered_yes");
  }
  recordToolIntent({ personId: i.personId, tool: "calendar", stepId: i.stepId, band: i.band });
  let result: Awaited<ReturnType<CalendarSession["add"]>>;
  try {
    // ACTION-UNDO-01: the write runs inside the shared journal. No snapshot or no entry row means the session call never ran.
    const journaled = await withJournal(
      { personId: i.personId, actionId: i.stepId, tool: "calendar", taint: runTaint(i.context) },
      async () => ({ snapshot: snapshotFor(i.op), what: whatFor(i.op) }),
      async () => {
        const r = i.op.kind === "add"
          ? await i.session.add(i.op.input)
          : i.op.kind === "change"
            ? await i.session.change(i.op.ref, i.op.patch)
            : await i.session.remove(i.op.ref);
        const restore: JournalRestore = { kind: "calendar_undo", undo: r.undo };
        return { result: r, restore };
      },
    );
    result = journaled.result;
  } catch (err) {
    // A JournalError means nothing ran, so there is no result to report. Anything else is the tool having run and ended.
    if (!(err instanceof JournalError)) recordToolResult({ personId: i.personId, tool: "calendar", stepId: i.stepId, band: i.band });
    throw err;
  }
  recordToolResult({ personId: i.personId, tool: "calendar", stepId: i.stepId, band: i.band });
  const receipt = recordUndo({
    personId: i.personId,
    turnId: i.turnId,
    tool: "calendar",
    action: i.op.kind,
    inverse: { kind: "calendar_undo", undo: result.undo },
  });
  return { status: "done", effect, ref: result.ref, undoId: receipt.id };
}

export type CalendarUndoResult = { ok: true } | { ok: false; status: 404 | 409; error: string };

/** Runs a calendar Undo row this person owns: same claim checks as runUndo, then session.applyUndo. A conflict means the event changed since the write. */
export async function undoCalendar(i: { session: CalendarSession; personId: string; undoId: string; now?: Date }): Promise<CalendarUndoResult> {
  const now = i.now ?? new Date();
  purgeExpiredUndo(now);
  const row = db.select().from(toolUndo).where(eq(toolUndo.id, i.undoId)).get();
  if (!row || row.personId !== i.personId) return { ok: false, status: 404, error: "no such undo" };
  if (row.usedAt || Date.parse(row.expiresAt) <= now.getTime()) return { ok: false, status: 409, error: "undo expired or already used" };
  const claimed = db.update(toolUndo).set({ usedAt: now.toISOString() }).where(and(eq(toolUndo.id, i.undoId), isNull(toolUndo.usedAt))).returning({ id: toolUndo.id }).all();
  if (claimed.length !== 1) return { ok: false, status: 409, error: "undo expired or already used" };
  let inverse: { kind?: string; undo?: CalendarUndo };
  try {
    inverse = JSON.parse(row.inverseJson) as { kind?: string; undo?: CalendarUndo };
  } catch {
    return { ok: false, status: 409, error: "invalid undo" };
  }
  if (inverse.kind !== "calendar_undo" || !inverse.undo) return { ok: false, status: 409, error: "invalid undo" };
  try {
    await i.session.applyUndo(inverse.undo);
  } catch (err) {
    if (err instanceof CalendarError && err.kind === "conflict") return { ok: false, status: 409, error: "event changed since" };
    throw err;
  }
  // Same shape as runUndo's undo row: the band is the person's own role.
  const person = db.select({ role: people.role }).from(people).where(eq(people.id, i.personId)).get();
  recordToolAudit({ personId: i.personId, tool: "calendar", action: row.action, decision: "undo", band: person?.role ?? "unknown" });
  return { ok: true };
}

export type UndoLatestResult = { ok: true; what: string } | { ok: false; reason: "nothing_to_undo" | "conflict" | "failed" };

/** ACTION-UNDO-03 part B: chat's "undo that". Undoes this person's newest undoable calendar journal entry through
 * the shared journal runners, so only their own rows are ever touched (listJournal and undoJournalEntry both scope
 * by personId). A restore that finds the event changed under it maps to "conflict"; no qualifying entry is
 * "nothing_to_undo". Returns the journal summary text so the caller can name what went away. */
export async function undoLatestCalendarWrite(i: { session: CalendarSession; personId: string; now?: Date }): Promise<UndoLatestResult> {
  const entry = listJournal(i.personId).find((row) => row.tool === "calendar" && row.undoable);
  if (entry === undefined) return { ok: false, reason: "nothing_to_undo" };
  let res: Awaited<ReturnType<typeof undoJournalEntry>>;
  try {
    res = await undoJournalEntry({ personId: i.personId, entryId: entry.id, runners: buildRestoreRunners({ calendar: i.session }), ...(i.now === undefined ? {} : { now: i.now }) });
  } catch (err) {
    // The runner threw: a conflict gave the entry back unclaimed, anything else left it claimed but unreverted.
    return { ok: false, reason: isRestoreConflict(err) ? "conflict" : "failed" };
  }
  if (res.ok) return { ok: true, what: entry.what };
  if (res.status === 404) return { ok: false, reason: "nothing_to_undo" };
  // 409 here means the entry changed under the undo (used, expired or the event itself): leave it as it is.
  return { ok: false, reason: "conflict" };
}
