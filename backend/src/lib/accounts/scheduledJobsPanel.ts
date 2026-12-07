// SCHEDULED-JOBS-01: one panel listing every scheduled or standing job the agent runs for a person
// (read-only briefs, mail triggers, approved local mail rules): next run, last result, pause, delete.
// This is the data layer for the ROUTINES-01 list (ROUTINES-01 is not built; this is not a second list).
// It is one view over the existing job sources, never a second scheduler and never a second list of jobs:
// running jobs stay in Activity, alarms stay in Clock. Pure module: no db, no network, everything injected.
// The household view is counts only, never ids, titles or person ids.

export const SCHEDULABLE_KINDS = ["brief", "mail_trigger", "local_rule"] as const;

export type JobKind = (typeof SCHEDULABLE_KINDS)[number];

const SCHEDULABLE: ReadonlySet<string> = new Set<string>(SCHEDULABLE_KINDS);

/** Anything send-like can never be scheduled: there is no standing send approval. */
export function canSchedule(input: { kind: string; sends?: boolean; approved?: boolean }): boolean {
  if (!SCHEDULABLE.has(input.kind)) return false;
  if (input.sends === true) return false;
  if (input.kind === "local_rule" && input.approved === false) return false;
  return true;
}

export type LastResult = "never" | "ok" | "nothing_new" | "failed";

export interface SourceRow {
  id: string;
  kind: JobKind;
  title: string;
  nextRun: string | null;
  lastResult: LastResult;
  paused: boolean;
  /** Optional person id carried by some stores; sources strip it before handing rows to the panel. */
  owner?: string;
}

export interface JobSource {
  kind: JobKind;
  list(personId: string): SourceRow[];
  setPaused(personId: string, id: string, paused: boolean): boolean;
  remove(personId: string, id: string): boolean;
  /** Person ids with rows in this source; used only for household counts. */
  owners(): string[];
}

export interface ScheduledJobRow {
  id: string;
  kind: JobKind;
  title: string;
  nextRun: string | null;
  lastResult: LastResult;
  paused: boolean;
}

export type JobActionResult = { ok: true } | { ok: false; reason: "not_found" };

export interface HouseholdJobCounts {
  total: number;
  byKind: Record<JobKind, number>;
  paused: number;
}

/** All of the person's rows from every source: paused rows show no next run, soonest next run first, rows without one last (stable). */
export function listScheduledJobs(personId: string, sources: readonly JobSource[], now: Date): ScheduledJobRow[] {
  void now;
  const rows: ScheduledJobRow[] = [];
  for (const src of sources) {
    for (const r of src.list(personId)) {
      rows.push({
        id: r.id,
        kind: r.kind,
        title: r.title,
        nextRun: r.paused ? null : r.nextRun,
        lastResult: r.lastResult,
        paused: r.paused,
      });
    }
  }
  return rows.sort((a, b) => {
    if (a.nextRun === b.nextRun) return 0;
    if (a.nextRun === null) return 1;
    if (b.nextRun === null) return -1;
    return a.nextRun < b.nextRun ? -1 : a.nextRun > b.nextRun ? 1 : 0;
  });
}

/** Pause or resume: try each source until one owns the row and acts. */
export function pauseJob(personId: string, id: string, paused: boolean, sources: readonly JobSource[]): JobActionResult {
  for (const src of sources) {
    if (src.setPaused(personId, id, paused)) return { ok: true };
  }
  return { ok: false, reason: "not_found" };
}

/** Delete: try each source until one owns the row and removes it. */
export function deleteJob(personId: string, id: string, sources: readonly JobSource[]): JobActionResult {
  for (const src of sources) {
    if (src.remove(personId, id)) return { ok: true };
  }
  return { ok: false, reason: "not_found" };
}

/** Household view: counts only, computed from owners() and each owner's rows. Holds no id, title or person id. */
export function householdJobCounts(sources: readonly JobSource[]): HouseholdJobCounts {
  const byKind: Record<JobKind, number> = { brief: 0, mail_trigger: 0, local_rule: 0 };
  let total = 0;
  let paused = 0;
  for (const src of sources) {
    for (const owner of src.owners()) {
      for (const r of src.list(owner)) {
        total += 1;
        byKind[r.kind] += 1;
        if (r.paused) paused += 1;
      }
    }
  }
  return { total, byKind, paused };
}
