// SCHEDULED-JOBS-01: the one list of every scheduled or standing job the agent runs for a person (read-only
// briefs, mail filters, approved local mail rules): next run, last result, pause and delete. One view over the
// sources, never a second scheduler or a second list. Only read-only jobs and approved local rules can be on it;
// there is no standing send approval. Own rows only; the household view is counts.
import { expect, test } from "bun:test";
import { SCHEDULABLE_KINDS, canSchedule, householdJobCounts, deleteJob, listScheduledJobs, pauseJob, type JobSource, type SourceRow } from "./scheduledJobsPanel";

const NOW = new Date("2026-12-07T12:00:00Z");

function source(kind: SourceRow["kind"], rows: Array<SourceRow & { owner: string }>): JobSource & { state: Array<SourceRow & { owner: string }> } {
  const state = rows.map((r) => ({ ...r }));
  return {
    kind,
    state,
    list: (personId) => state.filter((r) => r.owner === personId).map(({ owner: _o, ...r }) => r),
    setPaused: (personId, id, paused) => { const r = state.find((x) => x.id === id && x.owner === personId); if (!r) return false; r.paused = paused; return true; },
    remove: (personId, id) => { const i = state.findIndex((x) => x.id === id && x.owner === personId); if (i < 0) return false; state.splice(i, 1); return true; },
    owners: () => [...new Set(state.map((r) => r.owner))],
  };
}
const row = (id: string, kind: SourceRow["kind"], over: Partial<SourceRow> = {}): SourceRow & { owner: string } => ({
  id, kind, title: `t-${id}`, nextRun: null, lastResult: "never", paused: false, owner: "per_a", ...over,
});

test("only read-only jobs and approved local rules can be scheduled; no send, ever", () => {
  expect([...SCHEDULABLE_KINDS].sort()).toEqual(["brief", "local_rule", "mail_trigger"]);
  for (const kind of SCHEDULABLE_KINDS) expect(canSchedule({ kind })).toBe(true);
  expect(canSchedule({ kind: "mail_send" })).toBe(false);
  expect(canSchedule({ kind: "send" })).toBe(false);
  expect(canSchedule({ kind: "brief", sends: true })).toBe(false);
  expect(canSchedule({ kind: "local_rule", approved: false })).toBe(false);
  expect(canSchedule({ kind: "local_rule", approved: true })).toBe(true);
  expect(canSchedule({ kind: "standing_send_approval" })).toBe(false);
});

test("the list merges every source for the person, soonest next run first, jobs with no run last", () => {
  const sources = [
    source("brief", [row("b1", "brief", { nextRun: "2026-12-08T07:00:00Z", lastResult: "ok" })]),
    source("mail_trigger", [row("m1", "mail_trigger", { nextRun: "2026-12-07T12:15:00Z", lastResult: "nothing_new" })]),
    source("local_rule", [row("r1", "local_rule"), row("r2", "local_rule", { owner: "per_b" })]),
  ];
  const rows = listScheduledJobs("per_a", sources, NOW);
  expect(rows.map((r) => r.id)).toEqual(["m1", "b1", "r1"]);
  expect(rows[0]).toMatchObject({ kind: "mail_trigger", lastResult: "nothing_new", paused: false });
  expect(rows.some((r) => r.id === "r2")).toBe(false);
});

test("a paused job shows no next run", () => {
  const rows = listScheduledJobs("per_a", [source("brief", [row("b1", "brief", { nextRun: "2026-12-08T07:00:00Z", paused: true })])], NOW);
  expect(rows[0]).toMatchObject({ paused: true, nextRun: null });
});

test("pause, resume and delete work on the person's own job and refuse someone else's", () => {
  const brief = source("brief", [row("b1", "brief"), row("b2", "brief", { owner: "per_b" })]);
  const sources = [brief];
  expect(pauseJob("per_a", "b1", true, sources)).toEqual({ ok: true });
  expect(brief.state.find((r) => r.id === "b1")!.paused).toBe(true);
  expect(pauseJob("per_a", "b1", false, sources)).toEqual({ ok: true });
  expect(pauseJob("per_a", "b2", true, sources)).toEqual({ ok: false, reason: "not_found" });
  expect(deleteJob("per_a", "b2", sources)).toEqual({ ok: false, reason: "not_found" });
  expect(deleteJob("per_a", "b1", sources)).toEqual({ ok: true });
  expect(brief.state.map((r) => r.id)).toEqual(["b2"]);
});

test("the household view is counts only: no id, title or owner", () => {
  const sources = [source("brief", [row("b1", "brief"), row("b2", "brief", { owner: "per_b" })]), source("local_rule", [row("r1", "local_rule")])];
  const counts = householdJobCounts(sources);
  expect(counts).toEqual({ total: 3, byKind: { brief: 2, mail_trigger: 0, local_rule: 1 }, paused: 0 });
  const text = JSON.stringify(counts);
  for (const s of ["b1", "t-b1", "per_a", "per_b"]) expect(text).not.toContain(s);
});
