import { useState } from "react";
import { i18n } from "@lingui/core";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "react-router-dom";
import { Badge } from "@maipai/ui/src/ui/badge";
import { Button } from "@maipai/ui/src/ui/button";
import { Input } from "@maipai/ui/src/ui/input";
import { StatusCard } from "@maipai/ui/src/elements/status-card";
import { api } from "@/lib/api";
import { notify } from "@/lib/notify";
import { useHubMutation } from "@/lib/useHubMutation";
import { TickStampsContext, latestTicks } from "./TickStamp";
import { TrackerTable } from "./TrackerTable";
import type { CellValue } from "./TrackerCells";

/** The tracker's name and a delete with one more look first. Only for someone who may edit it. */
function TrackerSettings({ id, title, repeat, onDone }: { id: string; title: string; repeat: "daily" | "weekly" | null; onDone: () => void }) {
  const again = useHubMutation({ verb: "change when the boxes start again", mutationFn: (next: "daily" | "weekly" | null) => api.setTrackerRepeat(id, next), onSuccess: onDone });
  const navigate = useNavigate();
  const [name, setName] = useState(title);
  const [sure, setSure] = useState(false);
  const rename = useHubMutation({ verb: "rename the tracker", mutationFn: (next: string) => api.renameTracker(id, next), onSuccess: onDone });
  const remove = useHubMutation({ verb: "delete the tracker", mutationFn: () => api.deleteTracker(id), onSuccess: () => { notify.success(i18n._({ id: "Tracker deleted.", message: "Tracker deleted." })); navigate("/trackers"); } });
  return <div className="flex flex-wrap items-end gap-3 border-t p-4">
    <div className="flex min-w-0 max-w-full flex-1 basis-56 flex-col gap-1">
      <label htmlFor="tracker-name" className="text-supporting text-muted-foreground">{i18n._({ id: "Tracker name", message: "Tracker name" })}</label>
      <Input id="tracker-name" value={name} maxLength={80} onChange={(event) => setName(event.target.value)} />
    </div>
    <Button variant="outline" disabled={rename.busy || !name.trim() || name.trim() === title} onClick={() => void rename.run(name.trim())}>{i18n._({ id: "Save name", message: "Save name" })}</Button>
    <div className="flex flex-col gap-1">
      <label htmlFor="tracker-repeat" className="text-supporting text-muted-foreground">{i18n._({ id: "Check boxes start again", message: "Check boxes start again" })}</label>
      <select id="tracker-repeat" value={repeat ?? ""} disabled={again.busy} className="h-12 rounded-md border border-input bg-transparent px-2 text-body" onChange={(event) => void again.run(event.currentTarget.value === "daily" ? "daily" : event.currentTarget.value === "weekly" ? "weekly" : null)}>
        <option value="">{i18n._({ id: "Never", message: "Never" })}</option>
        <option value="daily">{i18n._({ id: "Every day", message: "Every day" })}</option>
        <option value="weekly">{i18n._({ id: "Every week", message: "Every week" })}</option>
      </select>
    </div>
    {sure
      ? <><span>{i18n._({ id: "Delete this tracker and all its rows?", message: "Delete this tracker and all its rows?" })}</span><Button disabled={remove.busy} onClick={() => void remove.run()}>{i18n._({ id: "Yes, delete it", message: "Yes, delete it" })}</Button><Button variant="outline" onClick={() => setSure(false)}>{i18n._({ id: "Keep it", message: "Keep it" })}</Button></>
      : <Button variant="outline" onClick={() => setSure(true)}>{i18n._({ id: "Delete tracker", message: "Delete tracker" })}</Button>}
  </div>;
}

/** One tracker: its editable table, a person filter, add row, delete with Undo, and a CSV download. */
export function TrackerPage({ id }: { id: string }) {
  const client = useQueryClient();
  const [who, setWho] = useState("");
  const detail = useQuery({ queryKey: ["tracker", id], queryFn: () => api.tracker(id) });
  const ticks = useQuery({ queryKey: ["tracker-ticks", id], queryFn: () => api.trackerTicks(id) });
  const roster = useQuery({ queryKey: ["people"], queryFn: () => api.people() });
  const people = Array.isArray(roster.data) ? roster.data : [];
  const refresh = () => { void client.invalidateQueries({ queryKey: ["tracker", id] }); void client.invalidateQueries({ queryKey: ["tracker-ticks", id] }); void client.invalidateQueries({ queryKey: ["trackers"] }); };
  const save = useHubMutation({ verb: "save that cell", mutationFn: (v: { rowId: string; columnId: string; value: CellValue }) => api.setTrackerCells(id, v.rowId, { [v.columnId]: v.value }), onSettled: refresh });
  const add = useHubMutation({ verb: "add the row", mutationFn: () => api.addTrackerRow(id), onSuccess: refresh });
  const undo = useHubMutation({ verb: "bring the row back", mutationFn: (rowId: string) => api.restoreTrackerRow(id, rowId), onSuccess: refresh });
  const remove = useHubMutation({
    verb: "delete the row", mutationFn: (rowId: string) => api.deleteTrackerRow(id, rowId),
    onSuccess: (_done, rowId) => { refresh(); notify.info(i18n._({ id: "Row deleted.", message: "Row deleted." }), { action: { label: i18n._({ id: "Undo", message: "Undo" }), onClick: () => void undo.run(rowId) } }); },
  });
  // A reply that is not a tracker (an empty {}) reads as one that could not be loaded, never a crash.
  const tracker = detail.data && Array.isArray(detail.data.columns) && Array.isArray(detail.data.rows) ? detail.data : null;
  const hasPeople = !!tracker?.columns.some((column) => column.kind === "person");
  return <section className="flex min-h-0 min-w-0 flex-1 flex-col overflow-y-auto pb-[calc(var(--phone-nav-offset)+3rem)]">
    <header className="flex flex-wrap items-center justify-between gap-3 border-b px-4 py-4">
      <div className="flex min-w-0 flex-col gap-1">
        <Link to="/trackers" className="text-supporting text-muted-foreground">{i18n._({ id: "All trackers", message: "All trackers" })}</Link>
        <h1 className="m-0 text-title">{tracker?.title ?? i18n._({ id: "Tracker", message: "Tracker" })}</h1>
      </div>
      {tracker ? <div className="flex flex-wrap items-center gap-2">
        <Badge variant="secondary">{tracker.scope === "person" ? i18n._({ id: "Only me", message: "Only me" }) : i18n._({ id: "Household", message: "Household" })}</Badge>
        {hasPeople ? <select aria-label={i18n._({ id: "Show", message: "Show" })} value={who} className="h-12 rounded-md border border-input bg-transparent px-2 text-body" onChange={(event) => setWho(event.currentTarget.value)}>
          <option value="">{i18n._({ id: "Everyone", message: "Everyone" })}</option>
          {people.map((person) => <option key={person.id} value={person.id}>{person.display_name}</option>)}
        </select> : null}
        <Button asChild variant="outline"><a href={`/api/trackers/${encodeURIComponent(id)}/export.csv`} download>{i18n._({ id: "Export CSV", message: "Export CSV" })}</a></Button>
        {tracker.can_edit ? <Button disabled={add.busy} onClick={() => void add.run()}>{i18n._({ id: "Add row", message: "Add row" })}</Button> : null}
      </div> : null}
    </header>
    {tracker ? <>
      {!tracker.can_edit ? <p className="m-0 px-4 pt-3 text-supporting text-muted-foreground">{i18n._({ id: "You can look at this tracker and check things off.", message: "You can look at this tracker and check things off." })}</p> : null}
      <TickStampsContext.Provider value={latestTicks(ticks.data)}>
        <TrackerTable tracker={tracker} people={people} who={who} busy={remove.busy} onSave={(rowId, columnId, value) => void save.run({ rowId, columnId, value })} onDelete={(rowId) => void remove.run(rowId)} />
      </TickStampsContext.Provider>
      {tracker.can_edit ? <TrackerSettings key={tracker.title} id={id} title={tracker.title} repeat={tracker.repeat ?? null} onDone={refresh} /> : null}
    </> : detail.isLoading ? null : <StatusCard kind="problem" title={i18n._({ id: "That did not work", message: "That did not work" })} line={i18n._({ id: "Could not open this tracker. It may have been deleted. Go back to your trackers and try again.", message: "Could not open this tracker. It may have been deleted. Go back to your trackers and try again." })} action={{ label: i18n._({ id: "Retry", message: "Retry" }), onSelect: () => void detail.refetch() }} />}
  </section>;
}
