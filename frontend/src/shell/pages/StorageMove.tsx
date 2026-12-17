import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { i18n } from "@lingui/core";
import { StatusCard } from "@maipai/ui/src/elements/status-card";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@maipai/ui/src/dashboard/components/ui/alert-dialog";
import { Button } from "@maipai/ui/src/dashboard/components/ui/button";
import { Checkbox } from "@maipai/ui/src/ui/checkbox";
import { Label } from "@maipai/ui/src/ui/label";
import { Input } from "@maipai/ui/src/dashboard/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@maipai/ui/src/dashboard/components/ui/select";
import { formatBytes } from "@maipai/ui/src/format";
import { api, type StorageLocations, type StorageMovePreflight, type StorageMoveStatus } from "@/lib/api";
import { errorLine } from "@/lib/hubReachability";

type Folder = StorageLocations["classes"][number];
type OldCopy = StorageMoveStatus["oldCopies"][number];

/** DATA-LOCATION-02c: move one folder to another drive: check first, confirm,
 * and afterwards delete the old copy when the hub says that is safe.
 * DATA-LOCATION-02d: a folder that can move with MaiPai running does so (the
 * check says which), and a folder that can download again offers that instead
 * of a copy. */
export function StorageMove({ folders }: { folders: Folder[] }) {
  const client = useQueryClient();
  const [classId, setClassId] = useState("");
  const [to, setTo] = useState("");
  const [plan, setPlan] = useState<StorageMovePreflight | null>(null);
  const [problem, setProblem] = useState("");
  const [busy, setBusy] = useState(false);
  const [confirmMove, setConfirmMove] = useState(false);
  const [started, setStarted] = useState<"offline" | "online" | null>(null);
  const [refetch, setRefetch] = useState(false);
  const [deleting, setDeleting] = useState<OldCopy | null>(null);
  // While a move runs with MaiPai up, the status is read again until it ends.
  const status = useQuery({
    queryKey: ["storage-move"],
    queryFn: () => api.storageMoveStatus(),
    refetchInterval: (query) => (query.state.data?.plan?.state === "running" ? 2_000 : false),
  });
  const titles = new Map(folders.map((folder) => [folder.id, folder.title]));
  const moves = [{ classId, to: to.trim(), ...(refetch ? { refetch: true } : {}) }];
  const refetchable = plan?.sizes.some((size) => size.classId === classId && size.refetchable) ?? false;
  const running = status.data?.plan?.state === "running";
  const failed = (error: unknown) => setProblem(errorLine(error, i18n._({ id: "Home could not do that. Check that Home is running and try again.", message: "Home could not do that. Check that Home is running and try again." })));

  function change(next: () => void) {
    setPlan(null);
    setProblem("");
    next();
  }
  async function check() {
    setBusy(true);
    setProblem("");
    try { setPlan(await api.storageMovePreflight(moves)); }
    catch (error) { failed(error); }
    finally { setBusy(false); }
  }
  async function move() {
    setConfirmMove(false);
    setBusy(true);
    try {
      const result = await api.storageMove(moves);
      setStarted(result.online ? "online" : "offline");
      setPlan(null);
      await client.invalidateQueries({ queryKey: ["storage-move"] });
    } catch (error) { failed(error); }
    finally { setBusy(false); }
  }
  async function deleteOld(copy: OldCopy) {
    setDeleting(null);
    try {
      await api.storageDeleteOldCopy(copy.moveId, copy.classId);
      await client.invalidateQueries({ queryKey: ["storage-move"] });
    } catch (error) { failed(error); }
  }

  return (
    <div className="flex flex-col gap-3">
      <Select value={classId} onValueChange={(value) => change(() => { setClassId(String(value)); setRefetch(false); })}>
        <SelectTrigger aria-label={i18n._({ id: "Folder to move", message: "Folder to move" })}>
          <SelectValue placeholder={i18n._({ id: "Folder to move", message: "Folder to move" })}>{titles.get(classId)}</SelectValue>
        </SelectTrigger>
        <SelectContent>
          {folders.map((folder) => <SelectItem key={folder.id} value={folder.id}>{folder.title}</SelectItem>)}
        </SelectContent>
      </Select>
      <Input value={to} onChange={(event) => change(() => setTo(event.target.value))} aria-label={i18n._({ id: "New folder", message: "New folder" })} placeholder={i18n._({ id: "Full path of the new folder", message: "Full path of the new folder" })} />
      <div className="flex gap-2">
        <Button type="button" disabled={!classId || !to.trim() || busy || running} onClick={() => void check()}>{i18n._({ id: "Check", message: "Check" })}</Button>
        {plan?.ok ? <Button type="button" disabled={busy} onClick={() => setConfirmMove(true)}>{i18n._({ id: "Move", message: "Move" })}</Button> : null}
      </div>
      {problem ? <StatusCard kind="problem" title={i18n._({ id: "That did not work", message: "That did not work" })} line={problem} /> : null}
      {plan && !plan.ok ? (
        <div role="alert" className="flex flex-col gap-1">
          <div>{i18n._({ id: "This move cannot start yet", message: "This move cannot start yet" })}</div>
          {plan.problems.map((line) => <div key={line} className="text-supporting text-muted-foreground">{line}</div>)}
        </div>
      ) : null}
      {refetchable || refetch ? (
        <div className="flex items-center gap-2">
          <Checkbox id="storage-move-refetch" checked={refetch} onCheckedChange={(value) => change(() => setRefetch(value === true))} />
          <Label htmlFor="storage-move-refetch">{i18n._({ id: "Download again instead of copying", message: "Download again instead of copying" })}</Label>
        </div>
      ) : null}
      {plan?.ok ? (
        <div className="text-supporting text-muted-foreground">
          {plan.sizes.map((size) => <div key={size.classId}>{i18n._({ id: "{title}: {size} to {to}", message: "{title}: {size} to {to}", values: { title: size.title, size: formatBytes(size.bytes), to: size.to } })}</div>)}
          {plan.notes.map((note) => <div key={note}>{note}</div>)}
          <div>{plan.online
            ? i18n._({ id: "MaiPai stays on. Only what uses this folder pauses while it moves.", message: "MaiPai stays on. Only what uses this folder pauses while it moves." })
            : i18n._({ id: "MaiPai stops while this folder moves, then starts again by itself.", message: "MaiPai stops while this folder moves, then starts again by itself." })}</div>
        </div>
      ) : null}
      {started === "offline" ? <div className="text-supporting text-muted-foreground">{i18n._({ id: "MaiPai is stopping to move the folder. It starts again by itself; reload this page in a few minutes.", message: "MaiPai is stopping to move the folder. It starts again by itself; reload this page in a few minutes." })}</div> : null}
      {running ? <div role="status" className="text-supporting text-muted-foreground">{i18n._({ id: "Moving the folder now. MaiPai stays on; this page updates when the move is done.", message: "Moving the folder now. MaiPai stays on; this page updates when the move is done." })}</div> : null}
      {started === "online" && !running && status.data?.plan?.state === "proved" ? <div role="status" className="text-supporting text-muted-foreground">{i18n._({ id: "The folder moved. Everything that uses it works from the new folder now.", message: "The folder moved. Everything that uses it works from the new folder now." })}</div> : null}
      {started === "online" && status.data?.plan?.state === "failed" ? <StatusCard kind="problem" title={i18n._({ id: "The move did not finish", message: "The move did not finish" })} line={status.data.plan.message ?? ""} /> : null}
      {(Array.isArray(status.data?.oldCopies) ? status.data.oldCopies : []).map((copy) => (
        <div key={`${copy.moveId}-${copy.classId}`} className="flex flex-col gap-1">
          <div>{i18n._({ id: "Old copy of {title}", message: "Old copy of {title}", values: { title: titles.get(copy.classId) ?? copy.classId } })}</div>
          <div className="text-supporting text-muted-foreground break-all">{copy.path}</div>
          {copy.deletable ? <div><Button type="button" variant="ghost" onClick={() => setDeleting(copy)}>{i18n._({ id: "Delete old copy", message: "Delete old copy" })}</Button></div> : <div className="text-supporting text-muted-foreground">{copy.reason}</div>}
        </div>
      ))}
      <AlertDialog open={confirmMove} onOpenChange={setConfirmMove}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{i18n._({ id: "Move this folder?", message: "Move this folder?" })}</AlertDialogTitle>
            <AlertDialogDescription>{plan?.online
              ? i18n._({ id: "MaiPai stays on and moves the folder. What uses it pauses until the move is done. The old copy stays until you delete it.", message: "MaiPai stays on and moves the folder. What uses it pauses until the move is done. The old copy stays until you delete it." })
              : i18n._({ id: "MaiPai stops, moves the folder and starts again. The old copy stays until you delete it.", message: "MaiPai stops, moves the folder and starts again. The old copy stays until you delete it." })}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{i18n._({ id: "Cancel", message: "Cancel" })}</AlertDialogCancel>
            <AlertDialogAction onClick={() => void move()}>{plan?.online ? i18n._({ id: "Move now", message: "Move now" }) : i18n._({ id: "Move and restart", message: "Move and restart" })}</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      <AlertDialog open={deleting !== null} onOpenChange={(open) => { if (!open) setDeleting(null); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{i18n._({ id: "Delete the old copy?", message: "Delete the old copy?" })}</AlertDialogTitle>
            <AlertDialogDescription>{i18n._({ id: "This removes the files at {path} for good. The new folder is not touched.", message: "This removes the files at {path} for good. The new folder is not touched.", values: { path: deleting?.path ?? "" } })}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{i18n._({ id: "Keep it", message: "Keep it" })}</AlertDialogCancel>
            <AlertDialogAction variant="destructive" onClick={() => { if (deleting) void deleteOld(deleting); }}>{i18n._({ id: "Delete old copy", message: "Delete old copy" })}</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
