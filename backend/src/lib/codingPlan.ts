// PREP-29: the coding session's plan record (spec coding-session.plan). This file is its only writer. A task's state is the
// agent's claim; the hub changes it in one case, when nothing is running any more. Item text is redacted and never logged.
import { statusChanged } from "@/lib/codingStatusSignal";
import { goalAfterNewPlan } from "@/lib/codingGoal";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { codingSessions } from "@/db/schema";
import { redactCredentials } from "@/lib/codingRedact";
import { nextHlc } from "@/lib/hlc";
import { newCodingPlanItemId } from "@/lib/id";

export type CodingPlanRecord = NonNullable<typeof codingSessions.$inferSelect["plan"]>;
export type CodingPlanItem = CodingPlanRecord["items"][number];
export type PlanEntry = { text: string; state: CodingPlanItem["state"]; about?: string; group?: string };

const MAX_ITEMS = 500;
const OVER: ReadonlySet<CodingPlanItem["state"]> = new Set(["done", "failed", "skipped"]);

const planOf = (sessionId: string) => db.select({ plan: codingSessions.plan }).from(codingSessions).where(eq(codingSessions.id, sessionId)).get();

function write(sessionId: string, plan: CodingPlanRecord): void {
  db.update(codingSessions).set({ plan, updatedAt: plan.updated_at, hlc: plan.hlc }).where(eq(codingSessions.id, sessionId)).run();
  statusChanged(sessionId);
}

const plain = (text: string, max: number): string => redactCredentials(text).text.replace(/\s+/g, " ").trim().slice(0, max);

/** Takes the agent's whole list. An item with the same text keeps its id, times and assignee across the rewrite. */
export function acceptPlan(sessionId: string, entries: readonly PlanEntry[], source: CodingPlanRecord["source"]): CodingPlanRecord | null {
  const row = planOf(sessionId);
  if (!row) return null;
  const at = new Date().toISOString();
  const earlier = [...(row.plan?.items ?? [])];
  const items = entries.flatMap(({ text, state, about, group }): CodingPlanItem[] => {
    const clean = plain(text, 120);
    if (!clean) return [];
    const found = earlier.findIndex((item) => item.text === clean);
    const was = found >= 0 ? earlier.splice(found, 1)[0]! : null;
    return [{
      id: was?.id ?? newCodingPlanItemId(), text: clean, state, set_by: "agent",
      ...(about ? { about: plain(about, 200) } : {}),
      ...(group ? { group: plain(group, 80) } : {}),
      started_at: was?.started_at ?? (state === "running" ? at : null),
      ended_at: OVER.has(state) ? (was?.ended_at ?? at) : null,
      assignee_session_id: was?.assignee_session_id ?? null,
    }];
  }).slice(0, MAX_ITEMS);
  const plan: CodingPlanRecord = { rev: (row.plan?.rev ?? 0) + 1, updated_at: at, hlc: nextHlc(), source, tool_calls_since_update: 0, items };
  write(sessionId, plan);
  // PREP-31: a plan that keeps none of the old items is a new piece of work, which may carry a new goal.
  if (row.plan?.items.length && items.length && !items.some((item) => row.plan!.items.some((old) => old.id === item.id))) goalAfterNewPlan(sessionId);
  return plan;
}

/** A task was handed to a helper: it shows the helper's word and stays the parent's task. Its state does not change. */
export function assignPlanItem(sessionId: string, itemId: string, helperSessionId: string): void {
  const plan = planOf(sessionId)?.plan;
  if (!plan?.items.some((item) => item.id === itemId)) return;
  write(sessionId, { ...plan, rev: plan.rev + 1, updated_at: new Date().toISOString(), hlc: nextHlc(), items: plan.items.map((item) => (item.id === itemId ? { ...item, assignee_session_id: helperSessionId } : item)) });
}

/** Turn end, Stop, the watchdog and startup: nothing is running, so an item that says so goes back to pending. */
export function clearRunningPlanItems(sessionId: string): void {
  const plan = planOf(sessionId)?.plan;
  if (!plan?.items.some((item) => item.state === "running")) return;
  write(sessionId, { ...plan, rev: plan.rev + 1, updated_at: new Date().toISOString(), hlc: nextHlc(), items: plan.items.map((item) => (item.state === "running" ? { ...item, state: "pending", set_by: "hub" } : item)) });
}

/** The task a command that starts now belongs to. The local coder's to-do tool never says "running", so there the first
 * open item takes the link; no state is changed. */
export function currentPlanTaskId(sessionId: string): string | null {
  const plan = planOf(sessionId)?.plan;
  if (!plan) return null;
  const running = plan.items.find((item) => item.state === "running");
  return running?.id ?? (plan.source === "todo_tool" ? plan.items.find((item) => item.state === "pending")?.id ?? null : null);
}
