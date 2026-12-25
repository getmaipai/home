import { i18n } from "@lingui/core";
import { useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { StatusCard } from "@maipai/ui/src/elements/status-card";
import { AsyncState } from "@maipai/ui/src/primitives/AsyncState";
import { getIcon } from "@maipai/ui/src/icons";
import { DataTable, type DataTableColumn } from "@maipai/ui/src/elements/data-table";
import { Button } from "@maipai/ui/src/ui/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@maipai/ui/src/ui/collapsible";
import { Card, CardContent, CardHeader, CardTitle } from "@maipai/ui/src/dashboard/components/ui/card";
import { api, isOwnerOrAdminRole, type EnginesOverview, type StackRoleInfo, type StackEngineInfo, type Roster } from "@/lib/api";
import { useDataTableControls } from "@/shell/pages/useDataTableControls";
import { useMutation } from "@tanstack/react-query";
import { errorLine } from "@/lib/hubReachability";
import { engineGroups, enginePlainName } from "@/shell/pages/enginesView";

/** /engines: SHELL-06's own row - `GET /api/engines` and
 * `GET /api/engines/health`, through the kit DataTable and its slots. */
export const EnginesIcon = getIcon("cpu");
const RolesIcon = getIcon("server");

const roleStateLabel = (state: StackRoleInfo["state"]["state"]): string => ({
  notInstalled: i18n._({ id: "Not installed", message: "Not installed" }),
  installed: i18n._({ id: "Installed", message: "Installed" }),
  loaded: i18n._({ id: "Loaded", message: "Loaded" }),
  ready: i18n._({ id: "Ready", message: "Ready" }),
  offline: i18n._({ id: "Offline", message: "Offline" }),
})[state];

interface RoleRow extends Record<string, unknown> {
  role: string;
  status: string;
  model: string;
  address: string;
}

const ROLE_COLUMNS = (): readonly DataTableColumn<RoleRow>[] => [
  { id: "role", header: i18n._({ id: "Role", message: "Role" }) },
  { id: "status", header: i18n._({ id: "Status", message: "Status" }), minWidth: 128 },
  { id: "model", header: i18n._({ id: "Model", message: "Model" }), minWidth: 200 },
  { id: "address", header: i18n._({ id: "Address", message: "Address" }), minWidth: 240 },
];

function toRoleRow(role: StackRoleInfo): RoleRow {
  return {
    role: role.label,
    status: roleStateLabel(role.state.state),
    model: role.model?.id ?? "-",
    address: role.endpoints.join(", ") || "-",
  };
}

type EngineWord = "running" | "stopped" | "notInstalled" | "needsRestart";
/** The one word an engine card leads with, and the one next step it offers (none while it is running and current). */
function engineWord(engine: StackEngineInfo): EngineWord {
  if (!engine.installed) return "notInstalled";
  if (engine.needsRestart) return "needsRestart";
  return engine.running === null ? "stopped" : "running";
}
const engineWordLabel = (word: EngineWord): string => ({
  running: i18n._({ id: "Running", message: "Running" }), stopped: i18n._({ id: "Stopped", message: "Stopped" }),
  notInstalled: i18n._({ id: "Not installed", message: "Not installed" }), needsRestart: i18n._({ id: "Needs restart", message: "Needs restart" }),
})[word];
/** "Newer release {newest} found" when the Stack knows of one, else the version in use. */
function engineLine(engine: StackEngineInfo): string | undefined {
  const newest = engine.update?.newest ?? (engine.installed && engine.state !== "current" && engine.newestTag && engine.newestTag !== engine.currentTag ? engine.newestTag : null);
  if (newest) return i18n._({ id: "Newer release {newest} found", message: "Newer release {newest} found", values: { newest } });
  return engine.currentTag ? i18n._({ id: "Version {tag}", message: "Version {tag}", values: { tag: engine.currentTag } }) : undefined;
}
const sentence = (words: string): string => words.trim().replace(/[.\s]+$/, "");

/** ENGINES-AI-01: the engines console (installed engines, the connection check, and the roles' API addresses behind a developer fold), drawn inside Home
 * settings > Engines and AI as that section's trail view (`home.engine_admin`). It is no longer a page of its own:
 * /engines redirects to that section, so the person never leaves the settings shell. The "Where the engine runs"
 * keys are the section's own card above it. */
export function EnginesConsole({ person }: { person: Roster }) {
  const canManage = isOwnerOrAdminRole(person.role);
  const overviewQuery = useQuery<EnginesOverview>({ queryKey: ["engines"], queryFn: () => api.engines(), enabled: canManage });
    const queryClient = useQueryClient();
  const [problem, setProblem] = useState("");
  const [busyNames, setBusyNames] = useState<ReadonlySet<string>>(new Set());
  const doctor = useMutation({ mutationFn: api.engineConnectionCheck });
  // OPS-09: the load-time proof that the engine returns valid structured output, and who holds its port, on demand.
  const readiness = useMutation({ mutationFn: api.runStackReadinessCheck });
  // Tolerant of an answer with no lists: this console now draws inside the settings page, which must open whatever
  // the engines routes answer (an unconfigured Stack, or an answer that has none of these fields).
  const roles = useMemo(() => overviewQuery.data?.roles?.map(toRoleRow) ?? [], [overviewQuery.data]);
  const rolesTable = useDataTableControls(roles, ROLE_COLUMNS());

  async function runAction(name: string, action: "start" | "stop" | "restart" | "install") {
    if (busyNames.has(name)) return;
    setBusyNames((previous) => new Set(previous).add(name));
    setProblem("");
    try {
      await api.engineAction(name, action);
      await queryClient.invalidateQueries({ queryKey: ["engines"] });
    } catch (error) {
      setProblem(errorLine(error, i18n._({ id: "That didn't work. Try again.", message: "That didn't work. Try again." })));
    } finally {
      setBusyNames((previous) => {
        const next = new Set(previous);
        next.delete(name);
        return next;
      });
    }
  }

  const error = overviewQuery.isError;
  const data = overviewQuery.data ? { overview: overviewQuery.data } : undefined;
  const firstError = overviewQuery.error;

  return (
    <>
      {problem ? <StatusCard kind="problem" title={i18n._({ id: "That did not work", message: "That did not work" })} line={problem} /> : null}
      {!canManage ? (
        <Card>
          <CardContent>
            <p className="text-sm text-muted-foreground">{i18n._({ id: "Only an owner or admin can manage engines.", message: "Only an owner or admin can manage engines." })}</p>
          </CardContent>
        </Card>
      ) : <>
      <div className="flex gap-2">
        <Button type="button" variant="outline" disabled={doctor.isPending} onClick={() => doctor.mutate()}>
          {doctor.isPending ? i18n._({ id: "Checking connection…", message: "Checking connection…" }) : i18n._({ id: "Check the connection", message: "Check the connection" })}
        </Button>
        <Button type="button" variant="outline" disabled={readiness.isPending} onClick={() => readiness.mutate()}>
          {readiness.isPending ? i18n._({ id: "Checking the engine…", message: "Checking the engine…" }) : i18n._({ id: "Check the engine is ready", message: "Check the engine is ready" })}
        </Button>
      </div>
      {readiness.data && (
        <div className="flex flex-col gap-3">
          {!readiness.data.ok
            ? <StatusCard kind="problem" stateWord={i18n._({ id: "Did not work", message: "Did not work" })} title={i18n._({ id: "The engine is not ready", message: "The engine is not ready" })} line={readiness.data.reason ?? undefined} />
            : readiness.data.structured_output === "ready"
              ? <StatusCard kind="done" title={i18n._({ id: "The engine answered a structured request correctly.", message: "The engine answered a structured request correctly." })} />
              : <StatusCard kind="problem" stateWord={readiness.data.structured_output === "unproven" ? i18n._({ id: "Not proven yet", message: "Not proven yet" }) : i18n._({ id: "Did not work", message: "Did not work" })} title={i18n._({ id: "Structured answers", message: "Structured answers" })} line={readiness.data.structured_reason ?? undefined} />}
          {readiness.data.port_notes.map((note) => <StatusCard key={note} kind="problem" title={i18n._({ id: "Engine port", message: "Engine port" })} line={note} />)}
        </div>
      )}
      {readiness.isError && <StatusCard kind="problem" title={i18n._({ id: "That did not work", message: "That did not work" })} line={errorLine(readiness.error, i18n._({ id: "Could not check the engine.", message: "Could not check the engine." }))} action={{ label: i18n._({ id: "Try again", message: "Try again" }), onSelect: () => readiness.mutate() }} />}
      {doctor.data && (
        <div className="flex flex-col gap-3">
          {doctor.data.hops.map((hop) => hop.pass
            ? <StatusCard key={hop.id} kind="done" title={i18n._({ id: "Step {n} worked.", message: "Step {n} worked.", values: { n: hop.id } })} line={hop.detail || undefined} />
            : <StatusCard key={hop.id} kind="problem" stateWord={i18n._({ id: "Did not work", message: "Did not work" })} title={i18n._({ id: "Step {n}", message: "Step {n}", values: { n: hop.id } })}
              line={hop.detail ? i18n._({ id: "Step {n} did not work: {detail}. To fix it: {fix}.", message: "Step {n} did not work: {detail}. To fix it: {fix}.", values: { n: hop.id, detail: sentence(hop.detail), fix: sentence(hop.fix) } })
                : i18n._({ id: "Step {n} did not work. To fix it: {fix}.", message: "Step {n} did not work. To fix it: {fix}.", values: { n: hop.id, fix: sentence(hop.fix) } })} />)}
          <Collapsible>
            <CollapsibleTrigger asChild><Button type="button" variant="ghost" size="sm">{i18n._({ id: "Details", message: "Details" })}</Button></CollapsibleTrigger>
            <CollapsibleContent><ul className="text-muted-foreground text-supporting">{doctor.data.hops.map((hop) => <li key={hop.id}>{i18n._({ id: "Step {n} is check {id}", message: "Step {n} is check {id}", values: { n: hop.id, id: hop.id } })}</li>)}</ul></CollapsibleContent>
          </Collapsible>
        </div>
      )}
      {doctor.isError && <StatusCard kind="problem" title={i18n._({ id: "That did not work", message: "That did not work" })} line={errorLine(doctor.error, i18n._({ id: "Could not check the connection.", message: "Could not check the connection." }))} action={{ label: i18n._({ id: "Try again", message: "Try again" }), onSelect: () => doctor.mutate() }} />}
      <AsyncState
        data={data}
        error={error}
        isFetching={overviewQuery.isFetching}
        onRetry={() => {
          if (overviewQuery.isError) overviewQuery.refetch();
        }}
        errorMessage={errorLine(firstError, i18n._({ id: "Could not load engines.", message: "Could not load engines." }))}
        loadingLabel={i18n._({ id: "Loading engines", message: "Loading engines" })}
      >
        {({ overview }: { overview: EnginesOverview }) =>
          !overview.configured ? (
            <Card>
              <CardContent>
                <div className="flex items-center gap-3">
                  <div className="rounded-md border border-border p-2.5">
                    <EnginesIcon size={16} />
                  </div>
                  <div className="flex flex-col gap-0.5">
                    <p className="text-sm font-medium">{i18n._({ id: "No Stack configured", message: "No Stack configured" })}</p>
                    <p className="text-sm text-muted-foreground">{i18n._({ id: "Set up MaiPai Stack in Settings to run your own engines and see their roles, versions and health here.", message: "Set up MaiPai Stack in Settings to run your own engines and see their roles, versions and health here." })}</p>
                  </div>
                </div>
              </CardContent>
            </Card>
          ) : (
            <>
              <section className="mb-4 flex flex-col gap-4" aria-labelledby="installed-engines-heading">
                <CardHeader>
                  <CardTitle id="installed-engines-heading"><span className="flex items-center gap-2">
                    <EnginesIcon size={16} className="text-muted-foreground" />
                    {i18n._({ id: "Installed engines", message: "Installed engines" })}
                  </span></CardTitle>
                </CardHeader>
                {engineGroups(overview.engines).length === 0 ? <p className="text-muted-foreground text-supporting">{i18n._({ id: "No engines are installed yet.", message: "No engines are installed yet." })}</p> : <div className="flex flex-col gap-3">
                  {engineGroups(overview.engines).map(({ engine }) => {
                    const word = engineWord(engine);
                    const step = word === "stopped" ? { label: i18n._({ id: "Start", message: "Start" }), action: "start" as const }
                      : word === "notInstalled" ? { label: i18n._({ id: "Install", message: "Install" }), action: "install" as const }
                        : word === "needsRestart" ? { label: i18n._({ id: "Restart", message: "Restart" }), action: "restart" as const } : null;
                    return <StatusCard key={engine.name} kind={word === "running" ? "done" : word === "needsRestart" ? "attention" : "waiting"} stateWord={engineWordLabel(word)} title={enginePlainName(engine.label)} line={engineLine(engine)}
                      action={step ? { label: step.label, onSelect: () => void runAction(engine.name, step.action) } : undefined} />;
                  })}
                </div>}
              </section>
              <Collapsible>
                <CollapsibleTrigger asChild>
                  <Button type="button" variant="ghost" size="sm">{i18n._({ id: "Details", message: "Details" })}</Button>
                </CollapsibleTrigger>
                <CollapsibleContent>
                  <div className="flex flex-col gap-3 pt-2">
                    {engineGroups(overview.engines).filter(({ engine }) => engine.installed).map(({ engine }) => <div key={engine.name} className="flex flex-wrap items-center gap-2">
                      <span className="min-w-40 text-supporting">{enginePlainName(engine.label)}</span>
                      {engine.running !== null ? <Button type="button" variant="outline" disabled={busyNames.has(engine.name)} aria-label={i18n._({ id: "Stop {name}", message: "Stop {name}", values: { name: engine.label } })} onClick={() => void runAction(engine.name, "stop")}>{i18n._({ id: "Stop", message: "Stop" })}</Button> : null}
                      <Button type="button" variant="outline" disabled={busyNames.has(engine.name)} aria-label={i18n._({ id: "Restart {name}", message: "Restart {name}", values: { name: engine.label } })} onClick={() => void runAction(engine.name, "restart")}>{i18n._({ id: "Restart", message: "Restart" })}</Button>
                    </div>)}
                  </div>
                  <section className="flex flex-col gap-4 pt-2" aria-labelledby="engine-roles-heading">
                    <CardHeader>
                      <CardTitle id="engine-roles-heading"><span className="flex items-center gap-2">
                        <RolesIcon size={16} className="text-muted-foreground" />
                        {i18n._({ id: "Roles", message: "Roles" })}
                      </span></CardTitle>
                    </CardHeader>
                    <DataTable
                      rows={rolesTable.rows}
                      columns={rolesTable.columns}
                      caption={i18n._({ id: "Engine roles", message: "Engine roles" })}
                      sort={rolesTable.sort}
                      onSortChange={rolesTable.onSortChange}
                      toolbar={rolesTable.toolbar}
                      emptyLabel={rolesTable.emptyLabel}
                    />
                  </section>
                </CollapsibleContent>
              </Collapsible>
            </>
          )
        }
      </AsyncState>
      </>}
    </>
  );
}
