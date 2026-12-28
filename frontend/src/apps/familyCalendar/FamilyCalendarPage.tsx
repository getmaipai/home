import { useState } from "react";
import { i18n } from "@lingui/core";
import { useQuery } from "@tanstack/react-query";
import { Link, useNavigate } from "react-router-dom";
import { Badge } from "@maipai/ui/src/ui/badge";
import { Button } from "@maipai/ui/src/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@maipai/ui/src/dashboard/components/ui/card";
import { StatusCard } from "@maipai/ui/src/elements/status-card";
import { EmptyState } from "@maipai/ui/src/primitives/EmptyState";
import { Page } from "@maipai/ui/src/primitives/Page";
import { PageSkeleton } from "@maipai/ui/src/primitives/PageSkeleton";
import { api, type FamilyFreeSlot, type Roster } from "@/lib/api";
import { formatDate, formatList, formatTime } from "@/lib/format";
import { errorLine } from "@/lib/hubReachability";
import { useFamilyCalendarAccess } from "./useFamilyCalendarAccess";

/** FAMILY-CAL-01: when family members who share are free. Times only, never event details. */
const SWITCH_PATH = "/settings/account/calendar";
const DAYS_SHOWN = 7;
/** The last window still ends inside the hub's 90 days ahead. */
const LAST_OFFSET = 84;

function dayKey(offset: number): string {
  const d = new Date();
  d.setDate(d.getDate() + offset);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

const names = (people: Array<{ name: string }>) => formatList(people.map((p) => p.name));
const dayTitle = (date: string) => formatDate(new Date(`${date}T12:00`), { weekday: "long", month: "short", day: "numeric" });
const timeText = (at: string) => formatTime(new Date(at));

function Slots({ free }: { free: FamilyFreeSlot[] }) {
  if (free.length === 0) return <span className="text-muted-foreground">{i18n._({ id: "No free time", message: "No free time" })}</span>;
  return <>{free.map((slot) => <Badge key={slot.start} variant="secondary">{i18n._({ id: "{start} to {end}", message: "{start} to {end}", values: { start: timeText(slot.start), end: timeText(slot.end) } })}</Badge>)}</>;
}

function Row({ name, children }: { name: string; children: React.ReactNode }) {
  return (
    <li className="flex flex-wrap items-center gap-2 py-1">
      <span className="w-28 shrink-0 truncate font-medium">{name}</span>
      {children}
    </li>
  );
}

export function FamilyCalendarPage({ person }: { person: Roster }) {
  const access = useFamilyCalendarAccess(person);
  const navigate = useNavigate();
  const [offset, setOffset] = useState(0);
  const from = dayKey(offset);
  const to = dayKey(offset + DAYS_SHOWN - 1);
  const query = useQuery({ queryKey: ["family-calendar", person.id, from], queryFn: () => api.familyCalendarFree(from, to), enabled: access === true, retry: false });
  const title = i18n._({ id: "Family calendar", message: "Family calendar" });
  // No entry leads here for anyone else, and a typed address says nothing about why (C10).
  if (access === false) return <Page title={title} hideTitle><EmptyState icon="calendar" text={i18n._({ id: "There is nothing here.", message: "There is nothing here." })} /></Page>;

  const members = query.data?.members ?? [];
  const unchecked = members.filter((m) => m.status === "unknown");
  const readable = members.filter((m) => m.status === "ok");
  const basedOn = query.data?.everyone.basedOn ?? [];
  return (
    <Page title={title} hideTitle>
      <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto p-4">
        <p className="m-0 text-muted-foreground">
          {i18n._({ id: "Free times from 8 AM to 8 PM. Main calendar only for Google and Outlook.", message: "Free times from 8 AM to 8 PM. Main calendar only for Google and Outlook." })}{" "}
          <Link className="underline" to={SWITCH_PATH}>{i18n._({ id: "Your sharing switch", message: "Your sharing switch" })}</Link>
        </p>
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" disabled={offset === 0} onClick={() => setOffset((n) => Math.max(0, n - DAYS_SHOWN))}>{i18n._({ id: "Earlier", message: "Earlier" })}</Button>
          <Button variant="outline" disabled={offset >= LAST_OFFSET} onClick={() => setOffset((n) => Math.min(LAST_OFFSET, n + DAYS_SHOWN))}>{i18n._({ id: "Later", message: "Later" })}</Button>
        </div>
        {query.isError ? <StatusCard kind="problem" title={i18n._({ id: "That did not work", message: "That did not work" })} line={errorLine(query.error)} action={{ label: i18n._({ id: "Retry", message: "Retry" }), onSelect: () => void query.refetch() }} /> : null}
        {!query.data && !query.isError ? <PageSkeleton /> : null}
        {query.data && members.length === 0 ? <EmptyState icon="calendar" text={i18n._({ id: "Nobody is sharing their busy times yet.", message: "Nobody is sharing their busy times yet." })} actionLabel={i18n._({ id: "Share mine", message: "Share mine" })} onAction={() => navigate(SWITCH_PATH)} /> : null}
        {unchecked.length > 0 ? <p className="m-0" role="status">{i18n._({ id: "Could not check: {names}", message: "Could not check: {names}", values: { names: names(unchecked) } })}</p> : null}
        {readable.length > 0 ? Array.from({ length: DAYS_SHOWN }, (_, n) => dayKey(offset + n)).map((date) => (
          <Card key={date} size="sm">
            <CardHeader><CardTitle>{dayTitle(date)}</CardTitle></CardHeader>
            <CardContent>
              <ul className="m-0 list-none p-0">
                <Row name={i18n._({ id: "Everyone free", message: "Everyone free" })}>
                  {basedOn.length < 2
                    ? <span className="text-muted-foreground">{i18n._({ id: "Needs two calendars that can be checked", message: "Needs two calendars that can be checked" })}</span>
                    : <><Slots free={query.data!.everyone.free.filter((slot) => slot.start.startsWith(date))} /><span className="text-muted-foreground">{i18n._({ id: "Based on: {names}", message: "Based on: {names}", values: { names: names(basedOn) } })}</span></>}
                </Row>
                {readable.map((member) => (
                  <Row key={member.personId} name={member.name}><Slots free={member.days.find((day) => day.date === date)?.free ?? []} /></Row>
                ))}
              </ul>
            </CardContent>
          </Card>
        )) : null}
      </div>
    </Page>
  );
}
