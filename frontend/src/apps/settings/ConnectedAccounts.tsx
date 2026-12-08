import { i18n } from "@lingui/core";
import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Badge } from "@maipai/ui/src/ui/badge";
import { Button } from "@maipai/ui/src/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@maipai/ui/src/ui/dialog";
import { Input } from "@maipai/ui/src/ui/input";
import { Label } from "@maipai/ui/src/ui/label";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@maipai/ui/src/dashboard/components/ui/alert-dialog";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@maipai/ui/src/dashboard/components/ui/card";
import { Item, ItemActions, ItemContent, ItemDescription, ItemGroup, ItemSeparator, ItemTitle } from "@maipai/ui/src/dashboard/components/ui/item";
import { AsyncState } from "@maipai/ui/src/primitives/AsyncState";
import type { Roster } from "@/lib/api";
import { errorLine } from "@/lib/hubReachability";
import { accountsApi, providerName, statusLine, verbWords, type AccountStatus, type LinkedAccount } from "@/apps/settings/accountsApi";

const LINKED_ACCOUNTS = ["linked-accounts"] as const;
/** A revoked row stays out of the list: Home already dropped its copy of the secret. */
const isRevoked = (account: LinkedAccount): boolean => account.status === "revoked";
/** A failed or expired sign-in needs a new password before Home can read again. */
const needsNewSecret = (status: AccountStatus): boolean => status === "failing" || status === "expired";
const badgeVariant = (status: AccountStatus): "secondary" | "destructive" | "outline" => status === "active" ? "secondary" : needsNewSecret(status) ? "destructive" : "outline";
const line = (error: unknown, fallback: string): string => errorLine(error, fallback);

/** Settings > My account > Connected accounts. The hub keeps the only copy of each secret; this view never sees one. */
export function ConnectedAccountsSettings({ person }: { person: Pick<Roster, "id" | "role"> }) {
  const client = useQueryClient();
  const query = useQuery({ queryKey: LINKED_ACCOUNTS, queryFn: accountsApi.list });
  const [replacing, setReplacing] = useState<LinkedAccount | null>(null);
  const [secret, setSecret] = useState("");
  const [disconnecting, setDisconnecting] = useState<LinkedAccount | null>(null);
  const [error, setError] = useState<string | null>(null);
  const refresh = () => client.invalidateQueries({ queryKey: LINKED_ACCOUNTS });
  const replace = async () => {
    const account = replacing;
    if (!account) return;
    setError(null);
    try {
      await accountsApi.replace(account.id, secret.trim());
      setReplacing(null);
      setSecret("");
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
  // ACCT-UI-02 D2: the link form goes here, under the card title and above this list.
  return <div className="flex flex-col gap-4">
    <Card><CardHeader><CardTitle>{i18n._({ id: "Connected accounts", message: "Connected accounts" })}</CardTitle><CardDescription>{i18n._({ id: "Link your own mail and calendar so Home can answer questions about them. Home keeps no copy of your mail. Your password is stored encrypted and is never shown again.", message: "Link your own mail and calendar so Home can answer questions about them. Home keeps no copy of your mail. Your password is stored encrypted and is never shown again." })}</CardDescription></CardHeader><CardContent>
      <div className="flex flex-col gap-3">
        <AsyncState data={query.data?.accounts.filter((account) => !isRevoked(account))} error={query.isError} isFetching={query.isFetching} onRetry={() => void query.refetch()} errorMessage={i18n._({ id: "Could not load your connected accounts.", message: "Could not load your connected accounts." })} loadingLabel={i18n._({ id: "Loading connected accounts", message: "Loading connected accounts" })} isEmpty={(rows) => rows.length === 0} emptyText={i18n._({ id: "No accounts linked yet.", message: "No accounts linked yet." })}>
          {(rows) => <ItemGroup variant="card" aria-label={i18n._({ id: "Connected accounts", message: "Connected accounts" })}>{rows.map((account, index) => <Item key={`${person.id}:${account.id}`}>
            <ItemContent>
              <ItemTitle>{account.label || account.account} <Badge variant={badgeVariant(account.status)}>{statusLine(account.status)}</Badge></ItemTitle>
              <ItemDescription>{i18n._({ id: "{provider} · {account} · {verbs}", message: "{provider} · {account} · {verbs}", values: { provider: providerName(account.provider), account: account.account, verbs: verbWords(account.verbs) } })}</ItemDescription>
              {needsNewSecret(account.status) ? <ItemDescription>{i18n._({ id: "Replace the password to link it again.", message: "Replace the password to link it again." })}</ItemDescription> : null}
            </ItemContent>
            <ItemActions>
              {account.auth === "password" ? <Button type="button" variant="outline" onClick={() => { setError(null); setSecret(""); setReplacing(account); }}>{i18n._({ id: "Replace password", message: "Replace password" })}</Button> : null}
              <Button type="button" variant="outline" onClick={() => { setError(null); setDisconnecting(account); }}>{i18n._({ id: "Disconnect", message: "Disconnect" })}</Button>
            </ItemActions>
            {index < rows.length - 1 ? <ItemSeparator variant="inset" /> : null}
          </Item>)}</ItemGroup>}
        </AsyncState>
        {error ? <p role="alert" className="text-supporting text-muted-foreground">{error}</p> : null}
      </div>
    </CardContent></Card>
    <Dialog open={replacing !== null} onOpenChange={(open) => { if (!open) { setReplacing(null); setSecret(""); } }}>
      <DialogContent><DialogHeader><DialogTitle>{i18n._({ id: "Replace password", message: "Replace password" })}</DialogTitle><DialogDescription>{i18n._({ id: "Home checks the new password with {provider} before it saves it. Nothing you type here is shown again.", message: "Home checks the new password with {provider} before it saves it. Nothing you type here is shown again.", values: { provider: replacing ? providerName(replacing.provider) : "" } })}</DialogDescription></DialogHeader>
        <div className="flex flex-col gap-3"><Label htmlFor="linked-account-secret">{i18n._({ id: "Password", message: "Password" })}</Label><Input id="linked-account-secret" type="password" autoComplete="off" value={secret} onChange={(event) => setSecret(event.target.value)} /></div>
        <DialogFooter><Button type="button" variant="outline" onClick={() => { setReplacing(null); setSecret(""); }}>{i18n._({ id: "Cancel", message: "Cancel" })}</Button><Button type="button" disabled={!secret.trim()} onClick={() => void replace()}>{i18n._({ id: "Save password", message: "Save password" })}</Button></DialogFooter></DialogContent>
    </Dialog>
    <AlertDialog open={disconnecting !== null} onOpenChange={(open) => { if (!open) setDisconnecting(null); }}>
      <AlertDialogContent><AlertDialogHeader><AlertDialogTitle>{i18n._({ id: "Disconnect this account?", message: "Disconnect this account?" })}</AlertDialogTitle><AlertDialogDescription>{disconnecting ? i18n._({ id: "Home will delete the saved password or token now. To also remove Home's access at {provider}, open your {provider} account security page and remove MaiPai.", message: "Home will delete the saved password or token now. To also remove Home's access at {provider}, open your {provider} account security page and remove MaiPai.", values: { provider: providerName(disconnecting.provider) } }) : null}</AlertDialogDescription></AlertDialogHeader>
        <AlertDialogFooter><AlertDialogCancel>{i18n._({ id: "Keep it", message: "Keep it" })}</AlertDialogCancel><AlertDialogAction variant="destructive" onClick={() => void disconnect()}>{i18n._({ id: "Disconnect", message: "Disconnect" })}</AlertDialogAction></AlertDialogFooter></AlertDialogContent>
    </AlertDialog>
  </div>;
}
