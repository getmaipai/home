export type CompanionJobSignalRow = {
  id: string;
  kind: string;
  state: string;
  needs_you?: boolean;
};

export type CompanionJobSignals = {
  jobRunning: boolean;
  jobWaiting: boolean;
  runningJobIds: Set<string>;
  doneJobIds: Set<string>;
};

const IGNORED_KINDS = new Set(["chat", "schedule", "watch"]);
const RUNNING_STATES = new Set(["running", "queued", "working"]);

export function companionJobSignals(rows: readonly CompanionJobSignalRow[]): CompanionJobSignals {
  const runningJobIds = new Set<string>();
  const doneJobIds = new Set<string>();
  let jobWaiting = false;

  for (const row of rows) {
    if (IGNORED_KINDS.has(row.kind)) continue;

    if (RUNNING_STATES.has(row.state)) {
      runningJobIds.add(row.id);
    }
    if (row.needs_you === true || row.state === "waiting") {
      jobWaiting = true;
    }
    if (row.state === "done") {
      doneJobIds.add(row.id);
    }
  }

  return { jobRunning: runningJobIds.size > 0, jobWaiting, runningJobIds, doneJobIds };
}