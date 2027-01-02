// Settings > My account > Coding: the computers the agent may work on for this person. An admin pairs one; the folders it offers are chosen on that computer only.
import { i18n } from "@lingui/core";
import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "@maipai/ui/src/ui/button";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@maipai/ui/src/ui/dialog";
import { Input } from "@maipai/ui/src/ui/input";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@maipai/ui/src/dashboard/components/ui/card";
import { Item, ItemActions, ItemContent, ItemDescription, ItemGroup, ItemTitle } from "@maipai/ui/src/dashboard/components/ui/item";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@maipai/ui/src/ui/alert-dialog";
import { AsyncState } from "@maipai/ui/src/primitives/AsyncState";
import { StatusCard } from "@maipai/ui/src/elements/status-card";
import { computersApi, type PairedComputer } from "@/apps/code/codeApi";
import { errorLine } from "@/lib/hubReachability";
import { formatDateTime } from "@/lib/format";
import { CODE_ENVIRONMENTS_KEY } from "@/apps/code/NewSession";

export function CodingComputers({ personId, canPair, admin }: { personId: string; canPair: boolean; admin: boolean }) {
  const client = useQueryClient();
  const [code, setCode] = useState<{ code: string; expires_at: string } | null>(null);
  const [unpair, setUnpair] = useState<PairedComputer | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [rename, setRename] = useState<{ computer: PairedComputer; name: string } | null>(null);
  // While a code is shown the list is asked again, so the computer appears as soon as it pairs.
  const query = useQuery({ queryKey: ["coding-computers"], queryFn: computersApi.list, retry: false, refetchInterval: code ? 3000 : false });
  const failed = (reason: unknown) => setError(errorLine(reason, i18n._({ id: "Home could not do that. Try again.", message: "Home could not do that. Try again." })));
  const makeCode = () => { setError(null); void computersApi.pairingCode().then(setCode).catch(failed); };
  // The sidebar and the session lists name computers from the environments list, so both are read again.
  const saveName = () => {
    const pending = rename; const name = pending?.name.trim();
    if (!pending || !name) return;
    setRename(null); setError(null);
    void computersApi.rename(pending.computer.id, name).then(() => Promise.all([client.invalidateQueries({ queryKey: ["coding-computers"] }), client.invalidateQueries({ queryKey: CODE_ENVIRONMENTS_KEY })])).catch(failed);
  };
  return <>
    <Card><CardHeader><CardTitle>{i18n._({ id: "Your computers", message: "Your computers" })}</CardTitle><CardDescription>{i18n._({ id: "Computers the agent may work on for you. An admin pairs a computer and gives access. The folders are chosen on that computer.", message: "Computers the agent may work on for you. An admin pairs a computer and gives access. The folders are chosen on that computer." })}</CardDescription></CardHeader><CardContent>
    <div className="flex flex-col gap-3">
      {canPair && admin ? <Button type="button" onClick={makeCode}>{i18n._({ id: "Pair a computer", message: "Pair a computer" })}</Button> : null}
      {code ? <p className="text-supporting">{i18n._({ id: "Type this code in the MaiPai helper on that computer: {code}. It works once, until {time}.", message: "Type this code in the MaiPai helper on that computer: {code}. It works once, until {time}.", values: { code: code.code, time: formatDateTime(code.expires_at) } })}</p> : null}
      <AsyncState data={query.data} error={query.isError} isFetching={query.isFetching} onRetry={() => void query.refetch()} errorMessage={i18n._({ id: "Could not load your computers.", message: "Could not load your computers." })} loadingLabel={i18n._({ id: "Loading your computers", message: "Loading your computers" })}>
        {(computers) => computers.length === 0 ? <p className="text-supporting text-muted-foreground">{i18n._({ id: "You have no computers yet. Ask an admin to give you one.", message: "You have no computers yet. Ask an admin to give you one." })}</p> : <ItemGroup variant="card" aria-label={i18n._({ id: "Your computers", message: "Your computers" })}>{computers.map((computer) => <Item key={computer.id}>
          <ItemContent><ItemTitle>{computer.name}</ItemTitle><ItemDescription>{computer.online ? i18n._({ id: "Connected", message: "Connected" }) : i18n._({ id: "Not connected", message: "Not connected" })}{computer.folders.length ? ` · ${computer.folders.join(", ")}` : ""}</ItemDescription></ItemContent>
          {admin || computer.person_id === personId ? <ItemActions><Button type="button" variant="outline" onClick={() => setRename({ computer, name: computer.name })}>{i18n._({ id: "Rename", message: "Rename" })}</Button><Button type="button" variant="outline" onClick={() => setUnpair(computer)}>{i18n._({ id: "Unpair", message: "Unpair" })}</Button></ItemActions> : null}
        </Item>)}</ItemGroup>}
      </AsyncState>
      {error ? <StatusCard kind="problem" title={i18n._({ id: "That did not work", message: "That did not work" })} line={error} /> : null}
    </div></CardContent></Card>
    <Dialog open={rename !== null} onOpenChange={(open) => { if (!open) setRename(null); }}><DialogContent aria-describedby={undefined}>
      <DialogHeader><DialogTitle>{i18n._({ id: "Rename this computer", message: "Rename this computer" })}</DialogTitle></DialogHeader>
      <form className="flex flex-col gap-3" onSubmit={(event) => { event.preventDefault(); saveName(); }}>
        <Input aria-label={i18n._({ id: "Computer name", message: "Computer name" })} maxLength={60} value={rename?.name ?? ""} onChange={(event) => { const name = event.target.value; setRename((was) => was ? { ...was, name } : was); }} />
        <DialogFooter><Button type="button" variant="outline" onClick={() => setRename(null)}>{i18n._({ id: "Cancel", message: "Cancel" })}</Button><Button type="submit" disabled={!rename?.name.trim()}>{i18n._({ id: "Save", message: "Save" })}</Button></DialogFooter>
      </form>
    </DialogContent></Dialog>
    <AlertDialog open={unpair !== null} onOpenChange={(open) => { if (!open) setUnpair(null); }}><AlertDialogContent><AlertDialogHeader><AlertDialogTitle>{i18n._({ id: "Unpair this computer?", message: "Unpair this computer?" })}</AlertDialogTitle><AlertDialogDescription>{i18n._({ id: "It stops at once and needs a new code to connect again.", message: "It stops at once and needs a new code to connect again." })}</AlertDialogDescription></AlertDialogHeader><AlertDialogFooter><AlertDialogCancel>{i18n._({ id: "Cancel", message: "Cancel" })}</AlertDialogCancel><AlertDialogAction variant="destructive" onClick={() => { const pending = unpair; setUnpair(null); if (pending) void computersApi.unpair(pending.id).then(() => client.invalidateQueries({ queryKey: ["coding-computers"] })).catch(failed); }}>{i18n._({ id: "Unpair", message: "Unpair" })}</AlertDialogAction></AlertDialogFooter></AlertDialogContent></AlertDialog>
  </>;
}
