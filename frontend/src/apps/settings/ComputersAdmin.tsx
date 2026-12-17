// Settings > Computers (owners and admins; PC-GRANTS-01 slice 6): who may reach which computer and at what level, who is running a session there now,
// and the command audit (RULES 6a's exception for coding on another computer). Data: /api/code/computers and the hub's people.
import { isGuestRole } from "@/lib/audience";
import { i18n } from "@lingui/core";
import { useState } from "react";
import { useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "@maipai/ui/src/ui/button";
import { Badge } from "@maipai/ui/src/ui/badge";
import { Checkbox } from "@maipai/ui/src/ui/checkbox";
import { Switch } from "@maipai/ui/src/ui/switch";
import { Label } from "@maipai/ui/src/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@maipai/ui/src/ui/select";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@maipai/ui/src/ui/dialog";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@maipai/ui/src/ui/alert-dialog";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@maipai/ui/src/dashboard/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@maipai/ui/src/dashboard/components/ui/table";
import { Item, ItemActions, ItemContent, ItemDescription, ItemGroup, ItemTitle } from "@maipai/ui/src/dashboard/components/ui/item";
import { AsyncState } from "@maipai/ui/src/primitives/AsyncState";
import { StatusCard } from "@maipai/ui/src/elements/status-card";
import { WHOLE_MACHINE } from "@maipai/home-backend/src/lib/wholeMachine";
import { computersApi, type AdminComputer, type ComputerAccessRow, type ComputerLevel, type ComputerOverview } from "@/apps/code/codeApi";
import { api, isOwnerOrAdminRole, type Roster } from "@/lib/api";
import { errorLine } from "@/lib/hubReachability";
import { formatDateTime } from "@/lib/format";

const LEVELS: ComputerLevel[] = WHOLE_MACHINE ? ["look", "folders", "machine"] : ["look", "folders"];
const offOfMachine = (level: ComputerLevel): ComputerLevel => (level === "machine" && !WHOLE_MACHINE ? "folders" : level);
const heldLine = (): string => i18n._({ id: "Whole machine access is turned off for now.", message: "Whole machine access is turned off for now." });
const levelName = (level: ComputerLevel): string => level === "look" ? i18n._({ id: "Look only", message: "Look only" })
  : level === "folders" ? i18n._({ id: "Chosen folders", message: "Chosen folders" }) : i18n._({ id: "Whole machine", message: "Whole machine" });
const machineSentence = (): string => i18n._({ id: "Whole machine: no sandbox. The agent can read, change and delete anything this account can, and reach the internet. Each command asks first. Stop ends what the agent started, not programs it set to run on their own.", message: "Whole machine: no sandbox. The agent can read, change and delete anything this account can, and reach the internet. Each command asks first. Stop ends what the agent started, not programs it set to run on their own." });
const kindName = (kind: string): string => ({
  grant_changed: i18n._({ id: "Access changed", message: "Access changed" }), started: i18n._({ id: "Started", message: "Started" }),
  asked: i18n._({ id: "Asked to run", message: "Asked to run" }), answered_yes: i18n._({ id: "Allowed", message: "Allowed" }),
  answered_no: i18n._({ id: "Refused", message: "Refused" }), ran: i18n._({ id: "Ran", message: "Ran" }), exit: i18n._({ id: "Finished", message: "Finished" }),
  stopped: i18n._({ id: "Stopped", message: "Stopped" }), revoked: i18n._({ id: "Access removed", message: "Access removed" }),
})[kind] ?? kind;

const describe = (row: ComputerAccessRow): string => (row.level === "machine" && !WHOLE_MACHINE ? i18n._({ id: "Turned off for now, so this gives no access", message: "Turned off for now, so this gives no access" }) : [
  row.level === "machine" ? null : row.folders.join(", "),
  row.approval === "ask_each" ? i18n._({ id: "Asks before each command", message: "Asks before each command" }) : i18n._({ id: "Does not ask", message: "Does not ask" }),
  row.hub_data ? i18n._({ id: "May read Home's data", message: "May read Home's data" }) : null,
].filter(Boolean).join(" · "));

type Editing = { computer: AdminComputer; personId: string; personName: string; row: ComputerAccessRow | undefined };

export function ComputersAdmin({ person }: { person: Roster }) {
  const admin = isOwnerOrAdminRole(person.role);
  const client = useQueryClient();
  const computers = useQuery({ queryKey: ["admin-computers"], queryFn: computersApi.listForAdmin, enabled: admin, retry: false });
  const people = useQuery({ queryKey: ["people"], queryFn: api.people, enabled: admin, retry: false });
  const list = Array.isArray(computers.data) ? computers.data : [];
  const grants = useQueries({ queries: list.map((c) => ({ queryKey: ["admin-computer-access", c.id], queryFn: () => computersApi.access(c.id), retry: false })) });
  const overview = useQuery({ queryKey: ["admin-computers-overview"], queryFn: computersApi.overview, enabled: admin, retry: false, refetchInterval: 10_000, select: (data) => ({ running: data.running ?? [], audit: data.audit ?? [] }) });
  const [editing, setEditing] = useState<Editing | null>(null);
  const [stopping, setStopping] = useState<AdminComputer | null>(null);
  const [error, setError] = useState<string | null>(null);
  if (!admin) return null;

  const refresh = () => client.invalidateQueries({ predicate: (q) => String(q.queryKey[0]).startsWith("admin-computer") });
  const act = (work: Promise<unknown>) => { setError(null); void work.then(refresh).catch((reason: unknown) => setError(errorLine(reason, i18n._({ id: "Home could not do that. Try again.", message: "Home could not do that. Try again." })))); };
  const household = (people.data ?? []).filter((p) => !isGuestRole(p.role) && !p.deleted_at);
  const accessOf = (computerIndex: number, personId: string) => grants[computerIndex]?.data?.filter((r) => r.person_id === personId).at(-1);
  const loading = { data: computers.data && people.data && grants.every((g) => g.data) ? list : undefined, error: computers.isError || people.isError || grants.some((g) => g.isError) };

  return <div className="flex flex-col gap-4">
    {error ? <StatusCard kind="problem" title={i18n._({ id: "That did not work", message: "That did not work" })} line={error} /> : null}
    <Card><CardHeader><CardTitle>{i18n._({ id: "Who can use which computer", message: "Who can use which computer" })}</CardTitle><CardDescription>{i18n._({ id: "No one has access until you give it. A child or teen also needs Coding allowed by an adult.", message: "No one has access until you give it. A child or teen also needs Coding allowed by an adult." })}</CardDescription></CardHeader><CardContent>
      <AsyncState data={loading.data} error={loading.error} isFetching={computers.isFetching} onRetry={() => void refresh()} errorMessage={i18n._({ id: "Could not load the computers.", message: "Could not load the computers." })} loadingLabel={i18n._({ id: "Loading computers", message: "Loading computers" })}>
        {(rows) => rows.length === 0 ? <p className="text-supporting text-muted-foreground">{i18n._({ id: "No computer is paired yet. Pair one in Settings, under Coding, then give access here.", message: "No computer is paired yet. Pair one in Settings, under Coding, then give access here." })}</p> : <div className="flex flex-col gap-3">
          <Table><TableHeader><TableRow><TableHead>{i18n._({ id: "Person", message: "Person" })}</TableHead>{rows.map((c) => <TableHead key={c.id}>{c.name}</TableHead>)}</TableRow></TableHeader><TableBody>
            {household.map((p) => <TableRow key={p.id}><TableCell>{p.display_name}</TableCell>{rows.map((c, index) => {
              const row = accessOf(index, p.id);
              return <TableCell key={c.id}><div className="flex flex-col items-start gap-1">
                {row ? <><Badge variant={row.level === "machine" ? "destructive" : "secondary"}>{levelName(row.level)}</Badge><span className="text-supporting text-muted-foreground">{describe(row)}</span></> : null}
                <Button type="button" variant="outline" size="sm" aria-label={i18n._({ id: "Access for {person} on {computer}", message: "Access for {person} on {computer}", values: { person: p.display_name, computer: c.name } })} onClick={() => setEditing({ computer: c, personId: p.id, personName: p.display_name, row })}>{row ? i18n._({ id: "Change", message: "Change" }) : i18n._({ id: "Give access", message: "Give access" })}</Button>
              </div></TableCell>;
            })}</TableRow>)}
          </TableBody></Table>
          {!WHOLE_MACHINE ? <p className="text-supporting">{heldLine()}</p>
            : rows.some((c) => c.ceiling === "machine") || grants.some((g) => g.data?.some((r) => r.level === "machine")) ? <p className="text-supporting">{machineSentence()}</p> : null}
        </div>}
      </AsyncState>
    </CardContent></Card>

    <Card><CardHeader><CardTitle>{i18n._({ id: "Running now", message: "Running now" })}</CardTitle></CardHeader><CardContent>
      <AsyncState data={computers.data && overview.data ? { list, running: overview.data.running } : undefined} error={computers.isError || overview.isError} isFetching={overview.isFetching} onRetry={() => void overview.refetch()} errorMessage={i18n._({ id: "Could not load what is running.", message: "Could not load what is running." })} loadingLabel={i18n._({ id: "Loading what is running", message: "Loading what is running" })}>
        {({ list: rows, running }) => rows.length === 0 ? <p className="text-supporting text-muted-foreground">{i18n._({ id: "Nothing is running.", message: "Nothing is running." })}</p> : <ItemGroup variant="card" aria-label={i18n._({ id: "Running now", message: "Running now" })}>{rows.map((c) => {
          const here = running.filter((r) => r.computer_id === c.id);
          return <Item key={c.id}>
            <ItemContent><ItemTitle>{c.name}</ItemTitle><ItemDescription>
              {i18n._({ id: "{count, plural, =0 {No session running} one {# session running} other {# sessions running}}", message: "{count, plural, =0 {No session running} one {# session running} other {# sessions running}}", values: { count: here.length } })}
              {here.map((r) => ` · ${r.person}${r.level ? ` (${levelName(r.level)})` : ""}`).join("")}
              {c.online ? "" : ` · ${i18n._({ id: "Not connected", message: "Not connected" })}`}
            </ItemDescription></ItemContent>
            {here.length ? <ItemActions><Button type="button" variant="destructive" aria-label={i18n._({ id: "Stop all on {computer}", message: "Stop all on {computer}", values: { computer: c.name } })} onClick={() => setStopping(c)}>{i18n._({ id: "Stop all", message: "Stop all" })}</Button></ItemActions> : null}
          </Item>;
        })}</ItemGroup>}
      </AsyncState>
    </CardContent></Card>

    <Card><CardHeader><CardTitle>{i18n._({ id: "What was asked and run", message: "What was asked and run" })}</CardTitle><CardDescription>{i18n._({ id: "The last 90 days. People are told on the Code screen that admins can see this.", message: "The last 90 days. People are told on the Code screen that admins can see this." })}</CardDescription></CardHeader><CardContent>
      <AsyncState data={overview.data} error={overview.isError} isFetching={overview.isFetching} onRetry={() => void overview.refetch()} errorMessage={i18n._({ id: "Could not load the history.", message: "Could not load the history." })} loadingLabel={i18n._({ id: "Loading the history", message: "Loading the history" })}>
        {(data: ComputerOverview) => data.audit.length === 0 ? <p className="text-supporting text-muted-foreground">{i18n._({ id: "Nothing yet.", message: "Nothing yet." })}</p> : <Table><TableHeader><TableRow>
          <TableHead>{i18n._({ id: "When", message: "When" })}</TableHead><TableHead>{i18n._({ id: "Person", message: "Person" })}</TableHead><TableHead>{i18n._({ id: "Computer", message: "Computer" })}</TableHead><TableHead>{i18n._({ id: "What", message: "What" })}</TableHead><TableHead>{i18n._({ id: "Command", message: "Command" })}</TableHead>
        </TableRow></TableHeader><TableBody>{data.audit.map((r) => <TableRow key={r.id}>
          <TableCell>{formatDateTime(r.at)}</TableCell><TableCell>{r.person}</TableCell><TableCell>{r.computer}</TableCell>
          <TableCell>{kindName(r.kind)}{r.reported_by_computer ? <span className="text-supporting text-muted-foreground"> {i18n._({ id: "(reported by the computer)", message: "(reported by the computer)" })}</span> : null}</TableCell>
          <TableCell><code className="whitespace-pre-wrap break-all">{r.command ?? ""}</code></TableCell>
        </TableRow>)}</TableBody></Table>}
      </AsyncState>
    </CardContent></Card>

    <Dialog open={editing !== null} onOpenChange={(open) => { if (!open) setEditing(null); }}><DialogContent>
      {editing ? <GrantForm editing={editing} onClose={() => setEditing(null)}
        onSave={(input) => { setEditing(null); act(computersApi.grant(editing.computer.id, input)); }}
        onRemove={(accessId) => { setEditing(null); act(computersApi.revoke(editing.computer.id, accessId)); }} /> : null}
    </DialogContent></Dialog>
    <AlertDialog open={stopping !== null} onOpenChange={(open) => { if (!open) setStopping(null); }}><AlertDialogContent><AlertDialogHeader>
      <AlertDialogTitle>{i18n._({ id: "Stop every session on {computer}?", message: "Stop every session on {computer}?", values: { computer: stopping?.name ?? "" } })}</AlertDialogTitle>
      <AlertDialogDescription>{i18n._({ id: "The agent stops at once for everyone working there. What it already changed stays.", message: "The agent stops at once for everyone working there. What it already changed stays." })}</AlertDialogDescription>
    </AlertDialogHeader><AlertDialogFooter><AlertDialogCancel>{i18n._({ id: "Cancel", message: "Cancel" })}</AlertDialogCancel>
      <AlertDialogAction variant="destructive" onClick={() => { const pending = stopping; setStopping(null); if (pending) act(computersApi.stopAll(pending.id)); }}>{i18n._({ id: "Stop all", message: "Stop all" })}</AlertDialogAction>
    </AlertDialogFooter></AlertDialogContent></AlertDialog>
  </div>;
}

function GrantForm({ editing, onClose, onSave, onRemove }: { editing: Editing; onClose: () => void; onSave: (input: Parameters<typeof computersApi.grant>[1]) => void; onRemove: (accessId: string) => void }) {
  const { computer, row, personId, personName } = editing;
  // The computer's own limit: a level above it is not offered.
  const ceiling = offOfMachine(computer.ceiling);
  const offered = LEVELS.slice(0, LEVELS.indexOf(ceiling) + 1);
  const [level, setLevel] = useState<ComputerLevel>(row && offered.includes(row.level) ? row.level : offered[0]!);
  const [folders, setFolders] = useState<string[]>(row?.folders.filter((f) => computer.folders.includes(f)) ?? []);
  const [ask, setAsk] = useState(row ? row.approval === "ask_each" : true);
  const [hubData, setHubData] = useState(row?.hub_data ?? false);
  const machine = level === "machine";
  return <>
    <DialogHeader><DialogTitle>{i18n._({ id: "{person} on {computer}", message: "{person} on {computer}", values: { person: personName, computer: computer.name } })}</DialogTitle>
      <DialogDescription>{i18n._({ id: "The most this computer allows is set on the computer itself: {level}.", message: "The most this computer allows is set on the computer itself: {level}.", values: { level: levelName(ceiling) } })}</DialogDescription></DialogHeader>
    <div className="flex flex-col gap-3">
      <Select value={level} onValueChange={(value) => setLevel(value as ComputerLevel)}>
        <SelectTrigger aria-label={i18n._({ id: "Level", message: "Level" })}><SelectValue>{levelName(level)}</SelectValue></SelectTrigger>
        <SelectContent>{offered.map((l) => <SelectItem key={l} value={l}>{levelName(l)}</SelectItem>)}</SelectContent>
      </Select>
      {machine ? <p className="text-supporting">{machineSentence()}</p>
        : computer.folders.length === 0 ? <p className="text-supporting text-muted-foreground">{i18n._({ id: "This computer offers no folder yet. Add one in the helper's window on that computer, then connect it.", message: "This computer offers no folder yet. Add one in the helper's window on that computer, then connect it." })}</p>
        : <fieldset className="flex flex-col gap-2"><legend>{i18n._({ id: "Folders", message: "Folders" })}</legend>{computer.folders.map((f) => <div key={f} className="flex items-center gap-2"><Checkbox id={`folder-${f}`} checked={folders.includes(f)} onCheckedChange={(on) => setFolders((now) => on ? [...now, f] : now.filter((n) => n !== f))} /><Label htmlFor={`folder-${f}`}>{f}</Label></div>)}</fieldset>}
      <div className="flex items-center gap-2"><Switch id="computer-ask" checked={machine || ask} disabled={machine} onCheckedChange={(on) => setAsk(on)} /><Label htmlFor="computer-ask">{i18n._({ id: "Ask before each command and file change", message: "Ask before each command and file change" })}</Label></div>
      {computer.hub_host ? <div className="flex items-center gap-2"><Checkbox id="computer-hub-data" checked={hubData} onCheckedChange={(on) => setHubData(on === true)} /><Label htmlFor="computer-hub-data">{i18n._({ id: "Also allow Home's own data on this computer", message: "Also allow Home's own data on this computer" })}</Label></div> : null}
    </div>
    <DialogFooter>
      {row ? <Button type="button" variant="destructive" onClick={() => onRemove(row.id)}>{i18n._({ id: "Remove access", message: "Remove access" })}</Button> : null}
      <Button type="button" variant="outline" onClick={onClose}>{i18n._({ id: "Cancel", message: "Cancel" })}</Button>
      <Button type="button" disabled={!machine && folders.length === 0} onClick={() => onSave({ person_id: personId, level, folders: machine ? [] : folders, approval: machine || ask ? "ask_each" : "no_ask", hub_data: computer.hub_host && hubData })}>{i18n._({ id: "Save", message: "Save" })}</Button>
    </DialogFooter>
  </>;
}
