// DATA-LOCATION-02c: the note a move from Settings leaves beside the location
// record. The record's `move` field is the authority for every folder; this
// note only carries what the record's shape has no room for: the classes and
// targets the person asked for, the backup taken first, whether the hub
// finished stopping (so the next boot runs the move instead of abandoning
// it), and how it ended, for the status route and Repairs. Database-free:
// the boot guard's move-mode child reads and writes it.
import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

export const MOVE_PLAN_FILE = "data-move-plan.json";

/** stopping: planned, the hub is closing its database. ready: closed, the
 * next boot runs it. running: the move-mode child has started copying.
 * switched: every class switched, waiting for the first boot's proof.
 * proved: the first boot proved it. failed, abandoned, rolled-back: it ended
 * with nothing lost, `message` says why. */
export type MovePlanState = "stopping" | "ready" | "running" | "switched" | "proved" | "failed" | "abandoned" | "rolled-back";

export interface MovePlan {
  moveId: string;
  state: MovePlanState;
  requests: Array<{ classId: string; to: string; refetch?: boolean }>;
  requestedAt: string;
  updatedAt: string;
  /** The backup taken before the hub stopped. */
  backup: { filename: string; createdAt: string } | null;
  message?: string;
  /** Set once a normal boot has put the ending in Repairs. */
  reported?: boolean;
}

export function movePlanPath(recordPath: string): string {
  return join(dirname(recordPath), MOVE_PLAN_FILE);
}

export function readMovePlan(recordPath: string): MovePlan | null {
  const file = movePlanPath(recordPath);
  if (!existsSync(file)) return null;
  try {
    return JSON.parse(readFileSync(file, "utf8")) as MovePlan;
  } catch {
    return null;
  }
}

/** Atomic: a temp file beside it, then a rename. The record's folder already
 * exists (the record is in it), so nothing is created but the file. */
export function writeMovePlan(recordPath: string, plan: MovePlan): void {
  const file = movePlanPath(recordPath);
  const temp = `${file}.${process.pid}.tmp`;
  writeFileSync(temp, `${JSON.stringify({ ...plan, updatedAt: new Date().toISOString() }, null, 2)}\n`, { mode: 0o600 });
  renameSync(temp, file);
}

export function updateMovePlan(recordPath: string, moveId: string, change: Partial<MovePlan>): MovePlan | null {
  const plan = readMovePlan(recordPath);
  if (!plan || plan.moveId !== moveId) return null;
  const next = { ...plan, ...change };
  writeMovePlan(recordPath, next);
  return next;
}

export function clearMovePlan(recordPath: string): void {
  rmSync(movePlanPath(recordPath), { force: true });
}
