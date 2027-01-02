// R9 (local coder sub-sessions): when a session stops or ends, the local helpers nested under it end with it, so no helper round is left running with nobody to read its answer.
// Only the parent's own live children (one level, lib/codingChildLinks.ts) and only `local` ones: an outside helper is the outside agent's own lane and stays the person's to stop.
import { and, eq, isNull } from "drizzle-orm";
import { db } from "@/db";
import { codingSessions } from "@/db/schema";
import { appendLogLine } from "@/lib/log";
import type { PersonRow } from "@/types";

/** The tool the local coder and the Claude API worker ask Home for a helper with (Home's own Pi extension, lib/codingPiLaunch.ts). */
export const HELPER_TOOL = "start_helper";

/** How many times each session has been stopped (or deleted) in this process: a spawn that was waiting on its worktree sees that a stop happened meanwhile. */
const stops = new Map<string, number>();
export const stopCountOf = (sessionId: string): number => stops.get(sessionId) ?? 0;

/** The ids of a session's live local helpers (worker unset or `local`). */
export function localChildIdsOf(personId: string, parentId: string): string[] {
  return db.select({ id: codingSessions.id, worker: codingSessions.worker }).from(codingSessions)
    .where(and(eq(codingSessions.personId, personId), eq(codingSessions.parentSessionId, parentId), isNull(codingSessions.deletedAt))).orderBy(codingSessions.createdAt).all()
    .filter((r) => !r.worker || r.worker === "local").map((r) => r.id);
}

/** Stops each local helper of `parentId` with `stop` (the turn queue's own stop: aborts the round, denies its asks, clears its waiting messages). Returns how many were stopped. */
export function stopLocalChildren(person: Pick<PersonRow, "id">, parentId: string, stop: (person: Pick<PersonRow, "id">, sessionId: string) => boolean): number {
  stops.set(parentId, stopCountOf(parentId) + 1);
  const ids = localChildIdsOf(person.id, parentId);
  for (const id of ids) stop(person, id);
  if (ids.length) appendLogLine(`coding children_stopped parent=${parentId} count=${ids.length}`);
  return ids.length;
}
