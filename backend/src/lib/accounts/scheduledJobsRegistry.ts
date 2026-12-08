// SCHEDULED-JOBS-01 part B: the registry of job sources behind the scheduled-jobs panel.
// The registry is EMPTY by default: each job store (read-only briefs, mail triggers, local rules)
// registers itself when it is built; none is persistent yet. This module holds no rows of its own,
// only the source list the panel reads through listScheduledJobs / pauseJob / deleteJob / householdJobCounts.
import type { JobSource } from "./scheduledJobsPanel";

const sources: JobSource[] = [];

/** A job store calls this once when it is built. No duplicates per kind are enforced; ordering is registration order. */
export function registerJobSource(source: JobSource): void {
  sources.push(source);
}

/** The live source list. Callers read it fresh per request so late registrations show up. */
export function jobSources(): JobSource[] {
  return sources;
}

/** Tests only: drop every registered source so each test starts from the empty default. */
export function __resetJobSourcesForTests(): void {
  sources.length = 0;
}
