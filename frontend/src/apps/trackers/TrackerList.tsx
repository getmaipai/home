import { useContext, useState } from "react";
import { i18n } from "@lingui/core";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "react-router-dom";
import { Badge } from "@maipai/ui/src/ui/badge";
import { Button } from "@maipai/ui/src/ui/button";
import { Input } from "@maipai/ui/src/ui/input";
import { StatusCard } from "@maipai/ui/src/elements/status-card";
import { WakeWordPersonContext } from "@/apps/chat/chatThreadContexts";
import { api, type TrackerCreateBody, type TrackerKind } from "@/lib/api";
import { isChildOrGuestRole } from "@/lib/audience";
import { useHubMutation } from "@/lib/useHubMutation";

const KINDS: { kind: TrackerKind; label: () => string }[] = [
  { kind: "text", label: () => i18n._({ id: "Text", message: "Text" }) },
  { kind: "number", label: () => i18n._({ id: "Number", message: "Number" }) },
  { kind: "check", label: () => i18n._({ id: "Check box", message: "Check box" }) },
  { kind: "date", label: () => i18n._({ id: "Date", message: "Date" }) },
  { kind: "person", label: () => i18n._({ id: "Person", message: "Person" }) },
];
const MAX_COLUMNS = 12;
type Draft = { title: string; scope: "household" | "person"; columns: { name: string; kind: TrackerKind }[] };
const blank = (): Draft => ({ title: "", scope: "household", columns: [{ name: "", kind: "text" }] });

/** Make one: a ready-made starter in one tap, or a title and columns. */
function NewTracker({ onMake, busy }: { onMake: (body: TrackerCreateBody) => void; busy: boolean }) {
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState<Draft>(blank);
  const [line, setLine] = useState<string | null>(null);
  const columns = draft.columns;
  const setColumn = (index: number, patch: Partial<Draft["columns"][number]>) => setDraft({ ...draft, columns: columns.map((c, i) => (i === index ? { ...c, ...patch } : c)) });
  const make = () => {
    const named = columns.map((c) => ({ ...c, name: c.name.trim() })).filter((c) => c.name);
    if (!draft.title.trim()) { setLine(i18n._({ id: "Give the tracker a name.", message: "Give the tracker a name." })); return; }
    if (named.length === 0) { setLine(i18n._({ id: "Add at least one column with a name.", message: "Add at least one column with a name." })); return; }
    setLine(null);
    onMake({ title: draft.title.trim(), scope: draft.scope, columns: named });
  };
  return <div className="flex flex-col gap-3 border-b p-4">
    <div className="flex flex-wrap items-center gap-2">
      <Button disabled={busy} onClick={() => onMake({ starter: "chore_chart" })}>{i18n._({ id: "Chore chart", message: "Chore chart" })}</Button>
      <Button disabled={busy} onClick={() => onMake({ starter: "habit_tracker" })}>{i18n._({ id: "Habit tracker", message: "Habit tracker" })}</Button>
      <Button variant="outline" aria-expanded={open} onClick={() => setOpen(!open)}>{i18n._({ id: "Your own columns", message: "Your own columns" })}</Button>
    </div>
    {open ? <div className="flex flex-col gap-3">
      <div className="flex flex-wrap gap-3">
        <div className="flex min-w-0 max-w-full flex-1 basis-56 flex-col gap-1"><label htmlFor="new-tracker-title" className="text-supporting text-muted-foreground">{i18n._({ id: "Tracker name", message: "Tracker name" })}</label><Input id="new-tracker-title" value={draft.title} maxLength={80} onChange={(event) => setDraft({ ...draft, title: event.target.value })} /></div>
        <div className="flex flex-col gap-1"><label htmlFor="new-tracker-scope" className="text-supporting text-muted-foreground">{i18n._({ id: "Who sees it", message: "Who sees it" })}</label>
          <select id="new-tracker-scope" value={draft.scope} className="h-12 rounded-md border border-input bg-transparent px-2 text-body" onChange={(event) => setDraft({ ...draft, scope: event.currentTarget.value === "person" ? "person" : "household" })}>
            <option value="household">{i18n._({ id: "Everyone in the household", message: "Everyone in the household" })}</option>
            <option value="person">{i18n._({ id: "Only me", message: "Only me" })}</option>
          </select></div>
      </div>
      {columns.map((column, index) => <div key={index} className="flex flex-wrap items-end gap-2">
        <div className="flex min-w-0 max-w-full flex-1 basis-48 flex-col gap-1"><label htmlFor={`new-column-${index}`} className="text-supporting text-muted-foreground">{i18n._({ id: "Column {number}", message: "Column {number}", values: { number: index + 1 } })}</label><Input id={`new-column-${index}`} value={column.name} maxLength={40} onChange={(event) => setColumn(index, { name: event.target.value })} /></div>
        <select aria-label={i18n._({ id: "What column {number} holds", message: "What column {number} holds", values: { number: index + 1 } })} value={column.kind} className="h-12 rounded-md border border-input bg-transparent px-2 text-body" onChange={(event) => setColumn(index, { kind: event.currentTarget.value as TrackerKind })}>
          {KINDS.map((k) => <option key={k.kind} value={k.kind}>{k.label()}</option>)}
        </select>
        {columns.length > 1 ? <Button variant="outline" aria-label={i18n._({ id: "Remove column {number}", message: "Remove column {number}", values: { number: index + 1 } })} onClick={() => setDraft({ ...draft, columns: columns.filter((_c, i) => i !== index) })}>{i18n._({ id: "Remove", message: "Remove" })}</Button> : null}
      </div>)}
      {line ? <p role="alert" className="m-0">{line}</p> : null}
      <div className="flex gap-2">
        {columns.length < MAX_COLUMNS ? <Button variant="outline" onClick={() => setDraft({ ...draft, columns: [...columns, { name: "", kind: "text" }] })}>{i18n._({ id: "Add a column", message: "Add a column" })}</Button> : null}
        <Button disabled={busy} onClick={make}>{i18n._({ id: "Make tracker", message: "Make tracker" })}</Button>
      </div>
    </div> : null}
  </div>;
}

/** The trackers this person can see, and a way to make one (anyone but a child or guest). */
export function TrackerList() {
  const person = useContext(WakeWordPersonContext);
  const client = useQueryClient();
  const navigate = useNavigate();
  const query = useQuery({ queryKey: ["trackers"], queryFn: api.trackers });
  // A reply that is not a list (an empty {}) reads as no trackers, never a crash.
  const rows = Array.isArray(query.data) ? query.data : [];
  const make = useHubMutation({ verb: "make the tracker", mutationFn: (body: TrackerCreateBody) => api.createTracker(body), onSuccess: (made) => { void client.invalidateQueries({ queryKey: ["trackers"] }); if (made?.id) navigate(`/trackers/${made.id}`); } });
  const canMake = !!person && !isChildOrGuestRole(person.role);
  return <section className="flex min-h-0 min-w-0 flex-1 flex-col overflow-y-auto">
    <header className="border-b px-4 py-4"><h1 className="m-0 text-title">{i18n._({ id: "Trackers", message: "Trackers" })}</h1></header>
    {canMake ? <NewTracker busy={make.busy} onMake={(body) => void make.run(body)} /> : null}
    <ul className="m-0 list-none p-4">
      {rows.map((row) => <li key={row.id} className="flex flex-wrap items-center justify-between gap-3 border-b py-4">
        <div className="min-w-0"><Link to={`/trackers/${row.id}`} className="text-body">{row.title}</Link>
          <p className="m-0 text-supporting text-muted-foreground">{i18n._({ id: "{count} rows", message: "{count} rows", values: { count: row.row_count } })}</p></div>
        <Badge variant="secondary">{row.scope === "person" ? i18n._({ id: "Only me", message: "Only me" }) : i18n._({ id: "Household", message: "Household" })}</Badge>
      </li>)}
      {query.data && rows.length === 0 ? <li className="py-3 text-muted-foreground">{canMake ? i18n._({ id: "No trackers yet. Start with the chore chart or the habit tracker.", message: "No trackers yet. Start with the chore chart or the habit tracker." }) : i18n._({ id: "No trackers yet.", message: "No trackers yet." })}</li> : null}
    </ul>
    {query.isError ? <StatusCard kind="problem" title={i18n._({ id: "That did not work", message: "That did not work" })} line={i18n._({ id: "Could not load your trackers. Check your connection and try again.", message: "Could not load your trackers. Check your connection and try again." })} action={{ label: i18n._({ id: "Retry", message: "Retry" }), onSelect: () => void query.refetch() }} /> : null}
  </section>;
}
