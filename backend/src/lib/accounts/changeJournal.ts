// ACTION-UNDO-01: the shared change journal every approved write-class action runs inside.
// The order is fixed: snapshot, store the entry encrypted, apply, finish the entry with the restore recipe.
// A snapshot or store failure blocks the action (no snapshot, no write); an apply failure deletes the row and rethrows.
// The entry body (snapshot, what, restore, taint bits) is stored encrypted, so the bare row never carries the text.
import { and, desc, eq, isNull, lt, sql } from "drizzle-orm";
import { db } from "@/db";
import { changeJournal } from "@/db/schema";
import { getHouseholdSettingValue } from "@/lib/settings";
import { INTEGRATIONS_UNDO_RETENTION_DAYS_KEY } from "@/settings/integrationsUndoKeys";
import { newJournalId } from "@/lib/id";
import { decryptSecret, encryptSecret } from "@/lib/secrets";
import type { RunTaint } from "./taint";

/** Fallback when the household setting is missing or out of range: 30 days. */
const DEFAULT_RETENTION_DAYS = 30;

/** ACTION-UNDO-03: how many days an unused journal entry stays undoable, read from the household setting.
 * A value outside 1..365 (or a missing/unreadable setting) falls back to the 30-day default. */
export function journalRetentionDays(): number {
  const v = getHouseholdSettingValue(INTEGRATIONS_UNDO_RETENTION_DAYS_KEY);
  return typeof v === "number" && Number.isInteger(v) && v >= 1 && v <= 365 ? v : DEFAULT_RETENTION_DAYS;
}

/** A restore recipe: plain JSON naming how to put the world back (kind plus whatever that kind needs). */
export type JournalRestore = { kind: string; [k: string]: unknown };

/** What one journal row holds once decrypted: what was about to happen, what did happen, and how to reverse it. */
export interface JournalBody {
  actionId: string;
  at: string;
  tool: string;
  what: string;
  snapshot: unknown;
  restore: JournalRestore | null;
  taint: RunTaint;
}

/** Why a write never started: the pre-write snapshot failed, or the entry could not be stored. Both mean nothing was written. */
export class JournalError extends Error {
  readonly kind: "snapshot_failed" | "store_failed";
  readonly cause?: unknown;

  constructor(kind: "snapshot_failed" | "store_failed", message: string, cause?: unknown) {
    super(message);
    this.name = "JournalError";
    this.kind = kind;
    this.cause = cause;
  }
}

const reason = (err: unknown): string => (err instanceof Error ? err.message : String(err));

function parseBody(entryEncrypted: string): JournalBody | null {
  try {
    return JSON.parse(decryptSecret(entryEncrypted)) as JournalBody;
  } catch {
    return null;
  }
}

/** Runs one write-class action inside a single journal entry.
 * snapshotFn must succeed before anything is written; applyFn only ever runs with the entry row on disk. */
export async function withJournal<T>(
  i: {
    personId: string;
    actionId: string;
    tool: string;
    batchId?: string;
    taint: RunTaint;
    retentionDays?: number;
    now?: Date;
  },
  snapshotFn: () => Promise<{ snapshot: unknown; what: string }>,
  // A null restore means the action cannot be reversed (an rsvp already mailed); the entry stays for the record.
  applyFn: () => Promise<{ result: T; restore: JournalRestore | null }>,
): Promise<{ result: T; entryId: string }> {
  const now = i.now ?? new Date();
  const at = now.toISOString();
  let snap: { snapshot: unknown; what: string };
  try {
    snap = await snapshotFn();
  } catch (err) {
    throw new JournalError("snapshot_failed", `could not snapshot the ${i.tool} state this action is about to change: nothing was written (${reason(err)})`, err);
  }
  const entryId = newJournalId();
  const expiresAt = new Date(now.getTime() + (i.retentionDays ?? journalRetentionDays()) * 86_400_000).toISOString();
  const body: JournalBody = {
    actionId: i.actionId,
    at,
    tool: i.tool,
    what: snap.what,
    snapshot: snap.snapshot,
    restore: null,
    taint: { untrusted: i.taint.untrusted, private: i.taint.private },
  };
  try {
    // The row exists before the write: a crash between the two leaves a pending entry, never a silent write.
    db.insert(changeJournal).values({
      id: entryId,
      personId: i.personId,
      batchId: i.batchId ?? null,
      actionId: i.actionId,
      tool: i.tool,
      createdAt: at,
      expiresAt,
      usedAt: null,
      status: "pending",
      entryEncrypted: encryptSecret(JSON.stringify(body)),
    }).run();
  } catch (err) {
    throw new JournalError("store_failed", `could not record this ${i.tool} change in the journal: nothing was written (${reason(err)})`, err);
  }
  let applied: { result: T; restore: JournalRestore | null };
  try {
    applied = await applyFn();
  } catch (err) {
    // Nothing landed, so there is nothing to restore: the entry goes away with it.
    db.delete(changeJournal).where(eq(changeJournal.id, entryId)).run();
    throw err;
  }
  db.update(changeJournal)
    .set({ status: "applied", entryEncrypted: encryptSecret(JSON.stringify({ ...body, restore: applied.restore })) })
    .where(eq(changeJournal.id, entryId))
    .run();
  return { result: applied.result, entryId };
}

/** The decrypted body of this person's own entry, or null for no such row or someone else's. */
export function readJournalEntry(personId: string, entryId: string): JournalBody | null {
  const row = db.select().from(changeJournal).where(eq(changeJournal.id, entryId)).get();
  if (!row || row.personId !== personId) return null;
  return parseBody(row.entryEncrypted);
}

/** Undo one journal entry with the runner registered for its restore kind. Claims the entry first (used_at), so a second
 * tap gets 409; a runner that throws gives the entry back and rethrows. */
export async function undoJournalEntry(i: {
  personId: string;
  entryId: string;
  runners: Record<string, (restore: JournalRestore, snapshot: unknown) => Promise<void>>;
  now?: Date;
}): Promise<{ ok: true } | { ok: false; status: 404 | 409; error: string }> {
  const now = i.now ?? new Date();
  const row = db.select().from(changeJournal).where(eq(changeJournal.id, i.entryId)).get();
  if (!row || row.personId !== i.personId) return { ok: false, status: 404, error: "no such journal entry" };
  if (row.usedAt) return { ok: false, status: 409, error: "journal entry already used" };
  if (Date.parse(row.expiresAt) <= now.getTime()) return { ok: false, status: 409, error: "journal entry expired" };
  if (row.status !== "applied") return { ok: false, status: 409, error: "journal entry never finished applying" };
  const body = parseBody(row.entryEncrypted);
  if (!body) return { ok: false, status: 409, error: "journal entry unreadable" };
  const restore = body.restore;
  if (!restore) return { ok: false, status: 409, error: "journal entry has no restore recipe" };
  const runner = i.runners[restore.kind];
  if (!runner) return { ok: false, status: 409, error: `no undo runner for ${restore.kind}` };
  const claimed = db.update(changeJournal)
    .set({ usedAt: now.toISOString() })
    .where(and(eq(changeJournal.id, i.entryId), isNull(changeJournal.usedAt)))
    .returning({ id: changeJournal.id })
    .all();
  if (claimed.length !== 1) return { ok: false, status: 409, error: "journal entry already used" };
  try {
    await runner(restore, body.snapshot);
  } catch (err) {
    db.update(changeJournal).set({ usedAt: null }).where(eq(changeJournal.id, i.entryId)).run();
    throw err;
  }
  return { ok: true };
}

/** One row of a person's undo history, ready for the UI: what Home changed, whether it can still be undone,
 * and when the record goes away. Never carries the snapshot or recipe text, only the one-line `what`. */
export interface JournalSummary {
  id: string;
  batchId: string | null;
  tool: string;
  at: string;
  what: string;
  status: "pending" | "applied";
  usedAt: string | null;
  expiresAt: string;
  undoable: boolean;
  cannotBeUndone: boolean;
}

/** Newest first, deterministically: journal ids are random, so same-millisecond rows fall back to rowid (insertion order). */
const newestFirst = [desc(changeJournal.createdAt), sql`rowid DESC`];

/** Restore kinds recorded for the log but with no undo runner and nothing to put back (a reply already mailed). */
const NON_UNDOABLE_RESTORE_KINDS = new Set(["calendar_rsvp_sent"]);

/** True when a finished entry's restore recipe could actually run: a recipe exists and its kind is undoable. */
function restoreIsUndoable(restore: JournalRestore | null): boolean {
  return restore !== null && !NON_UNDOABLE_RESTORE_KINDS.has(restore.kind);
}

/** This person's journal rows, newest first, for the undo UI. Rows whose entry cannot be decrypted are skipped.
 * undoable means applied, not yet used and not expired; batchId keeps only one batch's rows. */
export function listJournal(personId: string, opts?: { limit?: number; batchId?: string }): JournalSummary[] {
  const nowIso = new Date().toISOString();
  const conds = [eq(changeJournal.personId, personId)];
  if (opts?.batchId !== undefined) conds.push(eq(changeJournal.batchId, opts.batchId));
  const rows = db.select().from(changeJournal).where(and(...conds)).orderBy(...newestFirst).all();
  const summaries: JournalSummary[] = [];
  for (const row of rows) {
    const body = parseBody(row.entryEncrypted);
    if (!body) continue;
    summaries.push({
      id: row.id,
      batchId: row.batchId,
      tool: body.tool,
      at: body.at,
      what: body.what,
      status: row.status,
      usedAt: row.usedAt,
      expiresAt: row.expiresAt,
      // An entry whose restore recipe cannot run (none, or a kind with no undo) is kept for the record but never undone.
      undoable: row.status === "applied" && !row.usedAt && Date.parse(row.expiresAt) > Date.parse(nowIso) && restoreIsUndoable(body.restore),
      cannotBeUndone: !canBeUndone(body.tool),
    });
    if (opts?.limit !== undefined && summaries.length >= opts.limit) break;
  }
  return summaries;
}

/** The id of this person's newest entry that could actually be undone right now (applied, unused, unexpired),
 * or null when nothing qualifies. Used by the UI's single "undo my last change" affordance. */
export function latestUndoableEntry(personId: string): string | null {
  const nowIso = new Date().toISOString();
  const rows = db.select().from(changeJournal)
    .where(and(eq(changeJournal.personId, personId), eq(changeJournal.status, "applied"), isNull(changeJournal.usedAt)))
    .orderBy(...newestFirst)
    .all();
  for (const row of rows) {
    if (Date.parse(row.expiresAt) <= Date.parse(nowIso)) continue;
    const body = parseBody(row.entryEncrypted);
    if (!body || !restoreIsUndoable(body.restore)) continue;
    return row.id;
  }
  return null;
}

/** Undo every entry of one batch, newest first, so a multi-part change unwinds in reverse order of happening.
 * Stops at the first failure (an entry already used, expired or a runner that threw) keeping whatever was undone.
 * 404 when this person has no entries for that batch at all; 409 when an entry inside the batch refuses the undo. */
export async function undoJournalBatch(i: {
  personId: string;
  batchId: string;
  runners: Record<string, (restore: JournalRestore, snapshot: unknown) => Promise<void>>;
  now?: Date;
}): Promise<{ ok: true; undone: number } | { ok: false; status: 404 | 409; error: string; undone: number }> {
  const rows = db.select({ id: changeJournal.id }).from(changeJournal)
    .where(and(eq(changeJournal.personId, i.personId), eq(changeJournal.batchId, i.batchId)))
    .orderBy(...newestFirst)
    .all();
  if (rows.length === 0) return { ok: false, status: 404, error: `no journal batch ${i.batchId} for this person`, undone: 0 };
  let undone = 0;
  for (const row of rows) {
    let res: Awaited<ReturnType<typeof undoJournalEntry>>;
    try {
      res = await undoJournalEntry({ personId: i.personId, entryId: row.id, runners: i.runners, now: i.now });
    } catch (err) {
      return { ok: false, status: 409, error: reason(err), undone };
    }
    if (!res.ok) return { ok: false, status: res.status, error: res.error, undone };
    undone += 1;
  }
  return { ok: true, undone };
}

/** Effects whose result leaves the reach of any restore recipe: mail already sent, an unsubscribe already fired,
 * a form already submitted elsewhere, data already deleted for good. Everything else can be put back. */
const CANNOT_UNDO_EFFECTS = new Set(["send_mail", "unsubscribe", "browser_form_submit", "permanent_delete", "send"]);

export function canBeUndone(effect: string): boolean {
  return !CANNOT_UNDO_EFFECTS.has(effect);
}

/** The label the UI shows next to an effect canBeUndone() returns false for. */
export const CANNOT_UNDO_LABEL = "cannot be undone";

/** The card label for an effect: the cannot-undo warning when no restore recipe can reverse it, null when it can. */
export function approvalLabel(effect: string): string | null {
  return canBeUndone(effect) ? null : CANNOT_UNDO_LABEL;
}

/** Delete the journal rows whose expiry has passed. Returns how many went. */
export function purgeExpiredJournal(now: Date = new Date()): number {
  return db.delete(changeJournal).where(lt(changeJournal.expiresAt, now.toISOString())).returning({ id: changeJournal.id }).all().length;
}
