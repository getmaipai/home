// TASK-05: what a person lets a task do without asking. The checklist is shown at hand-off (none ticked), the panel on the task page
// (what is allowed, how much is left, take it back, and what it did with Undo). Both read the closed list from the hub; never-alone
// actions are not on it and the hub refuses them even if asked.
import { i18n } from "@lingui/core";
import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Badge } from "@maipai/ui/src/ui/badge";
import { Button } from "@maipai/ui/src/ui/button";
import { Checkbox } from "@maipai/ui/src/ui/checkbox";
import { Input } from "@maipai/ui/src/ui/input";
import { api, type TaskGrantInput } from "@/lib/api";
import { formatDate } from "@/lib/format";
import { useHubMutation } from "@/lib/useHubMutation";

export type GrantPick = { kinds: string[]; uses: number; days: number };
export const NO_GRANTS: GrantPick = { kinds: [], uses: 5, days: 7 };

/** What the hub is sent for a pick: one grant per ticked kind, all with the same limit and expiry. Nothing ticked sends nothing. */
export function grantsBody(pick: GrantPick): TaskGrantInput[] | undefined {
  return pick.kinds.length === 0 ? undefined : pick.kinds.map((kind) => ({ kind, uses: pick.uses, expires_days: pick.days }));
}

const clamp = (value: string, fallback: number, max: number): number => {
  const n = Math.floor(Number(value));
  return Number.isFinite(n) && n >= 1 ? Math.min(n, max) : fallback;
};

/** The hand-off list: "This may do without asking", every box off to start. */
export function GrantChecklist({ pick, onChange }: { pick: GrantPick; onChange: (next: GrantPick) => void }) {
  const kinds = useQuery({ queryKey: ["task-grant-kinds"], queryFn: api.taskGrantKinds, retry: false });
  // A reply that is not a list (an empty {}) reads as no choices, never a crash.
  const rows = Array.isArray(kinds.data?.kinds) ? kinds.data.kinds : [];
  if (rows.length === 0) return null;
  return <fieldset className="m-0 grid gap-2 border-0 p-0">
    <legend className="mb-1">{i18n._({ id: "This may do without asking", message: "This may do without asking" })}</legend>
    {rows.map((row) => <label key={row.kind} className="flex items-center gap-2">
      <Checkbox checked={pick.kinds.includes(row.kind)} onCheckedChange={(on) => onChange({ ...pick, kinds: on === true ? [...pick.kinds, row.kind] : pick.kinds.filter((kind) => kind !== row.kind) })} />
      {row.label}
    </label>)}
    {pick.kinds.length > 0 ? <div className="flex flex-wrap items-end gap-3">
      <label className="grid gap-1"><span>{i18n._({ id: "Most times it may do this", message: "Most times it may do this" })}</span><Input type="number" min={1} max={50} value={pick.uses} onChange={(event) => onChange({ ...pick, uses: clamp(event.target.value, 5, 50) })} /></label>
      <label className="grid gap-1"><span>{i18n._({ id: "Days until this stops", message: "Days until this stops" })}</span><Input type="number" min={1} max={30} value={pick.days} onChange={(event) => onChange({ ...pick, days: clamp(event.target.value, 7, 30) })} /></label>
    </div> : null}
    <p className="m-0 text-supporting text-muted-foreground">{i18n._({ id: "Buying, moving money, writing to someone new, deleting and acting for someone else always ask you first.", message: "Buying, moving money, writing to someone new, deleting and acting for someone else always ask you first." })}</p>
  </fieldset>;
}

/** On the task page: each grant with what is left and a way to take it back, then what the task did with them. */
export function TaskGrantsList({ taskId }: { taskId: string }) {
  const client = useQueryClient();
  const key = ["task-grants", taskId];
  const query = useQuery({ queryKey: key, queryFn: () => api.taskGrants(taskId), retry: false });
  const [pick, setPick] = useState<GrantPick>(NO_GRANTS);
  const refresh = () => { void client.invalidateQueries({ queryKey: key }); };
  const revoke = useHubMutation({ verb: "take back the permission", mutationFn: (grantId: string) => api.revokeTaskGrant(taskId, grantId), onSuccess: refresh });
  const undo = useHubMutation({ verb: "undo that", mutationFn: (undoId: string) => api.undoToolAction(undoId), onSuccess: refresh });
  const add = useHubMutation({
    verb: "save the permission",
    mutationFn: async () => { for (const kind of pick.kinds) await api.addTaskGrant(taskId, { kind, uses: pick.uses, expires_days: pick.days }); },
    onSuccess: () => { setPick(NO_GRANTS); refresh(); },
  });
  const grants = Array.isArray(query.data?.grants) ? query.data.grants : [];
  const uses = Array.isArray(query.data?.uses) ? query.data.uses : [];
  const live = grants.filter((grant) => grant.state === "live");
  const stateLabel = (state: string) => state === "used_up" ? i18n._({ id: "All used", message: "All used" }) : state === "expired" ? i18n._({ id: "Expired", message: "Expired" }) : i18n._({ id: "Taken back", message: "Taken back" });
  return <section className="grid gap-3 py-2" aria-label={i18n._({ id: "What this task may do without asking", message: "What this task may do without asking" })}>
    <h2 className="m-0 text-supporting">{i18n._({ id: "May do without asking", message: "May do without asking" })}</h2>
    {live.length === 0 ? <p className="m-0 text-supporting text-muted-foreground">{i18n._({ id: "Nothing. It asks you before it changes anything.", message: "Nothing. It asks you before it changes anything." })}</p> : null}
    <ul className="m-0 grid list-none gap-2 p-0">
      {grants.map((grant) => <li key={grant.id} className="flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0">
          <p className="m-0">{grant.label}</p>
          <p className="m-0 text-supporting text-muted-foreground">{grant.state === "live"
            ? i18n._({ id: "{left} of {max} uses left, until {date}", message: "{left} of {max} uses left, until {date}", values: { left: grant.uses_left, max: grant.uses_max, date: formatDate(grant.expires_at, { month: "short", day: "numeric" }) } })
            : stateLabel(grant.state)}</p>
        </div>
        {grant.state === "live"
          ? <Button type="button" variant="outline" disabled={revoke.busy} aria-label={i18n._({ id: "Take back: {what}", message: "Take back: {what}", values: { what: grant.label } })} onClick={() => void revoke.run(grant.id)}>{i18n._({ id: "Take back", message: "Take back" })}</Button>
          : <Badge variant="outline">{stateLabel(grant.state)}</Badge>}
      </li>)}
    </ul>
    <GrantChecklist pick={pick} onChange={setPick} />
    {pick.kinds.length > 0 ? <div><Button type="button" disabled={add.busy} onClick={() => void add.run(undefined)}>{i18n._({ id: "Allow these", message: "Allow these" })}</Button></div> : null}
    {uses.length > 0 ? <>
      <h2 className="m-0 text-supporting">{i18n._({ id: "What it did without asking", message: "What it did without asking" })}</h2>
      <ul className="m-0 grid list-none gap-2 p-0">
        {uses.map((use) => <li key={use.id} className="flex flex-wrap items-center justify-between gap-2">
          <div className="min-w-0"><p className="m-0">{use.summary}</p><p className="m-0 text-supporting text-muted-foreground">{formatDate(use.at, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}</p></div>
          {use.undo_id ? <Button type="button" variant="outline" disabled={undo.busy} aria-label={i18n._({ id: "Undo: {what}", message: "Undo: {what}", values: { what: use.summary } })} onClick={() => void undo.run(use.undo_id!)}>{i18n._({ id: "Undo", message: "Undo" })}</Button> : null}
        </li>)}
      </ul>
    </> : null}
  </section>;
}
