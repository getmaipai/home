import { i18n } from "@lingui/core";
import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@maipai/ui/src/ui/card";
import { Item, ItemContent, ItemGroup, ItemSeparator, ItemTitle } from "@maipai/ui/src/dashboard/components/ui/item";
import { Switch } from "@maipai/ui/src/ui/switch";
import { StatusCard } from "@maipai/ui/src/elements/status-card";
import { AsyncState } from "@maipai/ui/src/primitives/AsyncState";
import { isOwnerOrAdminRole, request, type Roster } from "@/lib/api";
import { isAdultRole } from "@/lib/audience";
import { errorLine } from "@/lib/hubReachability";

type Worker = "claude-code" | "codex" | "claude-api";
type OutsideRow = { person_id: string; claude_code: boolean; codex: boolean; claude_api: boolean; max_mode: string; max_external_sessions: number | null };
const KEY = ["coding-outside-admin"] as const;
const workers: Array<{ id: Worker; field: "claude_code" | "codex" | "claude_api"; label: string }> = [
  { id: "claude-code", field: "claude_code", label: "Claude Code" },
  { id: "codex", field: "codex", label: "Codex" },
  { id: "claude-api", field: "claude_api", label: "Claude API" },
];
const list = () => request<{ people: OutsideRow[] }>("/api/code/admin/outside").then((result) => result.people);

/** Settings > Coding: owner/admin controls for which outside coding providers each adult may use. */
export function OutsideAgentsSection({ viewer, people }: { viewer: Pick<Roster, "id" | "role">; people: readonly Pick<Roster, "id" | "role" | "display_name">[] }) {
  const allowed = isOwnerOrAdminRole(viewer.role);
  const client = useQueryClient();
  const query = useQuery({ queryKey: KEY, queryFn: list, enabled: allowed, retry: false });
  const [error, setError] = useState<string | null>(null);
  if (!allowed) return null;
  const adults = people.filter((person) => isOwnerOrAdminRole(person.role) || isAdultRole(person.role));
  const byId = new Map(adults.map((person) => [person.id, person]));
  const rows = (query.data ?? []).filter((row) => byId.has(row.person_id));
  const change = async (row: OutsideRow, worker: Worker, on: boolean) => {
    setError(null);
    const workersNow = workers.filter(({ field }) => row[field]).map(({ id }) => id);
    const next = on ? [...workersNow.filter((id) => id !== worker), worker] : workersNow.filter((id) => id !== worker);
    try {
      await request<OutsideRow>(`/api/code/admin/outside/${encodeURIComponent(row.person_id)}`, { method: "PUT", body: JSON.stringify({ workers: next }) });
      // The chat menu holds each provider's last answer, a refusal included: ask again.
      await Promise.all([client.invalidateQueries({ queryKey: KEY }), client.resetQueries({ queryKey: ["code-worker-options"] })]);
    } catch (reason) {
      setError(errorLine(reason, i18n._({ id: "Could not change outside agent access. Check that Home is running and that you are an owner or admin, then try again.", message: "Could not change outside agent access. Check that Home is running and that you are an owner or admin, then try again." })));
    }
  };
  return <section aria-label={i18n._({ id: "Outside agents", message: "Outside agents" })}>
    <Card><CardHeader><CardTitle>{i18n._({ id: "Outside agents", message: "Outside agents" })}</CardTitle><CardDescription>{i18n._({ id: "setting.coding.person.outside_workers.help", message: "Which outside coding agents this person may use. None are on until an admin turns them on. An outside agent sends the person's prompts and workspace text to its provider." })}</CardDescription></CardHeader>
      <CardContent><AsyncState data={query.isSuccess ? rows : undefined} error={query.isError} isFetching={query.isFetching} onRetry={() => void query.refetch()} errorMessage={i18n._({ id: "Could not load outside agents. Check that Home is running and that you are an owner or admin, then reopen this page.", message: "Could not load outside agents. Check that Home is running and that you are an owner or admin, then reopen this page." })} loadingLabel={i18n._({ id: "Loading outside agents", message: "Loading outside agents" })}>
        {(entries) => entries.length === 0 ? <p className="text-supporting text-muted-foreground">{i18n._({ id: "No adults are available for outside agents.", message: "No adults are available for outside agents." })}</p> : <ItemGroup variant="card" aria-label={i18n._({ id: "Outside agent access by adult", message: "Outside agent access by adult" })}>{entries.map((row, index) => {
          const person = byId.get(row.person_id)!;
          return <div key={person.id}><Item size="setting"><ItemContent><ItemTitle>{person.display_name}</ItemTitle><div className="flex flex-wrap gap-4">{workers.map(({ id, field, label }) => <label key={id} className="flex items-center gap-2 text-supporting"><span>{i18n._({ id: `setting.coding.person.outside_workers.option_label.${id}`, message: label })}</span><Switch aria-label={i18n._({ id: "{worker} for {name}", message: "{worker} for {name}", values: { worker: label, name: person.display_name } })} checked={row[field]} onCheckedChange={(on) => void change(row, id, on)} /></label>)}</div></ItemContent></Item>{index < entries.length - 1 ? <ItemSeparator variant="inset" /> : null}</div>;
        })}</ItemGroup>}
      </AsyncState>{error ? <StatusCard kind="problem" title={i18n._({ id: "That did not work", message: "That did not work" })} line={error} /> : null}</CardContent>
    </Card>
  </section>;
}
