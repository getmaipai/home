// TASK-05: what a person lets a scheduled task do without asking. A grant is one action class from the closed list below, with a use
// limit and an expiry, stored with the task at hand-off. While the task runs unattended, a write step proceeds without the approval
// card only when a live grant of that kind has uses left, the person is an adult, the run holds no outside content, and the action
// is not on the never-alone list (lib/neverAlone.ts). Outside a grant the unattended path is unchanged: the step is refused.
// Each use is counted down at the moment the call is cleared to run, written to the task's grant history in plain words, and the
// tool's own Undo receipt (tool_undo, same turn) is offered next to it. Own rows only (rule 6a).
import { and, desc, eq, gt, gte, isNull, sql } from "drizzle-orm";
import { db } from "@/db";
import { scheduledTasks, taskGrantUses, taskGrants, toolUndo } from "@/db/schema";
import { nextHlc } from "@/lib/hlc";
import { newTaskGrantId, newTaskGrantUseId } from "@/lib/id";
import { neverAlone } from "@/lib/neverAlone";
import { scheduleActor } from "@/lib/schedules/guard";
import { CALENDAR_TOOL_ID } from "@/lib/accounts/calendarTool";
import { MAIL_TOOL_ID } from "@/lib/accounts/mailTool";
import { HOUSE_TOOL_ID } from "@/lib/house/ids";
import { isAdultBand } from "@/lib/audience";
import { isRemindForOther } from "@/lib/alarmCalls";

export type GrantKind = "send_reply_to_known_contact" | "add_calendar_event" | "set_reminder" | "house_scene";
export interface GrantKindInfo { kind: GrantKind; label: string; tool: string; undoable: boolean }

/** The closed list a person may pick from, with the words shown beside each box. Every entry is a write tool Home already supports. */
export const GRANT_KINDS: readonly GrantKindInfo[] = [
  { kind: "send_reply_to_known_contact", label: "Reply to someone in my contacts", tool: MAIL_TOOL_ID, undoable: false },
  { kind: "add_calendar_event", label: "Add an event to my calendar", tool: CALENDAR_TOOL_ID, undoable: true },
  { kind: "set_reminder", label: "Set a reminder for me", tool: "remind", undoable: true },
  { kind: "house_scene", label: "Turn on a home scene", tool: HOUSE_TOOL_ID, undoable: true },
];

/** Things no grant can ever cover: buying, moving money, mailing a new recipient, deleting, changing a password, acting for another person. */
export const NEVER_GRANTABLE: readonly string[] = ["purchase", "send_money", "mail_new_recipient", "delete", "change_password", "act_for_another_person"];

export const DEFAULT_GRANT_USES = 5;
export const DEFAULT_GRANT_DAYS = 7;
export const MAX_GRANT_USES = 50;
export const MAX_GRANT_DAYS = 30;
const SCOPE_NOTE_MAX = 200;
const DAY_MS = 86_400_000;

export type GrantView = { id: string; kind: GrantKind; label: string; uses_left: number; uses_max: number; expires_at: string; scope_note: string; state: "live" | "used_up" | "expired" | "revoked" };
export type GrantUseView = { id: string; grant_id: string; kind: GrantKind; summary: string; at: string; undo_id: string | null };
export type GrantResult = { ok: true; grant: GrantView } | { ok: false; reason: "not_allowed" | "never_alone" | "unknown_kind" | "no_task" | "invalid"; text: string };
export type GrantInput = { kind: string; uses?: number; expires_days?: number; scope_note?: string };

const infoOf = (kind: string): GrantKindInfo | undefined => GRANT_KINDS.find((item) => item.kind === kind);

/** True for a kind that is on the never-alone list or whose own action name the never-alone rule refuses. */
export function isNeverGrantable(kind: string): boolean {
  return NEVER_GRANTABLE.includes(kind) || neverAlone({ action: kind }) || kind.startsWith("delete");
}

type GrantRow = typeof taskGrants.$inferSelect;

function viewOf(row: GrantRow, now: Date): GrantView {
  const state = row.revokedAt !== null ? "revoked" : Date.parse(row.expiresAt) <= now.getTime() ? "expired" : row.usesLeft <= 0 ? "used_up" : "live";
  return { id: row.id, kind: row.kind as GrantKind, label: infoOf(row.kind)?.label ?? row.kind, uses_left: row.usesLeft, uses_max: row.usesMax, expires_at: row.expiresAt, scope_note: row.scopeNote, state };
}

const liveTask = (personId: string, taskId: string) => db.select().from(scheduledTasks)
  .where(and(eq(scheduledTasks.id, taskId), eq(scheduledTasks.person, personId), eq(scheduledTasks.kind, "turn"), isNull(scheduledTasks.deletedAt))).get();

/** Stores one grant for one of the person's own scheduled tasks. Only an adult grants; a never-alone kind or a kind outside the list is refused. */
export function createGrant(input: { person: { id: string; role: string }; taskId: string; grant: GrantInput; now?: Date }): GrantResult {
  const refuse = (reason: Exclude<GrantResult, { ok: true }>["reason"], text: string): GrantResult => ({ ok: false, reason, text });
  if (!scheduleActor(input.person)) return refuse("not_allowed", "Only an adult can let a task act without asking. Ask an adult in your household.");
  const kind = input.grant.kind;
  if (isNeverGrantable(kind)) return refuse("never_alone", "That always needs you. Buying, moving money, writing to someone new, deleting, changing a password and acting for someone else can never be allowed without asking.");
  if (infoOf(kind) === undefined) return refuse("unknown_kind", "Pick one of the actions on the list.");
  if (!liveTask(input.person.id, input.taskId)) return refuse("no_task", "There is no scheduled task like that. Refresh the list and try again.");
  const uses = input.grant.uses ?? DEFAULT_GRANT_USES;
  const days = input.grant.expires_days ?? DEFAULT_GRANT_DAYS;
  if (!Number.isInteger(uses) || uses < 1 || uses > MAX_GRANT_USES) return refuse("invalid", `Pick between 1 and ${MAX_GRANT_USES} uses.`);
  if (!Number.isInteger(days) || days < 1 || days > MAX_GRANT_DAYS) return refuse("invalid", `Pick between 1 and ${MAX_GRANT_DAYS} days.`);
  const now = input.now ?? new Date();
  const stamp = now.toISOString();
  const row: GrantRow = {
    id: newTaskGrantId(), personId: input.person.id, taskId: input.taskId, kind, usesMax: uses, usesLeft: uses,
    expiresAt: new Date(now.getTime() + days * DAY_MS).toISOString(), scopeNote: (input.grant.scope_note ?? "").trim().slice(0, SCOPE_NOTE_MAX),
    revokedAt: null, provenance: "app", hlc: nextHlc(), createdAt: stamp, updatedAt: stamp,
  };
  db.insert(taskGrants).values(row).run();
  return { ok: true, grant: viewOf(row, now) };
}

export function listGrants(personId: string, taskId: string, now: Date = new Date()): GrantView[] {
  return db.select().from(taskGrants).where(and(eq(taskGrants.personId, personId), eq(taskGrants.taskId, taskId))).orderBy(desc(taskGrants.createdAt)).all().map((row) => viewOf(row, now));
}

/** The task's recent grant uses, newest first, each with the tool's Undo receipt from the same turn when one is still open. */
export function listGrantUses(personId: string, taskId: string, now: Date = new Date(), limit = 20): GrantUseView[] {
  return db.select().from(taskGrantUses).where(and(eq(taskGrantUses.personId, personId), eq(taskGrantUses.taskId, taskId))).orderBy(desc(taskGrantUses.createdAt)).limit(limit).all().map((row) => {
    const tool = infoOf(row.kind)?.tool;
    const undo = row.turnId && tool ? db.select().from(toolUndo).where(and(eq(toolUndo.personId, personId), eq(toolUndo.turnId, row.turnId), eq(toolUndo.tool, tool), isNull(toolUndo.usedAt), gt(toolUndo.expiresAt, now.toISOString()))).get() : undefined;
    return { id: row.id, grant_id: row.grantId, kind: row.kind as GrantKind, summary: row.summary, at: row.createdAt, undo_id: undo?.id ?? null };
  });
}

/** Stops a grant at once. Someone else's grant, or one already stopped, changes nothing and returns false. */
export function revokeGrant(personId: string, grantId: string, now: Date = new Date()): boolean {
  const stamp = now.toISOString();
  return db.update(taskGrants).set({ revokedAt: stamp, updatedAt: stamp, hlc: nextHlc() })
    .where(and(eq(taskGrants.id, grantId), eq(taskGrants.personId, personId), isNull(taskGrants.revokedAt))).returning({ id: taskGrants.id }).all().length === 1;
}

/** A cancelled task keeps no live grant. */
export function revokeGrantsForTask(taskId: string, now: Date = new Date()): void {
  const stamp = now.toISOString();
  db.update(taskGrants).set({ revokedAt: stamp, updatedAt: stamp, hlc: nextHlc() }).where(and(eq(taskGrants.taskId, taskId), isNull(taskGrants.revokedAt))).run();
}

const str = (value: unknown): string => (typeof value === "string" ? value : "");

/** Which grant kind a tool call would need, or null when no grant covers it (every other call keeps its normal path). */
export function grantKindFor(tool: string, args: Record<string, unknown>): GrantKind | null {
  const action = str(args.action);
  if (tool === CALENDAR_TOOL_ID) return action === "add" ? "add_calendar_event" : null;
  if (tool === MAIL_TOOL_ID) return action === "send" ? "send_reply_to_known_contact" : null;
  if (tool === HOUSE_TOOL_ID) {
    const targets = Array.isArray(args.targets) ? (args.targets as unknown[]) : [];
    const scenes = targets.length > 0 && targets.every((item) => typeof item === "object" && item !== null && (item as { kind?: unknown }).kind === "scene");
    return scenes && (action === "turn_on" || action === "activate") ? "house_scene" : null;
  }
  if (tool === "remind") return !isRemindForOther(args) && (action === "" || action === "set_reminder") ? "set_reminder" : null;
  return null;
}

/** A plain-words line for the history: what was done, from the call's own fields only. */
export function describeUse(kind: GrantKind, args: Record<string, unknown>): string {
  const clip = (text: string) => (text.length > 80 ? `${text.slice(0, 77)}...` : text);
  if (kind === "add_calendar_event") return str(args.title) ? `Added "${clip(str(args.title))}" to the calendar.` : "Added an event to the calendar.";
  if (kind === "set_reminder") return str(args.text || args.task) ? `Set a reminder: ${clip(str(args.text || args.task))}.` : "Set a reminder.";
  if (kind === "house_scene") {
    const names = (Array.isArray(args.targets) ? (args.targets as { name?: unknown }[]) : []).map((item) => str(item?.name)).filter(Boolean).slice(0, 3);
    return names.length ? `Turned on the scene ${names.join(", ")}.` : "Turned on a home scene.";
  }
  return "Sent a reply to someone in your contacts.";
}

export type ClaimInput = {
  personId: string; taskId: string; tool: string; args: Record<string, unknown>;
  band: string; tainted: boolean; now?: Date;
  /** Whether every address is one the person's own address book holds. Only asked for a mail send. */
  knownRecipients?: (addresses: string[]) => Promise<boolean>;
};
export type ClaimResult = { ok: true; grantId: string; kind: GrantKind; useId: string } | { ok: false };

/** Clears one call to run without a card: all the conditions, then one use counted down atomically and one history row. Never throws. */
export async function claimGrant(input: ClaimInput): Promise<ClaimResult> {
  const no: ClaimResult = { ok: false };
  try {
    const kind = grantKindFor(input.tool, input.args);
    if (kind === null || isNeverGrantable(kind)) return no;
    if (!isAdultBand(input.band) || input.tainted) return no;
    const now = input.now ?? new Date();
    const task = db.select().from(scheduledTasks).where(and(eq(scheduledTasks.id, input.taskId), eq(scheduledTasks.person, input.personId), isNull(scheduledTasks.deletedAt))).get();
    if (!task || task.state !== "active") return no;
    let newRecipient = false;
    if (kind === "send_reply_to_known_contact") {
      const to = Array.isArray(input.args.to) && (input.args.to as unknown[]).every((item) => typeof item === "string") ? (input.args.to as string[]) : [];
      // A reply names the message it answers and every recipient is in the person's own address book; anything else is a new recipient.
      newRecipient = !(str(input.args.reply_to) !== "" && to.length > 0 && to.every((item) => item.includes("@")) && input.knownRecipients !== undefined && (await input.knownRecipients(to)));
    }
    if (neverAlone({ action: str(input.args.action), newRecipient, forAnotherPerson: input.args.forAnotherPerson === true || input.args.for_another_person === true })) return no;
    const stamp = now.toISOString();
    const candidates = db.select().from(taskGrants)
      .where(and(eq(taskGrants.taskId, input.taskId), eq(taskGrants.personId, input.personId), eq(taskGrants.kind, kind), isNull(taskGrants.revokedAt), gt(taskGrants.usesLeft, 0), gt(taskGrants.expiresAt, stamp))).orderBy(taskGrants.expiresAt).all();
    for (const candidate of candidates) {
      const claimed = db.update(taskGrants).set({ usesLeft: sql`${taskGrants.usesLeft} - 1`, updatedAt: stamp, hlc: nextHlc() })
        .where(and(eq(taskGrants.id, candidate.id), isNull(taskGrants.revokedAt), gt(taskGrants.usesLeft, 0), gte(taskGrants.expiresAt, stamp))).returning({ id: taskGrants.id }).all();
      if (claimed.length !== 1) continue;
      const useId = newTaskGrantUseId();
      db.insert(taskGrantUses).values({ id: useId, grantId: candidate.id, personId: input.personId, taskId: input.taskId, kind, summary: describeUse(kind, input.args), turnId: null, provenance: "task", hlc: nextHlc(), createdAt: stamp, updatedAt: stamp }).run();
      return { ok: true, grantId: candidate.id, kind, useId };
    }
    return no;
  } catch {
    return no;
  }
}

/** The turn that used a grant, so the history can find the Undo receipt the tool wrote for it. */
export function attachUseTurn(useId: string, turnId: string): void {
  db.update(taskGrantUses).set({ turnId }).where(eq(taskGrantUses.id, useId)).run();
}

// Calls a grant cleared in this run, keyed by the run object (the same one the policy and tool nodes both hold) and the call id.
const cleared = new WeakMap<object, Set<string>>();
export function markGranted(run: object, callId: string): void {
  const set = cleared.get(run) ?? new Set<string>();
  set.add(callId);
  cleared.set(run, set);
}
export function wasGranted(run: object, callId: string): boolean { return cleared.get(run)?.has(callId) === true; }
