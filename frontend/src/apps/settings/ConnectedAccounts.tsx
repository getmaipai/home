import { i18n } from "@lingui/core";
import { useCallback, useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Badge } from "@maipai/ui/src/ui/badge";
import { Button } from "@maipai/ui/src/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@maipai/ui/src/ui/dialog";
import { Input } from "@maipai/ui/src/ui/input";
import { Label } from "@maipai/ui/src/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@maipai/ui/src/ui/select";
import { Switch } from "@maipai/ui/src/ui/switch";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@maipai/ui/src/dashboard/components/ui/alert-dialog";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@maipai/ui/src/dashboard/components/ui/card";
import { Item, ItemActions, ItemContent, ItemDescription, ItemGroup, ItemSeparator, ItemTitle } from "@maipai/ui/src/dashboard/components/ui/item";
import { AsyncState } from "@maipai/ui/src/primitives/AsyncState";
import type { Roster } from "@/lib/api";
import { errorLine } from "@/lib/hubReachability";
import { accountsApi, PROVIDERS, providerInfo, providerName, statusLine, verbWords, type AccountStatus, type AccountVerb, type LinkedAccount, type ProviderId } from "@/apps/settings/accountsApi";

const LINKED_ACCOUNTS = ["linked-accounts"] as const;
/** A revoked row stays out of the list: Home already dropped its copy of the secret. */
const isRevoked = (account: LinkedAccount): boolean => account.status === "revoked";
/** A failed or expired sign-in needs a new password before Home can read again. */
const needsNewSecret = (status: AccountStatus): boolean => status === "failing" || status === "expired";
const badgeVariant = (status: AccountStatus): "secondary" | "destructive" | "outline" => status === "active" ? "secondary" : needsNewSecret(status) ? "destructive" : "outline";
const line = (error: unknown, fallback: string): string => errorLine(error, fallback);
/** The six switches the link form draws, in the order a person reads them. Every provider Home can link has a CardDAV
 * or Graph contacts path (carddavPresetFor covers icloud, fastmail and google; microsoft uses Graph), so all six show. */
const VERB_ROWS: { verb: AccountVerb; label: string }[] = [
  { verb: "mail_read", label: "Read mail" },
  { verb: "mail_send", label: "Send mail" },
  { verb: "calendar_read", label: "Read calendar" },
  { verb: "calendar_write", label: "Change calendar" },
  { verb: "contacts_read", label: "Read contacts" },
  { verb: "contacts_write", label: "Change contacts" },
];

/** Settings > My account > Connected accounts. The hub keeps the only copy of each secret; this view never sees one. */
export function ConnectedAccountsSettings({ person }: { person: Pick<Roster, "id" | "role"> }) {
  const client = useQueryClient();
  const query = useQuery({ queryKey: LINKED_ACCOUNTS, queryFn: accountsApi.list });
  const [replacing, setReplacing] = useState<LinkedAccount | null>(null);
  const [replaceSecret, setReplaceSecret] = useState("");
  const [disconnecting, setDisconnecting] = useState<LinkedAccount | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [provider, setProvider] = useState<ProviderId>("icloud");
  const [address, setAddress] = useState("");
  const [name, setName] = useState("");
  const [secret, setSecret] = useState("");
  const [verbs, setVerbs] = useState<Set<AccountVerb>>(() => new Set<AccountVerb>(["mail_read"]));
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [device, setDevice] = useState<{ handle: string; userCode: string; verificationUri: string } | null>(null);
  const info = providerInfo(provider);
  const refresh = useCallback(async () => {
    await client.invalidateQueries({ queryKey: LINKED_ACCOUNTS });
  }, [client]);
  const replace = async () => {
    const account = replacing;
    if (!account) return;
    setError(null);
    try {
      await accountsApi.replace(account.id, replaceSecret.trim());
      setReplacing(null);
      setReplaceSecret("");
      await refresh();
    } catch (reason) {
      setError(line(reason, i18n._({ id: "Home could not save the new password. Try again.", message: "Home could not save the new password. Try again." })));
      await refresh().catch(() => undefined);
    }
  };
  const disconnect = async () => {
    const account = disconnecting;
    if (!account) return;
    setDisconnecting(null);
    setError(null);
    try {
      await accountsApi.disconnect(account.id);
      await refresh();
    } catch (reason) {
      setError(line(reason, i18n._({ id: "Home could not unlink this account. Try again.", message: "Home could not unlink this account. Try again." })));
      await refresh().catch(() => undefined);
    }
  };
  const toggleVerb = (verb: AccountVerb, on: boolean) => setVerbs((current) => {
    const next = new Set(current);
    if (on) next.add(verb); else next.delete(verb);
    return next;
  });
  const updateAccountVerb = async (account: LinkedAccount, verb: AccountVerb, on: boolean) => {
    const next = new Set(account.verbs);
    if (on) next.add(verb); else next.delete(verb);
    if (next.size === 0) return;
    setError(null);
    try {
      await accountsApi.setVerbs(account.id, [...next]);
      await refresh();
    } catch {
      setError(i18n._({ id: "Home could not update this account. Try again.", message: "Home could not update this account. Try again." }));
    }
  };
  const linkAccount = async () => {
    setBusy(true);
    setError(null);
    try {
      await accountsApi.link({ provider, account: address.trim(), label: name.trim() || undefined, secret: secret.trim(), verbs: [...verbs] });
      await refresh();
    } catch (reason) {
      setError(line(reason, i18n._({ id: "Home could not link this account. Check the address and the password, then try again.", message: "Home could not link this account. Check the address and the password, then try again." })));
    } finally { setSecret(""); setBusy(false); }
  };
  const connectGoogle = async () => {
    setBusy(true);
    setError(null);
    setNote(null);
    try {
      const started = await accountsApi.oauthStart({ provider: "google", account: address.trim(), label: name.trim() || undefined, verbs: [...verbs] });
      window.open(started.url, "_blank", "noopener");
      setNote(i18n._({ id: "Finish signing in in the new tab, then press Refresh list.", message: "Finish signing in in the new tab, then press Refresh list." }));
    } catch (reason) {
      setError(line(reason, i18n._({ id: "Home could not start the Google sign-in. Try again.", message: "Home could not start the Google sign-in. Try again." })));
    } finally { setBusy(false); }
  };
  const connectMicrosoft = async () => {
    setBusy(true);
    setError(null);
    setNote(null);
    try {
      const started = await accountsApi.deviceStart({ account: address.trim(), label: name.trim() || undefined, verbs: [...verbs] });
      setDevice({ handle: started.handle, userCode: started.userCode, verificationUri: started.verificationUri });
    } catch (reason) {
      setError(line(reason, i18n._({ id: "Home could not start the Microsoft sign-in. Try again.", message: "Home could not start the Microsoft sign-in. Try again." })));
    } finally { setBusy(false); }
  };
  // The device sign-in finishes in the person's own browser, so Home asks the hub every five seconds until it lands.
  useEffect(() => {
    const handle = device?.handle;
    if (!handle) return;
    const timer = setInterval(() => {
      void (async () => {
        try {
          const answer = await accountsApi.devicePoll(handle);
          if (answer.status !== "linked") return;
          setDevice(null);
          setNote(i18n._({ id: "Signed in. The list is up to date.", message: "Signed in. The list is up to date." }));
          await refresh();
        } catch (reason) {
          setDevice(null);
          setError(line(reason, i18n._({ id: "Home could not check the sign-in. Press Connect Microsoft to try again.", message: "Home could not check the sign-in. Press Connect Microsoft to try again." })));
        }
      })();
    }, 5000);
    return () => clearInterval(timer);
  }, [device, refresh]);
  return <div className="flex flex-col gap-4">
    <Card><CardHeader><CardTitle>{i18n._({ id: "Connected accounts", message: "Connected accounts" })}</CardTitle><CardDescription>{i18n._({ id: "Link your own mail and calendar so Home can answer questions about them. Home keeps no copy of your mail. Your password is stored encrypted and is never shown again.", message: "Link your own mail and calendar so Home can answer questions about them. Home keeps no copy of your mail. Your password is stored encrypted and is never shown again." })}</CardDescription></CardHeader><CardContent>
      <div className="flex flex-col gap-3">
        <AsyncState data={query.data?.accounts.filter((account) => !isRevoked(account))} error={query.isError} isFetching={query.isFetching} onRetry={() => void query.refetch()} errorMessage={i18n._({ id: "Could not load your connected accounts.", message: "Could not load your connected accounts." })} loadingLabel={i18n._({ id: "Loading connected accounts", message: "Loading connected accounts" })} isEmpty={(rows) => rows.length === 0} emptyText={i18n._({ id: "No accounts linked yet.", message: "No accounts linked yet." })}>
          {(rows) => <ItemGroup variant="card" aria-label={i18n._({ id: "Connected accounts", message: "Connected accounts" })}>{rows.map((account, index) => <Item key={`${person.id}:${account.id}`}>
            <ItemContent>
              <ItemTitle>{account.label || account.account} <Badge variant={badgeVariant(account.status)}>{statusLine(account.status)}</Badge></ItemTitle>
              <ItemDescription>{account.auth === "password" ? `${providerName(account.provider)} · ${account.account}` : i18n._({ id: "{provider} · {account} · {verbs}", message: "{provider} · {account} · {verbs}", values: { provider: providerName(account.provider), account: account.account, verbs: verbWords(account.verbs) } })}</ItemDescription>
              {needsNewSecret(account.status) ? <ItemDescription>{i18n._({ id: "Replace the password to link it again.", message: "Replace the password to link it again." })}</ItemDescription> : null}
              {account.auth === "password" ? <div className="flex flex-col gap-2">
                {VERB_ROWS.map((row) => <div key={row.verb} className="flex items-center gap-2">
                  <Switch id={`account-${account.id}-verb-${row.verb}`} checked={account.verbs.includes(row.verb)} disabled={account.verbs.length === 1 && account.verbs.includes(row.verb)} onCheckedChange={(on) => void updateAccountVerb(account, row.verb, on === true)} />
                  <Label htmlFor={`account-${account.id}-verb-${row.verb}`}>{i18n._({ id: row.label, message: row.label })}</Label>
                </div>)}
              </div> : null}
            </ItemContent>
            <ItemActions>
              {account.auth === "password" ? <Button type="button" variant="outline" onClick={() => { setError(null); setReplaceSecret(""); setReplacing(account); }}>{i18n._({ id: "Replace password", message: "Replace password" })}</Button> : needsNewSecret(account.status) ? <Button type="button" variant="outline" onClick={() => { setError(null); setProvider(account.provider as ProviderId); setAddress(account.account); }}>{i18n._({ id: "Reconnect", message: "Reconnect" })}</Button> : null}
              <Button type="button" variant="outline" onClick={() => { setError(null); setDisconnecting(account); }}>{i18n._({ id: "Disconnect", message: "Disconnect" })}</Button>
            </ItemActions>
            {index < rows.length - 1 ? <ItemSeparator variant="inset" /> : null}
          </Item>)}</ItemGroup>}
        </AsyncState>
        {error ? <p role="alert" className="text-supporting text-muted-foreground">{error}</p> : null}
      </div>
    </CardContent></Card>
    <Card><CardHeader><CardTitle>{i18n._({ id: "Link an account", message: "Link an account" })}</CardTitle></CardHeader><CardContent>
      <div className="flex flex-col gap-3">
        <Label htmlFor="linked-provider">{i18n._({ id: "Provider", message: "Provider" })}</Label>
        <Select value={provider} onValueChange={(value) => setProvider(value as ProviderId)}>
          <SelectTrigger id="linked-provider"><SelectValue /></SelectTrigger>
          <SelectContent>{(Object.keys(PROVIDERS) as ProviderId[]).map((id) => <SelectItem key={id} value={id}>{providerInfo(id).name}</SelectItem>)}</SelectContent>
        </Select>
        <Label htmlFor="linked-address">{i18n._({ id: "Address", message: "Address" })}</Label>
        <Input id="linked-address" type="email" value={address} onChange={(event) => setAddress(event.target.value)} />
        <Label htmlFor="linked-name">{i18n._({ id: "Name (optional)", message: "Name (optional)" })}</Label>
        <Input id="linked-name" value={name} onChange={(event) => setName(event.target.value)} />
        {info.auth === "password" ? <>
          <Label htmlFor="linked-secret">{i18n._({ id: "App password", message: "App password" })}</Label>
          <Input id="linked-secret" type="password" autoComplete="off" value={secret} onChange={(event) => setSecret(event.target.value)} />
          {info.steps.length ? <ol className="list-decimal space-y-1 pl-5 text-supporting">{info.steps.map((step) => <li key={step}>{step}</li>)}</ol> : null}
        </> : null}
        <div className="flex flex-col gap-2">
          {VERB_ROWS.map((row) => <div key={row.verb} className="flex items-center gap-2">
            <Switch id={`linked-verb-${row.verb}`} checked={verbs.has(row.verb)} onCheckedChange={(on) => toggleVerb(row.verb, on === true)} />
            <Label htmlFor={`linked-verb-${row.verb}`}>{i18n._({ id: row.label, message: row.label })}</Label>
          </div>)}
        </div>
        <p className="text-supporting text-muted-foreground">{i18n._({ id: "An app password and Google's mail permission are all or nothing. Home cannot limit them at the provider, so Home enforces these switches itself.", message: "An app password and Google's mail permission are all or nothing. Home cannot limit them at the provider, so Home enforces these switches itself." })}</p>
        {provider === "google" ? <div><Button type="button" disabled={busy || address.trim() === "" || verbs.size === 0} onClick={() => void connectGoogle()}>{i18n._({ id: "Connect Google", message: "Connect Google" })}</Button></div> : null}
        {provider === "microsoft" ? <div><Button type="button" disabled={busy || address.trim() === "" || verbs.size === 0} onClick={() => void connectMicrosoft()}>{i18n._({ id: "Connect Microsoft", message: "Connect Microsoft" })}</Button></div> : null}
        {info.auth === "password" ? <div><Button type="button" disabled={busy || address.trim() === "" || secret.trim() === "" || verbs.size === 0} onClick={() => void linkAccount()}>{i18n._({ id: "Link account", message: "Link account" })}</Button></div> : null}
        {note ? <p role="status" className="text-supporting text-muted-foreground">{note}</p> : null}
        {device ? <div className="flex flex-col gap-2">
          <p className="text-row">{i18n._({ id: "Go to {verificationUri} and enter {userCode}.", message: "Go to {verificationUri} and enter {userCode}.", values: { verificationUri: device.verificationUri, userCode: device.userCode } })}</p>
          <div><Button type="button" variant="outline" onClick={() => void refresh()}>{i18n._({ id: "Refresh list", message: "Refresh list" })}</Button></div>
        </div> : null}
        {provider === "google" && note ? <div><Button type="button" variant="outline" onClick={() => void refresh()}>{i18n._({ id: "Refresh list", message: "Refresh list" })}</Button></div> : null}
      </div>
    </CardContent></Card>
    <Dialog open={replacing !== null} onOpenChange={(open) => { if (!open) { setReplacing(null); setReplaceSecret(""); } }}>
      <DialogContent><DialogHeader><DialogTitle>{i18n._({ id: "Replace password", message: "Replace password" })}</DialogTitle><DialogDescription>{i18n._({ id: "Home checks the new password with {provider} before it saves it. Nothing you type here is shown again.", message: "Home checks the new password with {provider} before it saves it. Nothing you type here is shown again.", values: { provider: replacing ? providerName(replacing.provider) : "" } })}</DialogDescription></DialogHeader>
        <div className="flex flex-col gap-3"><Label htmlFor="linked-account-secret">{i18n._({ id: "Password", message: "Password" })}</Label><Input id="linked-account-secret" type="password" autoComplete="off" value={replaceSecret} onChange={(event) => setReplaceSecret(event.target.value)} /></div>
        <DialogFooter><Button type="button" variant="outline" onClick={() => { setReplacing(null); setReplaceSecret(""); }}>{i18n._({ id: "Cancel", message: "Cancel" })}</Button><Button type="button" disabled={!replaceSecret.trim()} onClick={() => void replace()}>{i18n._({ id: "Save password", message: "Save password" })}</Button></DialogFooter></DialogContent>
    </Dialog>
    <AlertDialog open={disconnecting !== null} onOpenChange={(open) => { if (!open) setDisconnecting(null); }}>
      <AlertDialogContent><AlertDialogHeader><AlertDialogTitle>{i18n._({ id: "Disconnect this account?", message: "Disconnect this account?" })}</AlertDialogTitle><AlertDialogDescription>{disconnecting ? i18n._({ id: "Home will delete the saved password or token now. To also remove Home's access at {provider}, open your {provider} account security page and remove MaiPai.", message: "Home will delete the saved password or token now. To also remove Home's access at {provider}, open your {provider} account security page and remove MaiPai.", values: { provider: providerName(disconnecting.provider) } }) : null}</AlertDialogDescription></AlertDialogHeader>
        <AlertDialogFooter><AlertDialogCancel>{i18n._({ id: "Keep it", message: "Keep it" })}</AlertDialogCancel><AlertDialogAction variant="destructive" onClick={() => void disconnect()}>{i18n._({ id: "Disconnect", message: "Disconnect" })}</AlertDialogAction></AlertDialogFooter></AlertDialogContent>
    </AlertDialog>
  </div>;
}
