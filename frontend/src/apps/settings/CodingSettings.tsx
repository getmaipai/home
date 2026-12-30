import { i18n } from "@lingui/core";
import { useState } from "react";
import { Link } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Badge } from "@maipai/ui/src/ui/badge";
import { Button } from "@maipai/ui/src/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@maipai/ui/src/ui/dialog";
import { Input } from "@maipai/ui/src/ui/input";
import { Label } from "@maipai/ui/src/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@maipai/ui/src/ui/select";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@maipai/ui/src/dashboard/components/ui/collapsible";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@maipai/ui/src/ui/table";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@maipai/ui/src/dashboard/components/ui/alert-dialog";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@maipai/ui/src/dashboard/components/ui/card";
import { Item, ItemActions, ItemContent, ItemDescription, ItemGroup, ItemTitle, ItemSeparator } from "@maipai/ui/src/dashboard/components/ui/item";
import { JobProgress } from "@maipai/ui/src/elements/job-progress";
import { AsyncState } from "@maipai/ui/src/primitives/AsyncState";
import { SettingsRenderer } from "@maipai/ui/src/settings/SettingsRenderer";
import { api, isOwnerOrAdminRole, type CodingModeReadinessItemId, type CodingPiece, type PersonalApiKey, type Roster } from "@/lib/api";
import codingModeReasons from "@maipai/spec/vocab/coding-mode-readiness-reasons.json";
import { downloadProgress } from "@/lib/downloadProgress";
import { errorLine } from "@/lib/hubReachability";
import { formatDate, formatDateTime } from "@/lib/format";
import { StatusCard } from "@maipai/ui/src/elements/status-card";
import { isMinor } from "@/lib/audience";
import { CodingComputers } from "@/apps/settings/CodingComputers";
import { CodingNetworkLine } from "@/apps/settings/CodingNetworkLine";
import { CodingAgentsLine } from "@/apps/settings/CodingAgentsLine";
import { OutsideAgentsSection } from "@/apps/settings/OutsideAgentsSection";

const KEYS = ["coding.enabled", "coding.paused", "coding.adults_by_default", "coding.max_streams_per_person", "coding.requests_per_minute_per_key", "coding.daily_tokens_per_person", "coding.keep_warm_minutes", "coding.thinking_budget", "coding.thinking_budget_ceiling", "coding.companion_tone", "coding.network_allowlist", "coding.api.enabled", "coding.api.away"];
const codingKeysQuery = (personId?: string) => ["coding-api-keys", personId ?? "self"] as const;
const messageOf = (error: unknown, fallback: string) => errorLine(error, fallback);
const dateText = (date: string | null) => date ? formatDate(date) : i18n._({ id: "Never", message: "Never" });
const timeText = (date: string | null) => date ? formatDateTime(date) : i18n._({ id: "Never", message: "Never" });

/** Settings > Household > Coding. The settings rows stay on the shared SettingsRenderer and its spec descriptions. */

export function CodingAdminSettings({ person, people = [] }: { person?: Pick<Roster, "id" | "role">; people?: readonly Pick<Roster, "id" | "role" | "display_name">[] } = {}) {
  const client = useQueryClient();
  const [pieceError, setPieceError] = useState<string | null>(null);
  const settings = useQuery({ queryKey: ["settings-values", "household"], queryFn: () => api.settingsValues("household") });
  const [pauseOpen, setPauseOpen] = useState(false);
  const paused = settings.data?.find((setting) => setting.key === "coding.paused")?.value === true;
  return <div className="flex flex-col gap-4">
    <SettingsRenderer scope="household" scopeValue="household" honouredBy="home" only={["household.coding"]} includeKeys={["coding.enabled"]} titleOverrides={{ "household.coding": i18n._({ id: "Coding", message: "Coding" }) }} />
    {person ? <OutsideAgentsSection viewer={person} people={people} /> : null}
    <SettingsRenderer scope="household" scopeValue="household" honouredBy="home" only={["household.coding"]} includeKeys={KEYS.filter((key) => key !== "coding.paused" && key !== "coding.enabled")} titleOverrides={{ "household.coding": i18n._({ id: "More Coding settings", message: "More Coding settings" }) }} />
    <CodingNetworkLine value={settings.data?.find((setting) => setting.key === "coding.network_allowlist")?.value} />
    <Card><CardHeader><CardTitle>{i18n._({ id: "Stop all coding now", message: "Stop all coding now" })}</CardTitle><CardDescription>{i18n._({ id: "Pause coding requests until you resume. This does not delete keys.", message: "Pause coding requests until you resume. This does not delete keys." })}</CardDescription></CardHeader><CardContent><Button type="button" variant={paused ? "default" : "destructive"} onClick={() => setPauseOpen(true)}>{paused ? i18n._({ id: "Resume coding", message: "Resume coding" }) : i18n._({ id: "Stop all coding now", message: "Stop all coding now" })}</Button>{settings.isError ? <StatusCard kind="problem" title={i18n._({ id: "That did not work", message: "That did not work" })} line={i18n._({ id: "Could not load the pause setting.", message: "Could not load the pause setting." })} /> : null}</CardContent></Card>
    {pieceError ? <StatusCard kind="problem" title={i18n._({ id: "That did not work", message: "That did not work" })} line={pieceError} /> : null}
    <p className="text-sm text-muted-foreground">{i18n._({ id: "Chat always comes first. Coding waits or slows down, never chat. See what is running on the", message: "Chat always comes first. Coding waits or slows down, never chat. See what is running on the" })} <Link to="/status" className="text-primary underline">{i18n._({ id: "System health page", message: "System health page" })}</Link>.</p>
    <AlertDialog open={pauseOpen} onOpenChange={setPauseOpen}><AlertDialogContent><AlertDialogHeader><AlertDialogTitle>{paused ? i18n._({ id: "Resume coding?", message: "Resume coding?" }) : i18n._({ id: "Stop all coding now?", message: "Stop all coding now?" })}</AlertDialogTitle><AlertDialogDescription>{paused ? i18n._({ id: "People with access can use Coding again.", message: "People with access can use Coding again." }) : i18n._({ id: "Coding requests stop until you resume. Keys stay in place and can be used again later.", message: "Coding requests stop until you resume. Keys stay in place and can be used again later." })}</AlertDialogDescription></AlertDialogHeader><AlertDialogFooter><AlertDialogCancel>{i18n._({ id: "Cancel", message: "Cancel" })}</AlertDialogCancel><AlertDialogAction variant={paused ? "default" : "destructive"} onClick={() => { const next = !paused; setPauseOpen(false); void api.setSetting("household", "coding.paused", next).then(() => client.invalidateQueries({ queryKey: ["settings-values", "household"] })).catch((error: unknown) => setPieceError(messageOf(error, i18n._({ id: "Could not change the pause setting.", message: "Could not change the pause setting." })))); }}>{paused ? i18n._({ id: "Resume coding", message: "Resume coding" }) : i18n._({ id: "Stop all coding", message: "Stop all coding" })}</AlertDialogAction></AlertDialogFooter></AlertDialogContent></AlertDialog>
  </div>;
}

/** Settings > Coding > Coding setup: the checklist that has to be done before anyone can use a coding app. */
export function CodingSetup() {
  const settings = useQuery({ queryKey: ["settings-values", "household"], queryFn: () => api.settingsValues("household") });
  const pieces = useQuery({ queryKey: ["coding-pieces"], queryFn: api.codingPieces, refetchIntervalInBackground: true, refetchInterval: (q) => q.state.data?.pieces.some((piece) => piece.state === "installing") ? 2000 : false });
  const mode = useQuery({ queryKey: ["coding-mode"], queryFn: api.codingMode, refetchIntervalInBackground: true, refetchInterval: () => (pieces.data?.pieces.some((piece) => piece.state === "installing") ? 2000 : false) });
  // The poll is scheduled from the options of the render that follows the start, so ask once more after that render.
  const downloading = pieces.data?.pieces.filter((piece) => piece.state === "installing") ?? [];
  const pieceCard = (piece: CodingPiece) => <JobProgress presentation="card" key={piece.id} {...downloadProgress({ title: piece.label, state: "running", status: i18n._({ id: "Downloading and installing", message: "Downloading and installing" }), percent: piece.percent ?? undefined })} variant="full" />;
  const downloadCards = downloading.map(pieceCard);
  const [modeActionBusy, setModeActionBusy] = useState<CodingModeReadinessItemId | null>(null);
  const [modeActionError, setModeActionError] = useState<string | null>(null);
  const refreshModeChecklist = () => Promise.all([mode.refetch(), pieces.refetch(), settings.refetch()]).then(() => undefined);
  const runModeAction = async (id: CodingModeReadinessItemId) => {
    setModeActionBusy(id); setModeActionError(null);
    try {
      if (id === "pieces") {
        for (const piece of (pieces.data?.pieces ?? []).filter((item) => item.state !== "installed" && item.can_install)) await api.installCodingPiece(piece.id);
      }
      else if (id === "coding_enabled") await api.setSetting("household", "coding.enabled", true);
      await refreshModeChecklist();
    } catch (reason) {
      setModeActionError(messageOf(reason, i18n._({ id: "Home could not update coding mode. Try again.", message: "Home could not update coding mode. Try again." })));
      await refreshModeChecklist().catch(() => undefined);
    } finally { setModeActionBusy(null); }
  };
  return <div className="flex flex-col gap-4">
    <CodingAgentsLine />
    <Card><CardHeader><CardTitle>{i18n._({ id: "Coding setup checklist", message: "Coding setup checklist" })}</CardTitle><CardDescription>{i18n._({ id: "Finish these steps before anyone can use a coding app. Coding runs on the same model as chat, so nothing is swapped in or out.", message: "Finish these steps before anyone can use a coding app. Coding runs on the same model as chat, so nothing is swapped in or out." })}</CardDescription></CardHeader><CardContent>
      <AsyncState data={mode.data?.readiness.items} error={mode.isError} isFetching={mode.isFetching} onRetry={() => void mode.refetch()} errorMessage={i18n._({ id: "Could not load the coding checklist.", message: "Could not load the coding checklist." })} loadingLabel={i18n._({ id: "Loading coding checklist", message: "Loading coding checklist" })}>
        {(rows) => <ItemGroup variant="card" aria-label={i18n._({ id: "Coding checklist", message: "Coding checklist" })}>{rows.map((item, index) => <Item key={item.id}>
          <ItemContent><ItemTitle>{modeLabel(item.id)} <Badge variant={item.state === "done" ? "secondary" : "outline"}>{item.id === "pieces" && downloading.length > 0 ? i18n._({ id: "Installing", message: "Installing" }) : item.state === "done" ? i18n._({ id: "Ready", message: "Ready" }) : item.state === "can_do" ? i18n._({ id: "Needs setup", message: "Needs setup" }) : i18n._({ id: "Needs a step from you", message: "Needs a step from you" })}</Badge></ItemTitle>
            {item.state !== "done" ? <ItemDescription>{codingModeReasons[item.reason_key]}</ItemDescription> : null}
            {item.id === "pieces" ? downloadCards : null}
            {item.state === "manual" ? <ItemDescription><Link to={`/docs/user/coding-mode#${item.doc_anchor}`}>{i18n._({ id: "How", message: "How" })}</Link></ItemDescription> : null}
          </ItemContent>
          {item.state === "can_do" ? <ItemActions><Button type="button" variant="outline" disabled={modeActionBusy !== null || (item.id === "pieces" && downloading.length > 0)} onClick={() => void runModeAction(item.id)}>{modeActionBusy === item.id ? item.id === "self_test" ? i18n._({ id: "Running", message: "Running" }) : i18n._({ id: "Working", message: "Working" }) : item.id === "pieces" && downloading.length > 0 ? i18n._({ id: "Installing", message: "Installing" }) : item.id === "pieces" ? i18n._({ id: "Install", message: "Install" }) : item.id === "self_test" ? i18n._({ id: "Run the test", message: "Run the test" }) : i18n._({ id: "Turn coding on", message: "Turn coding on" })}</Button></ItemActions> : null}
          {index < rows.length - 1 ? <ItemSeparator variant="inset" /> : null}
        </Item>)}</ItemGroup>}
      </AsyncState>
      {modeActionError ? <StatusCard kind="problem" title={i18n._({ id: "That did not work", message: "That did not work" })} line={modeActionError} /> : null}
    </CardContent></Card>
    {pieces.data?.message ? <p className="text-sm text-muted-foreground">{pieces.data.stack === "unreachable" ? i18n._({ id: "Coding is waiting for its helper to start. The System health page shows what is happening.", message: "Coding is waiting for its helper to start. The System health page shows what is happening." }) : pieces.data.message}</p> : null}
  </div>;
}

const modeLabel = (id: CodingModeReadinessItemId): string => ({
  coding_enabled: i18n._({ id: "Coding is on", message: "Coding is on" }),
  engine: i18n._({ id: "Coding engine", message: "Coding engine" }),
  pieces: i18n._({ id: "Coding model files", message: "Coding model files" }),
  hardware: i18n._({ id: "Computer hardware", message: "Computer hardware" }),
  memory: i18n._({ id: "Free memory", message: "Free memory" }),
  self_test: i18n._({ id: "Coding test", message: "Coding test" }),
  client: i18n._({ id: "Coding app", message: "Coding app" }),
  bench: i18n._({ id: "Speed check", message: "Speed check" }),
} as Record<CodingModeReadinessItemId, string>)[id];

/** Settings > My account > Coding. Secrets are held only in state while the copy-once dialog is open. */
export function CodingKeysSettings({ person }: { person: Pick<Roster, "id" | "role"> }) {
  const client = useQueryClient();
  const query = useQuery({ queryKey: codingKeysQuery(), queryFn: api.apiKeys });
  const access = useQuery({ queryKey: ["coding-access", person.id], queryFn: api.codingAccess });
  const [createOpen, setCreateOpen] = useState(false);
  const [name, setName] = useState("");
  const minor = isMinor(person);
  const [expires, setExpires] = useState<7 | 30 | 90 | 365>(minor ? 30 : 90);
  const [created, setCreated] = useState<{ key: PersonalApiKey; secret: string } | null>(null);
  const [rename, setRename] = useState<PersonalApiKey | null>(null);
  const [renameValue, setRenameValue] = useState("");
  const [revoke, setRevoke] = useState<PersonalApiKey | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const refresh = () => client.invalidateQueries({ queryKey: codingKeysQuery() });
  const home = typeof window === "undefined" ? "https://home.example.com" : window.location.origin.replace(/^http:/i, "https:");
  const create = async () => {
    setError(null);
    try { setCreated(await api.createApiKey({ name: name.trim(), scopes: ["code"], expires_in_days: expires })); setName(""); setCreateOpen(false); await refresh(); }
    catch (reason) { setError(messageOf(reason, i18n._({ id: "Could not create this key.", message: "Could not create this key." }))); }
  };
  const copy = async (text: string) => { try { await navigator.clipboard.writeText(text); setCopied(true); setTimeout(() => setCopied(false), 1800); } catch { setError(i18n._({ id: "Copy is not available in this browser. Select the text and copy it.", message: "Copy is not available in this browser. Select the text and copy it." })); } };
  const snippet = (tool: "OpenCode" | "Claude Code" | "OpenAI-compatible", secret: string) => tool === "OpenCode"
    ? `OPENAI_BASE_URL=${home}/code/v1 OPENAI_API_KEY=${secret} opencode`
    : tool === "Claude Code"
      ? `ANTHROPIC_BASE_URL=${home}/code/v1 ANTHROPIC_API_KEY=${secret} claude`
      : `OPENAI_BASE_URL=${home}/code/v1 OPENAI_API_KEY=${secret} MODEL=$(curl -s ${home}/code/v1/models | jq -r '.data[0].id')`;
  return <div className="flex flex-col gap-4">
    <Card><CardHeader><CardTitle>{i18n._({ id: "Your Coding keys", message: "Your Coding keys" })}</CardTitle><CardDescription>{i18n._({ id: "A key lets a coding tool on your computer use Home's model. If an admin turns Coding off, your key stops working.", message: "A key lets a coding tool on your computer use Home's model. If an admin turns Coding off, your key stops working." })}</CardDescription></CardHeader><CardContent>
      <div className="flex flex-col gap-3">{access.data?.can_create ? <Button type="button" onClick={() => { setError(null); setCreateOpen(true); }}>{i18n._({ id: "Create key", message: "Create key" })}</Button> : access.data ? <p className="text-sm text-muted-foreground">{i18n._({ id: "You cannot make a new key with your current Coding access.", message: "You cannot make a new key with your current Coding access." })}</p> : null}
        <AsyncState data={query.data?.keys.filter((key) => key.scopes.includes("code"))} error={query.isError} isFetching={query.isFetching} onRetry={() => void query.refetch()} errorMessage={i18n._({ id: "Could not load your keys.", message: "Could not load your keys." })} loadingLabel={i18n._({ id: "Loading your keys", message: "Loading your keys" })}>
          {(keys) => keys.length === 0 ? <p className="text-sm text-muted-foreground">{i18n._({ id: "You have no Coding keys yet.", message: "You have no Coding keys yet." })}</p> : <Table aria-label={i18n._({ id: "Your Coding keys", message: "Your Coding keys" })}><TableHeader><TableRow><TableHead>{i18n._({ id: "Name", message: "Name" })}</TableHead><TableHead>{i18n._({ id: "Scope", message: "Scope" })}</TableHead><TableHead>{i18n._({ id: "Status", message: "Status" })}</TableHead><TableHead>{i18n._({ id: "Created", message: "Created" })}</TableHead><TableHead>{i18n._({ id: "Expires", message: "Expires" })}</TableHead><TableHead>{i18n._({ id: "Hint", message: "Hint" })}</TableHead><TableHead>{i18n._({ id: "Last used", message: "Last used" })}</TableHead><TableHead>{i18n._({ id: "Actions", message: "Actions" })}</TableHead></TableRow></TableHeader><TableBody>{keys.map((key) => <TableRow key={key.id}><TableCell>{key.name}</TableCell><TableCell>{i18n._({ id: "Coding", message: "Coding" })}</TableCell><TableCell><div className="flex flex-col items-start gap-1"><Badge variant={key.status === "active" ? "secondary" : "outline"}>{key.status}</Badge>{key.suspended_reason ? <span className="text-sm text-muted-foreground">{key.suspended_reason}</span> : null}</div></TableCell><TableCell>{dateText(key.created_at)}</TableCell><TableCell>{dateText(key.expires_at)}</TableCell><TableCell>•••• {key.hint}</TableCell><TableCell>{key.last_used_at ? `${timeText(key.last_used_at)} · ${key.last_used_from?.place === "away" ? i18n._({ id: "Away", message: "Away" }) : i18n._({ id: "Home network", message: "Home network" })}` : i18n._({ id: "Never", message: "Never" })}</TableCell><TableCell><div className="flex gap-2"><Button type="button" variant="outline" onClick={() => { setRename(key); setRenameValue(key.name); }}>{i18n._({ id: "Rename", message: "Rename" })}</Button><Button type="button" variant="destructive" onClick={() => setRevoke(key)}>{i18n._({ id: "Revoke", message: "Revoke" })}</Button></div></TableCell></TableRow>)}</TableBody></Table>}
        </AsyncState>
      </div>
    </CardContent></Card>
    <CodingComputers personId={person.id} canPair={access.data?.can_create === true} admin={isOwnerOrAdminRole(person.role)} />
    <Card><CardHeader><CardTitle>{i18n._({ id: "Connect a coding tool", message: "Connect a coding tool" })}</CardTitle><CardDescription>{i18n._({ id: "Home installs no coding tool.", message: "Home installs no coding tool." })}</CardDescription></CardHeader><CardContent><div className="flex flex-col gap-3"><p className="text-sm text-muted-foreground">{i18n._({ id: "Home address: {home}/code/v1. Get the model name from GET /code/v1/models. Only use tools you trust with your key.", message: "Home address: {home}/code/v1. Get the model name from GET /code/v1/models. Only use tools you trust with your key.", values: { home } })}</p>{query.data?.keys.some((key) => key.scopes.includes("code")) ? <Collapsible><CollapsibleTrigger render={<Button type="button" variant="outline" />}>{i18n._({ id: "Setup lines for your tool", message: "Setup lines for your tool" })}</CollapsibleTrigger><CollapsibleContent><div className="flex flex-col gap-3 pt-3">{(["OpenCode", "Claude Code", "OpenAI-compatible"] as const).map((tool) => <div key={tool} className="flex flex-col gap-1"><Label>{i18n._({ id: "{tool} · same key", message: "{tool} · same key", values: { tool } })}</Label><Input readOnly value={snippet(tool, `maipai_key_...${query.data?.keys.find((key) => key.scopes.includes("code"))?.hint ?? "abcd"}`)} aria-label={i18n._({ id: "{tool} setup line, key masked", message: "{tool} setup line, key masked", values: { tool } })} /></div>)}</div></CollapsibleContent></Collapsible> : null}</div></CardContent></Card>
    {error ? <StatusCard kind="problem" title={i18n._({ id: "That did not work", message: "That did not work" })} line={error} /> : null}
    <Dialog open={createOpen} onOpenChange={(open) => { if (!open) setName(""); setCreateOpen(open); }}><DialogContent><DialogHeader><DialogTitle>{i18n._({ id: "Create a Coding key", message: "Create a Coding key" })}</DialogTitle><DialogDescription>{i18n._({ id: "Anyone with this key can use Coding as you. If an admin turns Coding off, this key stops working.", message: "Anyone with this key can use Coding as you. If an admin turns Coding off, this key stops working." })}</DialogDescription></DialogHeader><div className="flex flex-col gap-3"><Label htmlFor="coding-key-name">{i18n._({ id: "Name", message: "Name" })}</Label><Input id="coding-key-name" value={name} onChange={(event) => setName(event.target.value)} placeholder={i18n._({ id: "My laptop", message: "My laptop" })} maxLength={60} /><Label htmlFor="coding-key-expiry">{i18n._({ id: "Expires", message: "Expires" })}</Label><Select value={String(expires)} onValueChange={(value) => setExpires(Number(value) as 7 | 30 | 90 | 365)}><SelectTrigger id="coding-key-expiry"><SelectValue /></SelectTrigger><SelectContent><SelectItem value="7">{i18n._({ id: "7 days", message: "7 days" })}</SelectItem><SelectItem value="30">{i18n._({ id: "30 days", message: "30 days" })}</SelectItem>{minor ? null : <><SelectItem value="90">{i18n._({ id: "90 days", message: "90 days" })}</SelectItem><SelectItem value="365">{i18n._({ id: "1 year", message: "1 year" })}</SelectItem></>}</SelectContent></Select></div><DialogFooter><Button type="button" variant="outline" onClick={() => setCreateOpen(false)}>{i18n._({ id: "Cancel", message: "Cancel" })}</Button><Button type="button" disabled={!name.trim()} onClick={() => void create()}>{i18n._({ id: "Create key", message: "Create key" })}</Button></DialogFooter></DialogContent></Dialog>
    <Dialog open={created !== null} onOpenChange={(open) => { if (!open) setCreated(null); }}><DialogContent><DialogHeader><DialogTitle>{i18n._({ id: "Your key is ready", message: "Your key is ready" })}</DialogTitle><DialogDescription>{i18n._({ id: "Copy it now. You will not see it again. Anyone with this key can use Coding as you.", message: "Copy it now. You will not see it again. Anyone with this key can use Coding as you." })}</DialogDescription></DialogHeader>{created ? <div className="flex flex-col gap-3"><p className="text-sm text-muted-foreground">{i18n._({ id: "This key is shown once.", message: "This key is shown once." })}</p><div className="flex gap-2"><Input readOnly value={created.secret} aria-label={i18n._({ id: "New Coding key", message: "New Coding key" })} /><Button type="button" variant="outline" onClick={() => void copy(created.secret)}>{copied ? i18n._({ id: "Copied", message: "Copied" }) : i18n._({ id: "Copy", message: "Copy" })}</Button></div><p className="text-sm">{i18n._({ id: "This is the only key. The tool lines below use this same key.", message: "This is the only key. The tool lines below use this same key." })}</p><Collapsible><CollapsibleTrigger render={<Button type="button" variant="outline" />}>{i18n._({ id: "Setup lines for your tool", message: "Setup lines for your tool" })}</CollapsibleTrigger><CollapsibleContent><div className="flex flex-col gap-3 pt-3">{(["OpenCode", "Claude Code", "OpenAI-compatible"] as const).map((tool) => <div key={tool} className="flex flex-col gap-1"><Label>{i18n._({ id: "{tool} · same key", message: "{tool} · same key", values: { tool } })}</Label><div className="flex gap-2"><Input readOnly value={snippet(tool, created.secret)} aria-label={i18n._({ id: "{tool} setup line", message: "{tool} setup line", values: { tool } })} /><Button type="button" variant="outline" onClick={() => void copy(snippet(tool, created.secret))}>{i18n._({ id: "Copy", message: "Copy" })}</Button></div></div>)}</div></CollapsibleContent></Collapsible></div> : null}<DialogFooter><Button type="button" onClick={() => setCreated(null)}>{i18n._({ id: "Done", message: "Done" })}</Button></DialogFooter></DialogContent></Dialog>
    <Dialog open={rename !== null} onOpenChange={(open) => { if (!open) setRename(null); }}><DialogContent><DialogHeader><DialogTitle>{i18n._({ id: "Rename key", message: "Rename key" })}</DialogTitle></DialogHeader><Label htmlFor="coding-key-rename">{i18n._({ id: "Name", message: "Name" })}</Label><Input id="coding-key-rename" value={renameValue} onChange={(event) => setRenameValue(event.target.value)} /><DialogFooter><Button type="button" variant="outline" onClick={() => setRename(null)}>{i18n._({ id: "Cancel", message: "Cancel" })}</Button><Button type="button" disabled={!renameValue.trim()} onClick={() => { if (rename) void api.renameApiKey(rename.id, renameValue.trim()).then(() => { setRename(null); return refresh(); }).catch((reason: unknown) => setError(messageOf(reason, i18n._({ id: "Could not rename this key.", message: "Could not rename this key." })))); }}>{i18n._({ id: "Save", message: "Save" })}</Button></DialogFooter></DialogContent></Dialog>
    <AlertDialog open={revoke !== null} onOpenChange={(open) => { if (!open) setRevoke(null); }}><AlertDialogContent><AlertDialogHeader><AlertDialogTitle>{i18n._({ id: "Revoke this key?", message: "Revoke this key?" })}</AlertDialogTitle><AlertDialogDescription>{i18n._({ id: "Tools using it will no longer connect to Home.", message: "Tools using it will no longer connect to Home." })}</AlertDialogDescription></AlertDialogHeader><AlertDialogFooter><AlertDialogCancel>{i18n._({ id: "Keep key", message: "Keep key" })}</AlertDialogCancel><AlertDialogAction variant="destructive" onClick={() => { const pending = revoke; setRevoke(null); if (pending) void api.revokeApiKey(pending.id).then(refresh).catch((reason: unknown) => setError(messageOf(reason, i18n._({ id: "Could not revoke this key.", message: "Could not revoke this key." })))); }}>{i18n._({ id: "Revoke", message: "Revoke" })}</AlertDialogAction></AlertDialogFooter></AlertDialogContent></AlertDialog>
  </div>;
}
