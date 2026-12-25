import { createContext, useContext } from "react";
import type { TrackerTickView } from "@/lib/api";
import { formatDate, formatTime } from "@/lib/format";

/** The newest tick of each cell, by "rowId:columnId". The hub sends the history newest first, so the first one seen for a cell wins. */
export function latestTicks(ticks: unknown): Map<string, TrackerTickView> {
  const out = new Map<string, TrackerTickView>();
  if (!Array.isArray(ticks)) return out;
  for (const tick of ticks as TrackerTickView[]) {
    const key = `${tick.row_id}:${tick.column_id}`;
    if (!out.has(key)) out.set(key, tick);
  }
  return out;
}

/** The page puts its ticks here; a check cell reads its own stamp from it, so the table needs no extra prop. */
export const TickStampsContext = createContext<Map<string, TrackerTickView>>(new Map());

/** "Sage, Tue 9:14" under a check: who made it what it is now, and when. Nothing for a box nobody has ticked since ticks began. */
export function TickStamp({ rowId, columnId }: { rowId: string; columnId: string }) {
  const tick = useContext(TickStampsContext).get(`${rowId}:${columnId}`);
  if (!tick || tick.value !== true) return null;
  const when = `${formatDate(tick.clock.created_at, { weekday: "short" })} ${formatTime(tick.clock.created_at)}`;
  return <span className="block text-supporting text-muted-foreground" data-testid="tick-stamp">{tick.person_name ? `${tick.person_name}, ${when}` : when}</span>;
}
