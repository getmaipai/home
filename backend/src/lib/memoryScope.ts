// COMP-06: the one place that decides which memories a run may read.
//
// Each companion keeps its own memories. A foreground chat turn reads the
// companion of its conversation (memory.ts filterToCompanion, unchanged). A
// background run (a scheduled turn, an errand, a watch, a show brief, any
// other system task) is held to a stricter rule:
//   - the companion that started it: its own life records and the person
//     facts written in its own chats;
//   - the shared records: household facts and person facts bound to no
//     companion;
//   - never another companion's, and a run with no companion (null) reads
//     the shared records only.
// Child and teen filters, the sensitive and device gates and canRead() run
// as before; this scope only removes more rows, never adds any.
// No import from memory.ts: memory.ts imports this file.

export type RunKind = "chat" | "scheduled" | "errand" | "watch" | "brief" | "system-task";

export const BACKGROUND_RUN_KINDS: readonly RunKind[] = ["scheduled", "errand", "watch", "brief", "system-task"];

export interface MemoryRunScope {
  readonly personId: string;
  readonly companionId: string | null;
  readonly kind: RunKind;
  /** True for every kind but "chat": companion-scope rows are cut to this companion's own. */
  readonly strict: boolean;
  /** What filterToCompanion() and the episode search receive. */
  readonly viewerCompanionId: string | null;
}

export function memoryScopeForRun(run: { personId: string; companionId: string | null | undefined; kind: RunKind }): MemoryRunScope {
  const companionId = run.companionId ? run.companionId : null;
  return { personId: run.personId, companionId, kind: run.kind, strict: run.kind !== "chat", viewerCompanionId: companionId };
}

/** Rows a strict run may read. A foreground scope keeps every row (its own filter runs elsewhere). */
export function filterRowsToRun<T extends { scope?: string; companionId?: string | null; person?: string | null }>(rows: T[], scope: MemoryRunScope): T[] {
  if (!scope.strict) return rows;
  return rows.filter((row) => {
    if (row.scope === "companion") return scope.companionId !== null && row.companionId === scope.companionId;
    if (row.scope === "person") return row.person === scope.personId;
    return true;
  });
}
