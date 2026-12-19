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
type FormType = "uptime_kuma" | "paperless" | "mealie";
const copy = (message: string) => i18n._({ id: message, message });

export function ServiceConnections() {
  const queryClient = useQueryClient();
  const query = useQuery({ queryKey: KEY, queryFn: api.connectors });
  const [label, setLabel] = useState(""); const [address, setAddress] = useState(""); const [page, setPage] = useState("");
  const [paperlessLabel, setPaperlessLabel] = useState(""); const [paperlessAddress, setPaperlessAddress] = useState(""); const [paperlessToken, setPaperlessToken] = useState("");
  const [mealieLabel, setMealieLabel] = useState(""); const [mealieAddress, setMealieAddress] = useState(""); const [mealieToken, setMealieToken] = useState("");
  const [problem, setProblem] = useState<string | null>(null); const [tested, setTested] = useState<{ id: string; ok: boolean; message: string } | null>(null);
  const [confirming, setConfirming] = useState<string | null>(null); const [busy, setBusy] = useState(false);
  async function run(work: () => Promise<void>, fallback: string) { setProblem(null); setBusy(true); try { await work(); } catch (cause) { setProblem(errorLine(cause, fallback)); } finally { setBusy(false); } }
  const reload = () => queryClient.invalidateQueries({ queryKey: KEY });
  const addKuma = () => run(async () => { await api.addConnector({ label, address, status_page: page }); setLabel(""); setAddress(""); setPage(""); await reload(); }, copy("Home could not add that service. Check the details and try again."));
  const addTokenService = (type: Exclude<FormType, "uptime_kuma">) => run(async () => {
    const name = type === "paperless" ? paperlessLabel : mealieLabel, url = type === "paperless" ? paperlessAddress : mealieAddress, token = type === "paperless" ? paperlessToken : mealieToken;
    await api.addConnector({ type, label: name, address: url, token });
    if (type === "paperless") { setPaperlessLabel(""); setPaperlessAddress(""); setPaperlessToken(""); } else { setMealieLabel(""); setMealieAddress(""); setMealieToken(""); }
    await reload();
  }, copy("Home could not add that service. Check the details and try again."));
  const test = (row: Connector) => run(async () => { setTested({ id: row.id, ...(await api.testConnector(row.id)) }); }, copy("Home could not run the test. Try again."));
  const remove = (row: Connector) => run(async () => { await api.removeConnector(row.id); setConfirming(null); await reload(); }, copy("Home could not remove that service. Try again."));
  const feedback = <>{problem ? <StatusCard kind="problem" title={copy("That did not work")} line={problem} /> : null}{tested ? <StatusCard kind={tested.ok ? "done" : "problem"} title={tested.ok ? copy("It works") : copy("The test failed")} line={tested.message} /> : null}</>;
  const rows = (type: FormType, connectors: Connector[]) => {
    const rows = connectors.filter((row) => row.type === type);
    return rows.length === 0 ? <EmptyState icon="inbox" text={copy("Nothing added yet.")} /> : <List items={rows} getKey={(row) => row.id} label={copy("Added services")} renderItem={(row) => <div className="flex min-w-0 flex-1 flex-col gap-1 py-1"><span className="truncate text-body font-medium">{row.label}</span><span className="truncate text-supporting text-muted-foreground">{row.address}</span></div>} renderAction={(row) => confirming === row.id ? <div className="flex gap-2"><Button variant="destructive" disabled={busy} onClick={() => void remove(row)}>{copy("Remove")}</Button><Button variant="ghost" onClick={() => setConfirming(null)}>{copy("Keep it")}</Button></div> : <div className="flex gap-2"><Button variant="outline" disabled={busy} onClick={() => void test(row)}>{copy("Test")}</Button><Button variant="ghost" onClick={() => setConfirming(row.id)}>{copy("Remove")}</Button></div>} />;
  };
  const form = (fields: { label: string; setLabel: (v: string) => void; address: string; setAddress: (v: string) => void; token: string; setToken: (v: string) => void; placeholder: string; submit: () => void }) => <form className="flex flex-col gap-2" onSubmit={(event) => { event.preventDefault(); fields.submit(); }}><Input aria-label={copy("Name")} placeholder={copy("Name")} value={fields.label} onChange={(event) => fields.setLabel(event.target.value)} /><Input aria-label={copy("Address")} placeholder={fields.placeholder} value={fields.address} onChange={(event) => fields.setAddress(event.target.value)} /><Input aria-label={copy("API token")} type="password" autoComplete="off" placeholder={copy("API token")} value={fields.token} onChange={(event) => fields.setToken(event.target.value)} /><div><Button type="submit" disabled={busy || fields.label.trim() === "" || fields.address.trim() === "" || fields.token.trim() === ""}>{copy("Add service")}</Button></div></form>;

  return <>
    <Section heading={copy("Uptime Kuma")}><p className="text-body text-muted-foreground">{copy("Add your own Uptime Kuma so an adult can ask whether your services are up. Home reads its public status page and needs no password.")}</p>{feedback}<AsyncState data={query.data} error={query.isError} isFetching={query.isFetching} onRetry={() => query.refetch()} errorMessage={copy("Home could not load your services. Try again.")} loadingLabel={copy("Loading services")}>{({ connectors = [] }) => rows("uptime_kuma", connectors)}</AsyncState><form className="flex flex-col gap-2" onSubmit={(event) => { event.preventDefault(); void addKuma(); }}><Input aria-label={copy("Name")} placeholder={copy("Name")} value={label} onChange={(event) => setLabel(event.target.value)} /><Input aria-label={copy("Address")} placeholder={copy("http://192.0.2.20:3001")} value={address} onChange={(event) => setAddress(event.target.value)} /><Input aria-label={copy("Status page name")} placeholder={copy("Status page name")} value={page} onChange={(event) => setPage(event.target.value)} /><div><Button type="submit" disabled={busy || label.trim() === "" || address.trim() === "" || page.trim() === ""}>{copy("Add service")}</Button></div></form></Section>
    {(["paperless", "mealie"] as const).map((type) => { const paperless = type === "paperless", title = paperless ? "Paperless-ngx" : "Mealie"; const fields = paperless ? { label: paperlessLabel, setLabel: setPaperlessLabel, address: paperlessAddress, setAddress: setPaperlessAddress, token: paperlessToken, setToken: setPaperlessToken, placeholder: paperless ? "http://192.0.2.20:8000" : "http://192.0.2.21:9000", submit: () => void addTokenService(type) } : { label: mealieLabel, setLabel: setMealieLabel, address: mealieAddress, setAddress: setMealieAddress, token: mealieToken, setToken: setMealieToken, placeholder: "http://192.0.2.21:9000", submit: () => void addTokenService(type) }; return <Section key={type} heading={copy(title)}><p className="text-body text-muted-foreground">{paperless ? copy("Home reads your scanned documents from your own Paperless server on your home network. The token stays on this computer.") : copy("Home reads your recipes and meal plan from your own Mealie server on your home network. The token stays on this computer.")}</p>{feedback}<AsyncState data={query.data} error={query.isError} isFetching={query.isFetching} onRetry={() => query.refetch()} errorMessage={copy("Home could not load your services. Try again.")} loadingLabel={copy("Loading services")}>{({ connectors = [] }) => rows(type, connectors)}</AsyncState>{form(fields)}</Section>; })}
  </>;
}
