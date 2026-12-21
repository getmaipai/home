// One companion's standing work for one person: the errands, scheduled messages and price watches that companion carries.
// Every source is filtered twice, once by person and once by companion, so a companion never sees another person's rows.
import { and, eq, isNull } from "drizzle-orm";
import { db } from "@/db";
import { priceWatches } from "@/db/schema";
import { listErrands } from "@/lib/errands/errand";
import { listTurnSchedules } from "@/lib/schedules/turnSchedules";

export type StandingWorkRow = { id: string; kind: "errand" | "schedule" | "watch"; title: string; state: string; created_at: string; updated_at: string };

export function companionStandingWork(personId: string, companionId: string): StandingWorkRow[] {
  const rows: StandingWorkRow[] = [];

  for (const row of listErrands(personId)) {
    if (row.companionId !== companionId) continue;
    rows.push({ id: row.id, kind: "errand", title: row.goal, state: row.status, created_at: row.createdAt, updated_at: row.updatedAt });
  }

  for (const view of listTurnSchedules(personId)) {
    if (view.companion_id !== companionId || view.state === "cancelled") continue;
    // The schedule view has no clock stamp, so its next or one-off run dates it.
    const at = view.next_run ?? view.once_at ?? new Date(0).toISOString();
    rows.push({ id: view.id, kind: "schedule", title: view.text, state: view.state, created_at: at, updated_at: at });
  }

  for (const row of db.select().from(priceWatches).where(and(eq(priceWatches.personId, personId), eq(priceWatches.companionId, companionId), isNull(priceWatches.deletedAt))).all()) {
    rows.push({ id: row.id, kind: "watch", title: row.label ?? row.url, state: row.status, created_at: row.createdAt, updated_at: row.createdAt });
  }

  return rows;
}