// One companion's standing work for one person: the errands, scheduled messages and price watches that companion carries.
// Every source is filtered twice, once by person and once by companion. COMP-04: errands also include the household ones this person may read
// (listVisibleErrands: never another person's private one, a child or guest only the family-marked ones), marked `mine: false`.
import { and, eq, isNull } from "drizzle-orm";
import { db } from "@/db";
import { priceWatches } from "@/db/schema";
import { listVisibleErrands } from "@/lib/errands/errand";
import { listTurnSchedules } from "@/lib/schedules/turnSchedules";

export type StandingWorkRow = { id: string; kind: "errand" | "schedule" | "watch"; title: string; state: string; created_at: string; updated_at: string; mine: boolean; needs_you?: boolean; waiting_reason?: string | null };

// The tab groups rows as the job list does (running, queued, done, failed, cancelled), so each kind's own words map onto those.
const ERRAND_STATE: Record<string, string> = { working: "running", waiting: "running", paused: "queued", done: "done", failed: "failed" };
const WATCH_STATE: Record<string, string> = { confirming: "queued", watching: "running", reached: "done", stuck: "failed" };

export function companionStandingWork(personId: string, companionId: string): StandingWorkRow[] {
  const rows: StandingWorkRow[] = [];

  for (const row of listVisibleErrands(personId)) {
    if (row.companionId !== companionId) continue;
    const asking = row.status === "waiting" && row.personId === personId;
    rows.push({ id: row.id, kind: "errand", title: row.goal, state: ERRAND_STATE[row.status] ?? "cancelled", ...(asking ? { needs_you: true, waiting_reason: row.question } : {}), created_at: row.createdAt, updated_at: row.updatedAt, mine: row.personId === personId });
  }

  for (const view of listTurnSchedules(personId)) {
    if (view.companion_id !== companionId || view.state === "cancelled") continue;
    // The schedule view has no clock stamp, so its next or one-off run dates it.
    const at = view.next_run ?? view.once_at ?? new Date(0).toISOString();
    rows.push({ id: view.id, kind: "schedule", title: view.text, state: view.state === "active" ? "running" : view.state === "paused" ? "queued" : "done", created_at: at, updated_at: at, mine: true });
  }

  for (const row of db.select().from(priceWatches).where(and(eq(priceWatches.personId, personId), eq(priceWatches.companionId, companionId), isNull(priceWatches.deletedAt))).all()) {
    rows.push({ id: row.id, kind: "watch", title: row.label ?? row.url, state: WATCH_STATE[row.status] ?? "cancelled", created_at: row.createdAt, updated_at: row.observations.at(-1)?.at ?? row.createdAt, mine: true });
  }

  return rows;
}