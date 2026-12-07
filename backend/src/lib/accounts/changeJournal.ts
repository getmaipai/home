// ACTION-UNDO-01: the shared change journal every approved write-class action runs inside.
// The order is fixed: snapshot, store the entry encrypted, apply, finish the entry with the restore recipe.
// A snapshot or store failure blocks the action (no snapshot, no write); an apply failure deletes the row and rethrows.
// The entry body (snapshot, what, restore, taint bits) is stored encrypted, so the bare row never carries the text.
import { and, eq, isNull, lt } from "drizzle-orm";
import { db } from "@/db";
import { changeJournal } from "@/db/schema";
import { newJournalId } from "@/lib/id";
import { decryptSecret, encryptSecret } from "@/lib/secrets";
import type { RunTaint } from "./taint";

/** How long an unused entry stays undoable when the caller gives no retention: 30 days. */
const DEFAULT_RETENTION_DAYS = 30;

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
  applyFn: () => Promise<{ result: T; restore: JournalRestore }>,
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
  const expiresAt = new Date(now.getTime() + (i.retentionDays ?? DEFAULT_RETENTION_DAYS) * 86_400_000).toISOString();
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
  let applied: { result: T; restore: JournalRestore };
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

/** Delete the journal rows whose expiry has passed. Returns how many went. */
export function purgeExpiredJournal(now: Date = new Date()): number {
  return db.delete(changeJournal).where(lt(changeJournal.expiresAt, now.toISOString())).returning({ id: changeJournal.id }).all().length;
}
