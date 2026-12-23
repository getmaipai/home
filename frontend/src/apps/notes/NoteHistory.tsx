import { i18n } from "@lingui/core";
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Button } from "@maipai/ui/src/ui/button";
import { DestructiveConfirm } from "@maipai/ui/src/primitives/DestructiveConfirm";
import { EmptyState } from "@maipai/ui/src/primitives/EmptyState";
import { List } from "@maipai/ui/src/primitives/List";
import { api, type NoteVersion, type NoteVersionEntry } from "@/lib/api";
import { errorLine } from "@/lib/hubReachability";
import { formatDateTime } from "@/lib/format";

/** The open note's saved versions: pick one to read it, then restore it as a new save. Restoring never removes anything from the list. */
export function NoteHistory({ noteId, hash, writable, onBack, onRestored }: { noteId: string; hash: string; writable: boolean; onBack: () => void; onRestored: () => void }) {
  const [picked, setPicked] = useState<NoteVersionEntry | null>(null);
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const history = useQuery({ queryKey: ["notes", "history", noteId], queryFn: () => api.noteHistory(noteId), retry: false });
  const version = useQuery<NoteVersion>({ queryKey: ["notes", "history", noteId, picked?.commit], queryFn: () => api.noteVersion(noteId, picked!.commit), enabled: picked !== null, retry: false });

  const restore = async () => {
    if (!picked) return;
    setBusy(true); setProblem(null);
    try { await api.restoreNote(noteId, { commit: picked.commit, hash }); setAsking(false); onRestored(); }
    catch (error) { setAsking(false); setProblem(`${errorLine(error, i18n._({ id: "Could not restore that version.", message: "Could not restore that version." }))} ${i18n._({ id: "Go back to the note, reload it, then try again.", message: "Go back to the note, reload it, then try again." })}`); }
    finally { setBusy(false); }
  };

  const versions = history.data?.versions ?? [];
  return (
    <div className="flex min-w-0 flex-col gap-3">
      <div className="flex items-center justify-between gap-2">
        <h3 className="m-0 font-medium">{i18n._({ id: "History", message: "History" })}</h3>
        <Button type="button" variant="secondary" onClick={onBack}>{i18n._({ id: "Back to the note", message: "Back to the note" })}</Button>
      </div>
      {history.isLoading ? <p className="text-muted-foreground text-supporting">{i18n._({ id: "Loading the history…", message: "Loading the history…" })}</p>
        : history.isError ? <EmptyState icon="alert-triangle" text={`${errorLine(history.error, i18n._({ id: "Could not load the history of this note.", message: "Could not load the history of this note." }))} ${i18n._({ id: "Check that Home is running, then try again.", message: "Check that Home is running, then try again." })}`} actionLabel={i18n._({ id: "Try again", message: "Try again" })} onAction={() => { void history.refetch(); }} />
        : !versions.length ? <EmptyState icon="history" text={i18n._({ id: "No saved versions yet. Each save of this note adds one here.", message: "No saved versions yet. Each save of this note adds one here." })} />
        : <List items={versions} getKey={(entry) => entry.commit} onSelect={(entry) => { setPicked(entry); setProblem(null); }} isSelected={(entry) => picked?.commit === entry.commit} label={i18n._({ id: "Saved versions", message: "Saved versions" })}
            renderItem={(entry) => <span className="flex min-w-0 flex-col py-1"><span className="font-medium">{formatDateTime(entry.time)}</span><span className="text-muted-foreground truncate text-supporting">{entry.message}</span></span>} />}
      {problem ? <p role="alert" className="text-supporting m-0">{problem}</p> : null}
      {picked ? (
        <section aria-label={i18n._({ id: "Version preview", message: "Version preview" })} className="flex min-w-0 flex-col gap-2">
          {version.isLoading ? <p className="text-muted-foreground text-supporting">{i18n._({ id: "Opening that version…", message: "Opening that version…" })}</p>
            : version.isError ? <p role="alert" className="text-supporting m-0">{`${errorLine(version.error, i18n._({ id: "Could not open that version.", message: "Could not open that version." }))} ${i18n._({ id: "Pick it again from the list.", message: "Pick it again from the list." })}`}</p>
            : version.data ? (
              <>
                <p className="m-0 font-medium">{version.data.title}</p>
                <div data-testid="version-body" className="text-supporting max-h-80 overflow-auto whitespace-pre-wrap break-words rounded-md border p-3">{version.data.body}</div>
                {writable ? <Button type="button" onClick={() => setAsking(true)}>{i18n._({ id: "Restore this version", message: "Restore this version" })}</Button>
                  : <p className="text-muted-foreground m-0 text-supporting">{i18n._({ id: "This note cannot be changed, so an old version cannot be restored. Copy the text into one of your own notes instead.", message: "This note cannot be changed, so an old version cannot be restored. Copy the text into one of your own notes instead." })}</p>}
              </>
            ) : null}
        </section>
      ) : null}
      {asking ? <DestructiveConfirm message={i18n._({ id: "Restore this version?", message: "Restore this version?" })} detail={i18n._({ id: "Your current text stays in history.", message: "Your current text stays in history." })} confirmLabel={i18n._({ id: "Restore", message: "Restore" })} busyLabel={i18n._({ id: "Restoring…", message: "Restoring…" })} cancelLabel={i18n._({ id: "Cancel", message: "Cancel" })} busy={busy} onConfirm={() => void restore()} onCancel={() => setAsking(false)} /> : null}
    </div>
  );
}
