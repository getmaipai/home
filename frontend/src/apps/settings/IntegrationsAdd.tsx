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
import { Card } from "@maipai/ui/src/primitives/Card";
import { api, type DiscoveredCard, type IntegrationTest, type IntegrationView } from "@/lib/api";
import { errorLine } from "@/lib/hubReachability";

const KEY = ["integrations"];
const copy = (message: string) => i18n._({ id: message, message });

/** What the person is setting up right now: a card discovery found on the network (it carries its own id), or a type they picked by hand. */
type Setup = { name: string; type: string; address: string; cardId?: string };
type Connected = IntegrationView & { test: IntegrationTest };

export function IntegrationsAdd() {
  const queryClient = useQueryClient();
  const query = useQuery({ queryKey: KEY, queryFn: () => api.integrations(true) });
  const [setup, setSetup] = useState<Setup | null>(null);
  const [address, setAddress] = useState("");
  const [token, setToken] = useState("");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [connected, setConnected] = useState<Connected | null>(null);
  const [tested, setTested] = useState<{ id: string; outcome: IntegrationTest } | null>(null);
  const [otherOpen, setOtherOpen] = useState(false);
  const [plexSignedIn, setPlexSignedIn] = useState(false);

  async function run(work: () => Promise<void>, fallback: string) {
    setProblem(null); setBusy(true);
    try { await work(); } catch (cause) { setProblem(errorLine(cause, fallback)); } finally { setBusy(false); }
  }
  const reload = () => queryClient.invalidateQueries({ queryKey: KEY });
  const startSetup = (card: DiscoveredCard) => { setSetup({ name: card.label, type: card.type, address: card.address, cardId: card.id }); setAddress(card.address); setToken(""); setConnected(null); setTested(null); setPlexSignedIn(false); };
  const startType = (type: string, name: string) => { setSetup({ name, type, address: "" }); setAddress(""); setToken(""); setConnected(null); setTested(null); setPlexSignedIn(false); };
  const ignore = (card: DiscoveredCard) => run(async () => { await api.ignoreDiscovered(card.id); await reload(); }, copy("Home could not hide that service. Try again."));
  const connect = () => run(async () => {
    if (!setup) return;
    const result = setup.cardId
      ? await api.confirmDiscovered(setup.cardId, { token, address })
      : await api.addIntegration({ type: setup.type, address, token });
    setConnected(result);
    await reload();
  }, copy("Home could not connect that service. Check the address and the token, then try again."));
  const signInWithHomeAssistant = () => run(async () => {
    if (!setup) return;
    const started = await api.startHomeAssistantOauth(address);
    window.open(started.authorizeUrl, "_blank", "noopener");
  }, copy("Home could not start the Home Assistant sign-in. Try again."));
  const signInWithPlex = () => run(async () => {
    const started = await api.startPlexPin();
    window.open(started.authUrl, "_blank", "noopener");
    for (let i = 0; i < 120; i += 1) {
      const poll = await api.pollPlexPin(started.id);
      if (poll.status === "linked") { setPlexSignedIn(true); await reload(); return; }
      if (poll.status === "error") throw new Error("plex");
      await new Promise((resolve) => setTimeout(resolve, 1500));
    }
  }, copy("Home could not finish the Plex sign-in. Try again."));
  const finish = () => { setSetup(null); setConnected(null); setToken(""); void reload(); };
  const test = (row: IntegrationView) => run(async () => { setTested({ id: row.instance, outcome: await api.testIntegration(row.type, row.instance) }); }, copy("Home could not run the test. Try again."));

  const discoveredRow = (card: DiscoveredCard) => <div className="flex min-w-0 flex-1 flex-col gap-1 py-1">
    <span className="truncate text-body font-medium">{card.label}</span>
    <span className="truncate text-supporting text-muted-foreground">{card.address}</span>
  </div>;

  return <>
    <Section heading={copy("Found on your network")}>
      <p className="text-body text-muted-foreground">{copy("Home looks around your own network for services it can read. Set one up to bring it into chat.")}</p>
      <AsyncState data={query.data} error={query.isError} isFetching={query.isFetching} onRetry={() => void query.refetch()} errorMessage={copy("Home could not look for services. Try again.")} loadingLabel={copy("Looking for services")}>
        {({ discovered = [] }) => discovered.length === 0
          ? <EmptyState icon="search" text={copy("Nothing new found.")} actionLabel={copy("Look again")} onAction={() => void query.refetch()} />
          : <List items={discovered} getKey={(card) => card.id} label={copy("Found on your network")} renderItem={discoveredRow} renderAction={(card) => <div className="flex gap-2"><Button variant="outline" disabled={busy} onClick={() => startSetup(card)}>{copy("Set up")}</Button><Button variant="ghost" disabled={busy} onClick={() => void ignore(card)}>{copy("Ignore")}</Button></div>} />}
      </AsyncState>
    </Section>
    <Section heading={copy("Add a service")}>
      <p className="text-body text-muted-foreground">{copy("Know where a service lives? Add it by its address.")}</p>
      <div className="flex flex-wrap gap-2">
        {(query.data?.types ?? []).map((entry) => <Button key={entry.type} variant="outline" disabled={busy} onClick={() => startType(entry.type, entry.name)}>{entry.name}</Button>)}
        <Button variant="ghost" onClick={() => setOtherOpen(!otherOpen)}>{copy("Other (MCP server)")}</Button>
      </div>
      {otherOpen ? <p className="text-supporting text-muted-foreground">{copy("Add MCP servers under Connectors below.")}</p> : null}
    </Section>
    {setup ? <Card far={false} label={copy("Setting up a service")}>
      <div className="flex flex-col gap-3 p-5">
      <p className="text-body font-medium">{i18n._({ id: "Setting up {name}", message: "Setting up {name}", values: { name: setup.name } })}</p>
      <p className="text-supporting text-muted-foreground">{copy("Step 1: Address")}</p>
      <Input aria-label={copy("Address")} placeholder={copy("http://192.0.2.20:8123")} value={address} onChange={(event) => setAddress(event.target.value)} />
      <p className="text-supporting text-muted-foreground">{copy("Step 2: Sign in")}</p>
      {setup.type === "home_assistant" ? <div><Button variant="outline" disabled={busy || address.trim() === ""} onClick={() => void signInWithHomeAssistant()}>{copy("Sign in with Home Assistant")}</Button></div> : null}
      {setup.type === "plex" ? <div><Button variant="outline" disabled={busy} onClick={() => void signInWithPlex()}>{copy("Sign in with Plex")}</Button></div> : null}
      {setup.type === "home_assistant" ? <p className="text-supporting text-muted-foreground">{copy("Or paste an access token")}</p> : null}
      <Input type="password" autoComplete="off" aria-label={copy("Access token")} placeholder={copy("Access token")} value={token} onChange={(event) => setToken(event.target.value)} />
      <div className="flex gap-2">
        <Button disabled={busy || address.trim() === "" || token.trim() === ""} onClick={() => void connect()}>{copy("Connect")}</Button>
        <Button variant="ghost" disabled={busy} onClick={() => setSetup(null)}>{copy("Cancel")}</Button>
      </div>
      {problem ? <StatusCard kind="problem" title={copy("That did not work")} line={problem} /> : null}
      {connected ? <>
        <StatusCard kind="done" title={copy("Connected")} line={connected.test.message} />
        {connected.test.over_privileged ? <StatusCard kind="problem" title={copy("Heads up")} line={connected.test.over_privileged} /> : null}
        <div><Button onClick={finish}>{copy("Done")}</Button></div>
      </> : null}
      {setup.type === "plex" && plexSignedIn ? <>
        <StatusCard kind="done" title={copy("Connected")} line={copy("Signed in to Plex.")} />
        <div><Button onClick={finish}>{copy("Done")}</Button></div>
      </> : null}
      </div>
    </Card> : null}
    <Section heading={copy("Connected services")}>
      <p className="text-body text-muted-foreground">{copy("These are the services Home reads today. Test one to see what it can reach.")}</p>
      <AsyncState data={query.data} error={query.isError} isFetching={query.isFetching} onRetry={() => void query.refetch()} errorMessage={copy("Home could not load your services. Try again.")} loadingLabel={copy("Loading services")}>
        {({ instances = [] }) => instances.length === 0
          ? <EmptyState icon="inbox" text={copy("Nothing connected yet.")} />
          : <>
            <List items={instances} getKey={(row) => row.id} label={copy("Connected services")} renderItem={(row) => <div className="flex min-w-0 flex-1 flex-col gap-1 py-1"><span className="truncate text-body font-medium">{row.label}</span><span className="truncate text-supporting text-muted-foreground">{row.address}</span></div>} renderAction={(row) => <Button variant="outline" disabled={busy} onClick={() => void test(row)}>{copy("Test")}</Button>} />
            {tested ? <StatusCard kind={tested.outcome.ok ? "done" : "problem"} title={tested.outcome.ok ? copy("It works") : copy("The test failed")} line={tested.outcome.message} /> : null}
          </>}
      </AsyncState>
    </Section>
  </>;
}
