// CAL-SCREEN-01: the signed-in person's own linked calendar, as a list by day. Read only; changes are made in chat.
import { useState } from "react";
import { Link } from "react-router-dom";
import { i18n } from "@lingui/core";
import { useQuery } from "@tanstack/react-query";
import { Button } from "@maipai/ui/src/ui/button";
import { StatusCard } from "@maipai/ui/src/elements/status-card";
import { api, ApiError, type CalendarScreenEvent } from "@/lib/api";
import { formatDate } from "@/lib/format";

const SPAN = 14;
const isoDay = (date: Date): string => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
// A date-only value is a local day, not UTC midnight.
const asDate = (value: string): Date => new Date(value.length === 10 ? `${value}T00:00:00` : value);
const shift = (day: Date, days: number): Date => { const next = new Date(day); next.setDate(next.getDate() + days); return next; };

/** Events by local day, in order. An event already running on the first day is listed under the first day. */
export function byDay(events: CalendarScreenEvent[], first: string): [string, CalendarScreenEvent[]][] {
  const days = new Map<string, CalendarScreenEvent[]>();
  for (const event of [...events].sort((a, b) => asDate(a.start).getTime() - asDate(b.start).getTime())) {
    const day = isoDay(asDate(event.start));
    const key = day < first ? first : day;
    days.set(key, [...(days.get(key) ?? []), event]);
  }
  return [...days.entries()];
}

function timeLine(event: CalendarScreenEvent): string {
  if (event.all_day) return i18n._({ id: "All day", message: "All day" });
  const at = (value: string) => formatDate(value, { hour: "numeric", minute: "2-digit" });
  return `${at(event.start)} - ${at(event.end)}`;
}

export function CalendarPage() {
  const [page, setPage] = useState(0);
  const from = isoDay(shift(new Date(), page * SPAN));
  const query = useQuery({ queryKey: ["calendar-events", from], queryFn: () => api.calendarEvents(from, SPAN), retry: false });
  const refused = query.error instanceof ApiError && query.error.status === 403;
  const data = query.data;
  const range = `${formatDate(asDate(from), { month: "short", day: "numeric" })} - ${formatDate(shift(asDate(from), SPAN - 1), { month: "short", day: "numeric" })}`;
  return <section className="flex min-h-0 min-w-0 flex-1 flex-col overflow-y-auto">
    <header className="flex flex-wrap items-center justify-between gap-3 border-b px-4 py-4">
      <h1 className="m-0 text-title">{i18n._({ id: "Calendar", message: "Calendar" })}</h1>
      {data?.connected ? <div className="flex items-center gap-2">
        <Button variant="outline" onClick={() => setPage(page - 1)}>{i18n._({ id: "Earlier", message: "Earlier" })}</Button>
        <span className="text-supporting text-muted-foreground">{range}</span>
        <Button variant="outline" onClick={() => setPage(page + 1)}>{i18n._({ id: "Later", message: "Later" })}</Button>
      </div> : null}
    </header>
    {query.isPending ? <p className="m-0 p-4 text-muted-foreground" role="status">{i18n._({ id: "Loading your calendar.", message: "Loading your calendar." })}</p> : null}
    {refused ? <p className="m-0 p-4">{i18n._({ id: "The calendar is not turned on for you. An admin can change that in Settings.", message: "The calendar is not turned on for you. An admin can change that in Settings." })}</p> : null}
    {query.isError && !refused ? <div className="p-4"><StatusCard kind="problem" title={i18n._({ id: "That did not work", message: "That did not work" })} line={i18n._({ id: "Could not read your calendar. Check the connection in Settings, then try again.", message: "Could not read your calendar. Check the connection in Settings, then try again." })} action={{ label: i18n._({ id: "Retry", message: "Retry" }), onSelect: () => void query.refetch() }} /></div> : null}
    {data?.reconnect ? <div className="flex flex-col items-start gap-3 p-4"><p className="m-0">{i18n._({ id: "Your calendar needs you to sign in again. Reconnect it in Settings.", message: "Your calendar needs you to sign in again. Reconnect it in Settings." })}</p><Button asChild variant="outline"><Link to="/settings">{i18n._({ id: "Open Settings", message: "Open Settings" })}</Link></Button></div> : null}
    {data && !data.connected && !data.reconnect ? <div className="flex flex-col items-start gap-3 p-4"><p className="m-0">{i18n._({ id: "No calendar is linked to you yet. Link one to see your events here.", message: "No calendar is linked to you yet. Link one to see your events here." })}</p><Button asChild variant="outline"><Link to="/settings">{i18n._({ id: "Open Settings", message: "Open Settings" })}</Link></Button></div> : null}
    {data?.connected && data.events.length === 0 ? <p className="m-0 p-4 text-muted-foreground">{i18n._({ id: "Nothing scheduled in these two weeks.", message: "Nothing scheduled in these two weeks." })}</p> : null}
    {data?.connected ? <div className="p-4">{byDay(data.events, from).map(([day, events]) => <div key={day}>
      <h2 className="m-0 pt-4 text-supporting text-muted-foreground">{formatDate(asDate(day), { weekday: "long", month: "long", day: "numeric" })}</h2>
      <ul className="m-0 list-none p-0">{events.map((event, index) => <li key={`${event.start}-${index}`} className="border-b py-3">
        <p className="m-0">{event.title}</p>
        <p className="m-0 text-supporting text-muted-foreground">{[timeLine(event), event.location, event.calendar].filter(Boolean).join(" · ")}</p>
      </li>)}</ul>
    </div>)}
      {data.more ? <p className="m-0 pt-3 text-supporting text-muted-foreground">{i18n._({ id: "Only the first events of these two weeks are shown.", message: "Only the first events of these two weeks are shown." })}</p> : null}
    </div> : null}
  </section>;
}
