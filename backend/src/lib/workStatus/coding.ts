// PREP-31: a coding session, read from its own record, transcript and event trail. Tasks are the agent's claim; the results and the headline come only from
// facts the hub observed: a restore point, tests the hub ran, a push, a pull request, an Apply.
import { WorkStatus } from "@maipai/spec/gen/ts/work-status.js";
import { pendingRequestsFor } from "@/lib/codingBridge";
import { childIdsOf } from "@/lib/codingChildLinks";
import { listCodingEvents } from "@/lib/codingEvents";
import { codingSessionRefusal, getCodingSession } from "@/lib/codingSessions";
import { listCodingMessages } from "@/lib/codingTranscript";
import { clipLine } from "@/lib/workStatus/clip";
import { codingWord } from "@/lib/workStatus/codingWords";
import { pageTasks, type TaskRead } from "@/lib/workStatus/page";
import type { PersonRow } from "@/types";

type Result = WorkStatus["results"][number];
const APPROVAL_LINES: Record<string, string> = { command: "Allow a command?", file_write: "Allow a file change?", push: "Allow pushing this branch?" };
/** Open items and this many tool calls since the plan was written mean the plan is behind the work. */
export const STALE_AFTER_CALLS = 12;

export function codingStatus(person: PersonRow, id: string, read?: TaskRead): WorkStatus | null {
  return statusOf(person, id, read);
}

/** One session read with its helpers. Helpers have none of their own (one level), so the recursion ends there. Nothing here is stored: the sums are made at read. */
function statusOf(person: PersonRow, id: string, read: TaskRead | undefined): WorkStatus | null {
  if (codingSessionRefusal(person)) return null;
  const session = getCodingSession(person, id);
  if (!session) return null;
  const ref = { kind: "coding", id };
  const messages = listCodingMessages(person.id, id);
  const parts = messages.flatMap((message) => message.parts.map((part) => ({ part, at: message.created_at })));
  const events = listCodingEvents(person.id, id);
  const lastOf = (kind: string) => events.filter((event) => event.kind === kind).at(-1);

  const helpers = childIdsOf(person.id, id).flatMap((childId) => statusOf(person, childId, undefined) ?? []);

  const approval = (requestId: string, effect: string) => ({ id: requestId, line: APPROVAL_LINES[effect] ?? "Allow what it asks to do?", ref, action: "show" as const });
  const held = pendingRequestsFor(person.id, id);
  const heldIds = new Set(held.map((ask) => ask.request_id));
  const own: WorkStatus["needs_you"] = [
    ...held.map((ask) => approval(ask.request_id, ask.effect)),
    // The transcript's own pending card, which is what the chat and the Code screen draw (a restart dismisses the stale ones).
    ...parts.flatMap(({ part }) => (part.type === "approval" && part.status === "pending" && !heldIds.has(part.request_id) ? [approval(part.request_id, part.effect)] : [])),
    ...parts.flatMap(({ part }) => (part.type === "question" && part.answered === undefined ? [{ id: part.request_id, line: clipLine(part.question, 300) || "A question for you", ref, action: "show" as const }] : [])),
    ...parts.flatMap(({ part }) => (part.type === "review" && part.done !== true ? [{ id: part.request_id, line: clipLine(part.summary, 300) || "A review for you", ref, action: "show" as const }] : [])),
  ];
  // A helper's approval is answered on the parent's own card; its question and review are answered in the helper.
  const needs: WorkStatus["needs_you"] = [...own];
  for (const item of helpers.flatMap((helper) => helper.needs_you)) {
    const held = needs.findIndex((mine) => mine.id === item.id);
    if (held >= 0) needs[held] = { ...needs[held]!, ref: item.ref };
    else needs.push({ ...item, action: "open" });
  }

  const plan = session.plan ?? null;
  const items = plan?.items ?? [];
  const steps = new Map<string, number>();
  for (const { part } of parts) if (part.type === "tool" && part.task_id) steps.set(part.task_id, (steps.get(part.task_id) ?? 0) + 1);
  const tasks: WorkStatus["tasks"] = items.map((item) => ({ id: item.id, text: item.text, state: item.state, steps: steps.get(item.id) ?? 0, helper: item.assignee_session_id ? { kind: "coding", id: item.assignee_session_id } : null, ...(item.about ? { about: item.about } : {}), ...(item.group ? { group: item.group } : {}) }));
  const done = items.filter((item) => item.state === "done").length;
  const stale = !!plan && done < items.length && plan.tool_calls_since_update >= STALE_AFTER_CALLS;

  // The last change the hub saw: a tool part is written again as the turn goes on, so the audit line's time is the one to trust.
  const wroteAt = lastOf("file_write")?.at ?? null;
  const results: Result[] = [];
  const result = (rid: string, label: string, state: Result["state"], at: string | null, extra: Partial<Result> = {}) => results.push({ id: rid, label, state, line: null, at, open: null, thumb: null, ...extra });
  if (wroteAt) {
    const saved = session.checkpoints?.filter((point) => point.at >= wroteAt).at(-1);
    result("saved", "Saved in this session", saved ? "ready" : "pending", saved?.at ?? null);
  }
  const tests = session.tests;
  const oldTests = !!tests && !!wroteAt && (!tests.at || tests.at < wroteAt);
  if (tests) result("tests", tests.exit === 0 ? "Tests passed" : "Tests failed", oldTests ? "stale" : tests.exit === 0 ? "ready" : "failed", tests.at ?? null, { line: oldTests ? "Files changed after these tests ran." : clipLine(tests.summary, 300) || null });
  const pushed = lastOf("push");
  if (pushed) result("pushed", "Pushed", "ready", pushed.at);
  if (session.pull_request) result("pull_request", "Pull request opened", "ready", lastOf("pull_request")?.at ?? null, { open: session.pull_request.url });
  const applied = lastOf("folder_apply");
  if (applied) result("applied", "Put in your folder", "ready", applied.at);

  const claimsDone = items.length > 0 && done === items.length;
  const claimGap = !claimsDone || !tests ? null : oldTests ? "The plan is all done, but the tests ran before the last change." : tests.exit !== 0 ? "The plan is all done, but the last tests failed." : null;

  const newest = messages.filter((message) => message.role !== "system").at(-1);
  const stoppedPart = newest?.parts.find((part) => part.type === "stopped");
  const state = needs.length ? "needs_you" : codingWord(session.state, { stopped: !!stoppedPart, empty: messages.length === 0 });
  const line = needs[0]?.line
    ?? (state === "working" ? items.find((item) => item.state === "running")?.text ?? null
      : state === "problem" ? "The last turn stopped with an error. Send a message to try again."
      : state === "stopped" ? "The last turn was stopped. Send a message to carry on."
      : null);

  const goal = session.goal ?? (session.title ? { text: clipLine(session.title, 120), source: "title" as const } : null);
  const ownProgress = items.length ? { done, total: items.length } : null;
  const planned = [ownProgress, ...helpers.map((helper) => helper.own_progress)].filter((p) => p !== null);
  const progress = planned.length ? planned.reduce((sum, p) => ({ done: sum.done + p.done, total: sum.total + p.total }), { done: 0, total: 0 }) : null;
  return WorkStatus.parse({
    ref,
    goal: goal && messages.length ? { text: goal.text, source: goal.source, ...("about" in goal && goal.about ? { about: goal.about } : {}) } : null,
    state,
    line,
    progress: progress ? { ...progress, stale } : null,
    own_progress: ownProgress,
    needs_you: needs,
    ...pageTasks(tasks, read),
    helpers: helpers.map((helper) => ({ ref: helper.ref, title: clipLine(getCodingSession(person, helper.ref.id)?.title ?? "", 120) || "A helper", state: helper.state, line: helper.line, progress: helper.progress, ...(helper.goal?.about ? { about: helper.goal.about } : {}) })),
    results,
    claim_gap: claimGap,
    provenance: "Read from the coding session",
    hlc: session.hlc,
  });
}
