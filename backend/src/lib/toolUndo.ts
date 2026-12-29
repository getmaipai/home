import { and, desc, eq, gt, isNull, lt } from "drizzle-orm";
import { createHash } from "node:crypto";
import { db } from "@/db";
import { toolUndo, scheduledJobs, lists, notes, noteChunks, noteLinks, noteProposals, people } from "@/db/schema";
import { reminderInputsOf } from "@/lib/repeatReminders";
import { newToolUndoId } from "@/lib/id";
import { cancelJob } from "@/lib/scheduler";
import {
  deleteList, editItem, getList, moveItems, removeItem, reorderItems, restoreItems, updateList,
  type RemovedItem,
} from "@/lib/lists";
import { deleteAlarm, restoreAlarmState, undeleteAlarm, type AlarmState } from "@/lib/alarms";
import { rescheduleReminder, restoreReminder } from "@/lib/reminderActions";
import { recordToolAudit } from "@/lib/toolAudit";
import { nextHlc } from "@/lib/hlc";
import type { CalendarUndo } from "@/lib/accounts/calendarSession";
import type { PersonRow } from "@/types";
import { readFileSync, writeFileSync, unlinkSync, existsSync } from "node:fs";
import { join } from "node:path";
import { indexVault } from "@/lib/notes/index";
import { isVaultReadOnly, READ_ONLY_MESSAGE, vaultPath, vaultRoot, type VaultScope } from "@/lib/notes/vault";

export type UndoInverse =
  | { kind: "cancel_reminder"; id: string }
  // REMIND-OTHER: takes back a reminder sent to someone else; the job is theirs, so only its own sender may.
  | { kind: "cancel_sent_reminder"; id: string }
  | { kind: "remove_item"; listId: string; itemId: string }
  | { kind: "restore_list"; listId: string }
  | { kind: "remove_list"; listId: string }
  | { kind: "rename_list"; listId: string; title: string }
  | { kind: "set_items_done"; listId: string; itemIds: string[]; done: boolean }
  | { kind: "move_items_back"; fromListId: string; toListId: string; itemIds: string[] }
  | { kind: "restore_items"; listId: string; removed: RemovedItem[] }
  | { kind: "edit_item_back"; listId: string; itemId: string; previousText: string }
  | { kind: "reorder_back"; listId: string; order: string[] }
  | { kind: "alarm_state_back"; alarmId: string; state: AlarmState }
  | { kind: "restore_alarm"; alarmId: string }
  | { kind: "remove_alarm"; alarmId: string }
  /** Context only: which list and items a read showed. Written already used, so it never offers Undo. */
  | { kind: "list_context"; listId: string; itemIds: string[] }
  | { kind: "batch"; inverses: UndoInverse[] }
  | { kind: "restore_reminder"; id: string }
  | { kind: "reschedule_reminder"; id: string; nextRunAt: string; task?: string; untilDone?: boolean }
  | { kind: "house_restore"; calls: Array<{ domain: string; service: string; data: Record<string, unknown> }> }
  /** CAL-WRITE-01: a calendar write's inverse. Async, so applyInverse returns false here and accounts/calWrite.ts runs it via session.applyUndo. */
  | { kind: "calendar_undo"; undo: CalendarUndo }
  /** MAIL-SEND-01b: a saved draft's inverse. Async, so applyInverse returns false here and accounts/mailSend.ts runs it via session.deleteDraft. */
  | { kind: "mail_draft_undo"; accountId: string; draftId: string }
  | { kind: "note_create"; scope: VaultScope; ownerPersonId: string | null; path: string; title: string; noteId: string; contentHash: string }
  | { kind: "note_append"; scope: VaultScope; ownerPersonId: string | null; path: string; title: string; previous: string; currentHash: string }
  /** HOME-08: a pending note edit proposal the assistant stored. Undo withdraws it while it is still pending; a decided one stays. */
  | { kind: "note_proposal"; proposalId: string };

/** How long an expired or used Undo row is kept before it is deleted (a late tap still gets "expired", not "none"). */
const KEEP_AFTER_EXPIRY_MS = 60 * 60_000;

/** Deletes Undo rows that expired more than an hour ago. Called wherever Undo rows are written or used, so the rows
 * that carry a person's removed list items or alarm labels do not outlive their use. */
export function purgeExpiredUndo(now = new Date()): number {
  const cutoff = new Date(now.getTime() - KEEP_AFTER_EXPIRY_MS).toISOString();
  return db.delete(toolUndo).where(lt(toolUndo.expiresAt, cutoff)).returning({ id: toolUndo.id }).all().length;
}

/** Records which list and items a read (show or find) touched, so "that list" and "those items" work on the next turn.
 * The row is written already used: it has no Undo, and the block builder shows none. */
export function recordListContext(
  input: { personId: string; turnId?: string | null; tool: string; action: string; listId: string; itemIds: string[] },
  now = new Date(),
): void {
  const receipt = recordUndo({
    personId: input.personId,
    turnId: input.turnId,
    tool: input.tool,
    action: input.action,
    inverse: { kind: "list_context", listId: input.listId, itemIds: input.itemIds },
  }, now);
  db.update(toolUndo).set({ usedAt: now.toISOString() }).where(eq(toolUndo.id, receipt.id)).run();
}

export function recordUndo(
  input: {
    personId: string;
    turnId?: string | null;
    tool: string;
    action: string;
    inverse: UndoInverse;
  },
  now = new Date(),
): { id: string; expiresAt: string } {
  purgeExpiredUndo(now);
  const id = newToolUndoId();
  const expiresAt = new Date(now.getTime() + 10 * 60_000).toISOString();
  db.insert(toolUndo).values({
    id,
    personId: input.personId,
    turnId: input.turnId ?? null,
    tool: input.tool,
    action: input.action,
    inverseJson: JSON.stringify(input.inverse),
    expiresAt,
    usedAt: null,
  }).run();
  return { id, expiresAt };
}

export function undoBlockFor(
  row: { id: string; usedAt: string | null; expiresAt: string },
  now = new Date(),
): { label: "Undo"; action: "undo" } | undefined {
  return !row.usedAt && Date.parse(row.expiresAt) > now.getTime() ? { label: "Undo", action: "undo" } : undefined;
}

export function undoPropsFor(id: string): { label: "Undo"; action: "undo" } | undefined {
  const row = db.select().from(toolUndo).where(eq(toolUndo.id, id)).get();
  return row ? undoBlockFor(row) : undefined;
}

/** Whether this person may change this list: their own, or a household list. An owner or admin gets no wider reach here,
 * so an Undo can never reach a list the resolver would not have shown them (rule 6a). */
function mayTouchList(actor: PersonRow, listId: string): boolean {
  const list = db.select().from(lists).where(and(eq(lists.id, listId), isNull(lists.deletedAt))).get();
  return list !== undefined && (list.person === actor.id || list.scope === "household");
}

function applyInverse(actor: PersonRow, inverse: UndoInverse, now: Date, runServiceCall?: (domain: string, service: string, data: Record<string, unknown>) => Promise<boolean>): boolean | Promise<boolean> {
  if (inverse.kind === "note_create") {
    const vault = { scope: inverse.scope, ownerPersonId: inverse.ownerPersonId } as const;
    const path = vaultPath(undefined, vault, inverse.path);
    if (!existsSync(path)) return false;
    const current = readFileSync(path, "utf8");
    if (createHash("sha256").update(current).digest("hex") !== inverse.contentHash) return false;
    const dir = vaultRoot(undefined, vault);
    // On a failed add or commit the note goes back on disk exactly as it was, the path leaves the index unstaged,
    // and the vault is re-indexed so search finds it again. A throwing re-index must not hide the failure.
    const restore = () => {
      writeFileSync(path, current, "utf8");
      try { Bun.spawnSync(["git", "reset", "-q", "--", inverse.path], { cwd: dir }); } catch {}
      try { indexVault(vault); } catch {}
    };
    try { unlinkSync(path); indexVault(vault); } catch { restore(); return false; }
    if (Bun.spawnSync(["git", "add", "-A"], { cwd: dir }).exitCode !== 0) { restore(); return false; }
    const ok = Bun.spawnSync(["git", "-c", "user.name=MaiPai Home", "-c", "user.email=home@localhost", "commit", "--allow-empty", "-m", `undo: ${inverse.title}`, "--author", "MaiPai Home <home@localhost>"], { cwd: dir }).exitCode === 0;
    if (!ok) restore();
    return ok;
  }
  if (inverse.kind === "note_append") {
    const vault = { scope: inverse.scope, ownerPersonId: inverse.ownerPersonId } as const;
    const path = vaultPath(undefined, vault, inverse.path);
    if (!existsSync(path)) return false;
    if (createHash("sha256").update(readFileSync(path, "utf8")).digest("hex") !== inverse.currentHash) return false;
    const beforeUndo = readFileSync(path, "utf8");
    const dir = vaultRoot(undefined, vault);
    // On a failed add or commit the pre-undo content returns to disk, the path leaves the index unstaged, and the
    // vault is re-indexed. A throwing re-index must not hide the failure.
    const restore = () => {
      writeFileSync(path, beforeUndo, "utf8");
      try { Bun.spawnSync(["git", "reset", "-q", "--", inverse.path], { cwd: dir }); } catch {}
      try { indexVault(vault); } catch {}
    };
    try { writeFileSync(path, inverse.previous, "utf8"); indexVault(vault); } catch { restore(); return false; }
    if (Bun.spawnSync(["git", "add", "-A"], { cwd: dir }).exitCode !== 0) { restore(); return false; }
    const ok = Bun.spawnSync(["git", "-c", "user.name=MaiPai Home", "-c", "user.email=home@localhost", "commit", "--allow-empty", "-m", `undo: ${inverse.title}`, "--author", "MaiPai Home <home@localhost>"], { cwd: dir }).exitCode === 0;
    if (!ok) restore();
    return ok;
  }
  if (inverse.kind === "note_proposal") {
    return db.delete(noteProposals).where(and(eq(noteProposals.id, inverse.proposalId), eq(noteProposals.status, "pending"))).returning({ id: noteProposals.id }).all().length === 1;
  }
  if (inverse.kind === "house_restore") {
    if (!runServiceCall) return false;
    return (async () => {
      for (const call of inverse.calls) {
        if (!await runServiceCall(call.domain, call.service, call.data)) return false;
      }
      return true;
    })();
  }
  if (inverse.kind === "cancel_reminder") return cancelJob(actor, inverse.id).ok;
  if (inverse.kind === "cancel_sent_reminder") return cancelSentReminder(actor, inverse.id);
  if (inverse.kind === "restore_reminder") return restoreReminder(actor, inverse.id);
  if (inverse.kind === "reschedule_reminder") return rescheduleReminder(actor, inverse.id, inverse.nextRunAt, inverse.task, inverse.untilDone);
  if (inverse.kind === "remove_item") return removeItem(actor, inverse.listId, inverse.itemId).ok;
  if (inverse.kind === "restore_list") {
    const list = db.select().from(lists).where(eq(lists.id, inverse.listId)).get();
    if (list === undefined || list.deletedAt === null) return false;
    if (list.person !== actor.id && list.scope !== "household") return false;
    db.update(lists)
      .set({ deletedAt: null, updatedAt: now.toISOString(), hlc: nextHlc() })
      .where(eq(lists.id, inverse.listId))
      .run();
    return true;
  }
  if (inverse.kind === "remove_list") {
    // Only a list this person made (create_list and copy_list make person lists), never a household list.
    const list = db.select().from(lists).where(and(eq(lists.id, inverse.listId), isNull(lists.deletedAt))).get();
    if (list === undefined || list.scope !== "person" || list.person !== actor.id) return false;
    return deleteList(actor, inverse.listId).ok;
  }
  if (inverse.kind === "rename_list") {
    if (!mayTouchList(actor, inverse.listId)) return false;
    return updateList(actor, inverse.listId, { title: inverse.title }).ok;
  }
  if (inverse.kind === "set_items_done") {
    if (!mayTouchList(actor, inverse.listId)) return false;
    const list = getList(actor, inverse.listId);
    if (!list.ok) return false;
    const present = inverse.itemIds.filter((id) => list.value.items.some((item) => item.id === id));
    if (present.length === 0) return false;
    return present.every((id) => editItem(actor, inverse.listId, id, { done: inverse.done }).ok);
  }
  if (inverse.kind === "move_items_back") {
    if (!mayTouchList(actor, inverse.fromListId) || !mayTouchList(actor, inverse.toListId)) return false;
    return moveItems(actor, inverse.fromListId, inverse.toListId, inverse.itemIds).ok;
  }
  if (inverse.kind === "restore_items") {
    if (!mayTouchList(actor, inverse.listId)) return false;
    return restoreItems(actor, inverse.listId, inverse.removed).ok;
  }
  if (inverse.kind === "edit_item_back") {
    if (!mayTouchList(actor, inverse.listId)) return false;
    return editItem(actor, inverse.listId, inverse.itemId, { text: inverse.previousText }).ok;
  }
  if (inverse.kind === "reorder_back") {
    if (!mayTouchList(actor, inverse.listId)) return false;
    return reorderItems(actor, inverse.listId, inverse.order).ok;
  }
  // Alarm records are the person's own only (lib/alarms.ts matches the person on every read), so no one reaches another's.
  if (inverse.kind === "alarm_state_back") return restoreAlarmState(actor, inverse.alarmId, inverse.state);
  if (inverse.kind === "restore_alarm") return undeleteAlarm(actor, inverse.alarmId);
  if (inverse.kind === "remove_alarm") return deleteAlarm(actor, inverse.alarmId).ok;
  if (inverse.kind === "batch") {
    if (inverse.inverses.length === 0 || inverse.inverses.some((entry) => entry.kind === "batch")) return false;
    return inverse.inverses.every((entry) => entry.kind !== "house_restore" && applyInverse(actor, entry, now) === true);
  }
  return false;
}

export type UndoResult = { ok: true } | { ok: false; status: 404 | 409; error: string };
export function runUndo(actor: PersonRow, undoId: string, now?: Date): UndoResult;
export function runUndo(actor: PersonRow, undoId: string, now: Date, runServiceCall?: undefined): UndoResult;
export function runUndo(
  actor: PersonRow,
  undoId: string,
  now: Date,
  runServiceCall: (domain: string, service: string, data: Record<string, unknown>) => Promise<boolean>,
): Promise<UndoResult>;
export function runUndo(
  actor: PersonRow,
  undoId: string,
  now = new Date(),
  runServiceCall?: (domain: string, service: string, data: Record<string, unknown>) => Promise<boolean>,
): UndoResult | Promise<UndoResult> {
  purgeExpiredUndo(now);
  const row = db.select().from(toolUndo).where(eq(toolUndo.id, undoId)).get();
  if (!row || row.personId !== actor.id) return { ok: false, status: 404, error: "no such undo" };
  if (row.usedAt || Date.parse(row.expiresAt) <= now.getTime()) return { ok: false, status: 409, error: "undo expired or already used" };
  const claimed = db.update(toolUndo).set({ usedAt: now.toISOString() }).where(and(eq(toolUndo.id, undoId), isNull(toolUndo.usedAt))).returning({ id: toolUndo.id }).all();
  if (claimed.length !== 1) return { ok: false, status: 409, error: "undo expired or already used" };
  let inverse: UndoInverse;
  try {
    inverse = JSON.parse(row.inverseJson) as UndoInverse;
  } catch {
    db.update(toolUndo).set({ inverseJson: JSON.stringify({ kind: "spent" }) }).where(eq(toolUndo.id, undoId)).run();
    return { ok: false, status: 409, error: "invalid undo" };
  }
  if (inverse.kind === "note_create" || inverse.kind === "note_append") {
    // A vault that became a read-only source after the write must not be changed by an Undo. The row stays usable if the folder is made writable again.
    let readOnly = false;
    try { readOnly = isVaultReadOnly(undefined, { scope: inverse.scope, ownerPersonId: inverse.ownerPersonId }); } catch { readOnly = false; }
    if (readOnly) {
      db.update(toolUndo).set({ usedAt: null }).where(eq(toolUndo.id, undoId)).run();
      return { ok: false, status: 409, error: READ_ONLY_MESSAGE };
    }
  }
  if (inverse.kind === "note_proposal") {
    const proposal = db.select({ status: noteProposals.status }).from(noteProposals).where(eq(noteProposals.id, inverse.proposalId)).get();
    if (proposal?.status === "stale") {
      db.update(toolUndo).set({ inverseJson: JSON.stringify({ kind: "spent" }) }).where(eq(toolUndo.id, undoId)).run();
      return { ok: false, status: 409, error: "That suggestion is out of date because the note changed. Reject it from Suggestions in Notes." };
    }
  }
  const applied = applyInverse(actor, inverse, now, runServiceCall);
  if (applied instanceof Promise) return applied.then((ok) => finishUndo(actor, row, undoId, now, ok));
  const ok = applied;
  return finishUndo(actor, row, undoId, now, ok);
}

function finishUndo(actor: PersonRow, row: typeof toolUndo.$inferSelect, undoId: string, now: Date, ok: boolean): UndoResult {
  // A house Undo that failed (Home Assistant unreachable, one call refused) keeps its row until it expires so the person can try again:
  // its calls set absolute states, so replaying them is safe.
  if (!ok) {
    try {
      if ((JSON.parse(row.inverseJson) as { kind?: string }).kind === "house_restore") {
        db.update(toolUndo).set({ usedAt: null }).where(eq(toolUndo.id, undoId)).run();
        return { ok: false, status: 409, error: "undo action is no longer available" };
      }
    } catch { /* fall through to the spent path */ }
  }
  // Once used the row keeps no list items, alarm labels or ids: only the fact that it was spent.
  db.update(toolUndo)
    .set({ inverseJson: JSON.stringify({ kind: "spent" }) })
    .where(eq(toolUndo.id, undoId))
    .run();
  if (!ok) return { ok: false, status: 409, error: "undo action is no longer available" };
  recordToolAudit({ personId: actor.id, tool: row.tool, action: row.action, decision: "undo", band: actor.role });
  return { ok: true };
}

/** ASSIST-UNDO-03: the model's `undo` action. Runs the speaker's own most recent unexpired, unused Undo row as that
 * person, never anyone else's. The reply is a plain sentence; runUndo writes the text-free audit row. */
export function undoLatest(actor: PersonRow, now = new Date()): { done: boolean; reply: string } {
  purgeExpiredUndo(now);
  const row = db.select().from(toolUndo)
    .where(and(eq(toolUndo.personId, actor.id), isNull(toolUndo.usedAt), gt(toolUndo.expiresAt, now.toISOString())))
    .orderBy(desc(toolUndo.expiresAt))
    .get();
  if (!row) return { done: false, reply: "There is nothing to undo." };
  const result = runUndo(actor, row.id, now);
  return result.ok ? { done: true, reply: "Undone." } : { done: false, reply: "I couldn't undo that." };
}

function cancelSentReminder(actor: PersonRow, jobId: string): boolean {
  const job = db.select().from(scheduledJobs).where(eq(scheduledJobs.id, jobId)).get();
  if (!job || !job.personId || reminderInputsOf(job).from !== actor.id) return false;
  const recipient = db.select().from(people).where(eq(people.id, job.personId)).get();
  return !!recipient && cancelJob(recipient, jobId).ok;
}
