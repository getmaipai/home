import { i18n } from "@lingui/core";
import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { AsyncState } from "@maipai/ui/src/primitives/AsyncState";
import { StatusCard } from "@maipai/ui/src/elements/status-card";
import { Switch } from "@maipai/ui/src/ui/switch";
import { Item, ItemActions, ItemContent, ItemDescription, ItemGroup, ItemTitle } from "@maipai/ui/src/dashboard/components/ui/item";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@maipai/ui/src/dashboard/components/ui/alert-dialog";
import { PlainSection } from "@/apps/settings/PlainSection";
import { api, type NotesFolder } from "@/lib/api";
import { errorLine } from "@/lib/hubReachability";

const KEY = ["notes-folders"] as const;
const folderName = (folder: NotesFolder) => folder.scope === "household" ? i18n._({ id: "Household notes", message: "Household notes" }) : i18n._({ id: "{name}'s notes", message: "{name}'s notes", values: { name: folder.ownerDisplayName ?? "" } });
const keyOf = (folder: NotesFolder) => `${folder.scope}:${folder.ownerPersonId ?? ""}`;
const confirmText = (folder: NotesFolder) => folder.scope === "household"
  ? i18n._({ id: "Nobody, including the admins, can save or import notes in the household notes until you turn this off.", message: "Nobody, including the admins, can save or import notes in the household notes until you turn this off." })
  : i18n._({ id: "Nobody, including {name}, can save or import notes there until you turn this off.", message: "Nobody, including {name}, can save or import notes there until you turn this off.", values: { name: folder.ownerDisplayName ?? "" } });

/** HOME-08: an owner or admin makes a notes folder (the household's or one person's) a read-only source. Home only lists counts, never note content. */
export function NotesFoldersSection() {
  const queryClient = useQueryClient();
  const query = useQuery({ queryKey: KEY, queryFn: api.notesFolders });
  const [asking, setAsking] = useState<NotesFolder | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);

  async function change(folder: NotesFolder, readOnly: boolean) {
    setBusy(keyOf(folder)); setProblem(null); setAsking(null);
    try { await api.setNotesFolderReadOnly(folder, readOnly); await queryClient.invalidateQueries({ queryKey: KEY }); }
    catch (cause) { setProblem(errorLine(cause, i18n._({ id: "The folder could not be changed. Reload the page and try again.", message: "The folder could not be changed. Reload the page and try again." }))); }
    finally { setBusy(null); }
  }

  return (
    <PlainSection heading={i18n._({ id: "Notes folders", message: "Notes folders" })}>
      <p className="text-body text-muted-foreground">{i18n._({ id: "A read-only notes folder keeps its notes as they are. Nobody can save, add or import notes into it until you turn this off.", message: "A read-only notes folder keeps its notes as they are. Nobody can save, add or import notes into it until you turn this off." })}</p>
      {problem ? <StatusCard kind="problem" title={i18n._({ id: "That did not work", message: "That did not work" })} line={problem} /> : null}
      <AsyncState
        data={query.data}
        error={query.isError}
        isFetching={query.isFetching}
        onRetry={() => query.refetch()}
        errorMessage={errorLine(query.error, i18n._({ id: "The notes folders did not load. Check that Home is running, then reload this page.", message: "The notes folders did not load. Check that Home is running, then reload this page." }))}
        loadingLabel={i18n._({ id: "Loading notes folders", message: "Loading notes folders" })}
      >
        {(data: { vaults: NotesFolder[] }) => (
        <ItemGroup variant="card" aria-label={i18n._({ id: "Notes folders", message: "Notes folders" })}>
          {(data.vaults ?? []).map((folder) => (
            <Item key={keyOf(folder)}>
              <ItemContent>
                <ItemTitle>{folder.scope === "household" ? i18n._({ id: "Household notes", message: "Household notes" }) : folder.ownerDisplayName}</ItemTitle>
                <ItemDescription clamp={false}>{i18n._({ id: folder.noteCount === 1 ? "1 note" : "{count} notes", message: folder.noteCount === 1 ? "1 note" : "{count} notes", values: { count: folder.noteCount } })}{folder.readOnly ? ` · ${i18n._({ id: "Read-only", message: "Read-only" })}` : ""}</ItemDescription>
              </ItemContent>
              <ItemActions>
                <Switch checked={folder.readOnly} disabled={busy === keyOf(folder)} aria-label={i18n._({ id: "{folder} are read-only", message: "{folder} are read-only", values: { folder: folderName(folder) } })} onCheckedChange={(next) => next ? setAsking(folder) : void change(folder, false)} />
              </ItemActions>
            </Item>
          ))}
        </ItemGroup>
        )}
      </AsyncState>
      <AlertDialog open={asking !== null} onOpenChange={(open) => { if (!open) setAsking(null); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{asking ? (asking.scope === "household" ? i18n._({ id: "Make the household notes read-only?", message: "Make the household notes read-only?" }) : i18n._({ id: "Make {name}'s notes read-only?", message: "Make {name}'s notes read-only?", values: { name: asking.ownerDisplayName ?? "" } })) : ""}</AlertDialogTitle>
            <AlertDialogDescription>{asking ? confirmText(asking) : ""}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{i18n._({ id: "Keep it writable", message: "Keep it writable" })}</AlertDialogCancel>
            <AlertDialogAction onClick={() => asking && void change(asking, true)}>{i18n._({ id: "Make read-only", message: "Make read-only" })}</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </PlainSection>
  );
}
