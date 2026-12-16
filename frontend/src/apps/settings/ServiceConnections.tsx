import { i18n } from "@lingui/core";
import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { List } from "@maipai/ui/src/primitives/List";
import { Section } from "@maipai/ui/src/primitives/Section";
import { AsyncState } from "@maipai/ui/src/primitives/AsyncState";
import { EmptyState } from "@maipai/ui/src/primitives/EmptyState";
import { Button } from "@maipai/ui/src/ui/button";
import { Input } from "@maipai/ui/src/ui/input";
import { StatusCard } from "@maipai/ui/src/elements/status-card";
import { api, type Connector } from "@/lib/api";
import { errorLine } from "@/lib/hubReachability";

const KEY = ["connectors"];

/** AGENT-SVC-01: the household's own services Home can read (Uptime Kuma first). Owner and admin only; no password is ever asked for here. */
export function ServiceConnections() {
  const queryClient = useQueryClient();
  const query = useQuery({ queryKey: KEY, queryFn: api.connectors });
  const [label, setLabel] = useState("");
  const [address, setAddress] = useState("");
  const [page, setPage] = useState("");
  const [problem, setProblem] = useState<string | null>(null);
  const [tested, setTested] = useState<{ id: string; ok: boolean; message: string } | null>(null);
  const [confirming, setConfirming] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function run(work: () => Promise<void>, fallback: string) {
    setProblem(null);
    setBusy(true);
    try { await work(); } catch (cause) { setProblem(errorLine(cause, fallback)); } finally { setBusy(false); }
  }
  const reload = () => queryClient.invalidateQueries({ queryKey: KEY });
  const add = () => run(async () => {
    await api.addConnector({ label, address, status_page: page });
    setLabel(""); setAddress(""); setPage("");
    await reload();
  }, i18n._({ id: "Home could not add that service. Check the details and try again.", message: "Home could not add that service. Check the details and try again." }));
  const test = (row: Connector) => run(async () => { setTested({ id: row.id, ...(await api.testConnector(row.id)) }); }, i18n._({ id: "Home could not run the test. Try again.", message: "Home could not run the test. Try again." }));
  const remove = (row: Connector) => run(async () => { await api.removeConnector(row.id); setConfirming(null); await reload(); }, i18n._({ id: "Home could not remove that service. Try again.", message: "Home could not remove that service. Try again." }));

  return (
    <Section heading={i18n._({ id: "Uptime Kuma", message: "Uptime Kuma" })}>
      <p className="text-body text-muted-foreground">{i18n._({ id: "Add your own Uptime Kuma so an adult can ask whether your services are up. Home reads its public status page and needs no password.", message: "Add your own Uptime Kuma so an adult can ask whether your services are up. Home reads its public status page and needs no password." })}</p>
      {problem ? <StatusCard kind="problem" title={i18n._({ id: "That did not work", message: "That did not work" })} line={problem} /> : null}
      {tested ? <StatusCard kind={tested.ok ? "done" : "problem"} title={tested.ok ? i18n._({ id: "It works", message: "It works" }) : i18n._({ id: "The test failed", message: "The test failed" })} line={tested.message} /> : null}
      <AsyncState data={query.data} error={query.isError} isFetching={query.isFetching} onRetry={() => query.refetch()} errorMessage={i18n._({ id: "Home could not load your services. Try again.", message: "Home could not load your services. Try again." })} loadingLabel={i18n._({ id: "Loading services", message: "Loading services" })}>
        {({ connectors = [] }) => connectors.length === 0 ? <EmptyState icon="inbox" text={i18n._({ id: "Nothing added yet.", message: "Nothing added yet." })} /> : (
          <List items={connectors} getKey={(row) => row.id} label={i18n._({ id: "Added services", message: "Added services" })} renderItem={(row) => (
            <div className="flex min-w-0 flex-1 flex-col gap-1 py-1">
              <span className="truncate text-body font-medium">{row.label}</span>
              <span className="truncate text-supporting text-muted-foreground">{row.address}</span>
            </div>
          )} renderAction={(row) => confirming === row.id ? (
            <div className="flex gap-2">
              <Button variant="destructive" disabled={busy} onClick={() => void remove(row)}>{i18n._({ id: "Remove", message: "Remove" })}</Button>
              <Button variant="ghost" onClick={() => setConfirming(null)}>{i18n._({ id: "Keep it", message: "Keep it" })}</Button>
            </div>
          ) : (
            <div className="flex gap-2">
              <Button variant="outline" disabled={busy} onClick={() => void test(row)}>{i18n._({ id: "Test", message: "Test" })}</Button>
              <Button variant="ghost" onClick={() => setConfirming(row.id)}>{i18n._({ id: "Remove", message: "Remove" })}</Button>
            </div>
          )} />
        )}
      </AsyncState>
      <form className="flex flex-col gap-2" onSubmit={(event) => { event.preventDefault(); void add(); }}>
        <Input aria-label={i18n._({ id: "Name", message: "Name" })} placeholder={i18n._({ id: "Name", message: "Name" })} value={label} onChange={(event) => setLabel(event.target.value)} />
        <Input aria-label={i18n._({ id: "Address", message: "Address" })} placeholder={i18n._({ id: "http://192.168.1.20:3001", message: "http://192.168.1.20:3001" })} value={address} onChange={(event) => setAddress(event.target.value)} />
        <Input aria-label={i18n._({ id: "Status page name", message: "Status page name" })} placeholder={i18n._({ id: "Status page name", message: "Status page name" })} value={page} onChange={(event) => setPage(event.target.value)} />
        <div><Button type="submit" disabled={busy || label.trim() === "" || address.trim() === "" || page.trim() === ""}>{i18n._({ id: "Add service", message: "Add service" })}</Button></div>
      </form>
    </Section>
  );
}
