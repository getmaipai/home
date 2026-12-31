import { useState } from "react";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@maipai/ui/src/ui/dialog";
import { UndoPreview } from "./UndoPreview";
import { i18n } from "@lingui/core";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { threadContext } from "./threadContext";
import { codeApi, type CodeSession } from "./codeApi";
import { codeErrorLine } from "./codeShared";
import { activityOf, changesTabTarget, type SessionActivity } from "./codeTranscript";
import type { CodeMessage } from "./codeApi";
import { ChangesTab, FilesTab, NotesTab } from "./SessionTabs";
import { ProgressTab } from "@/apps/progress/ProgressTab";
import { showWaiting } from "@/apps/progress/progressEvents";
import { ActivityTab } from "./ActivityTab";

export function useCodingPanel(sessionId: string, messages: CodeMessage[] = []) {
  const queryClient = useQueryClient();
  const view = useQuery({ queryKey: ["code-session", sessionId], queryFn: () => codeApi.view(sessionId), retry: false, refetchInterval: false });
  const session = view.data?.session;
  const storage = useQuery({ queryKey: ["code-storage"], queryFn: codeApi.storage, retry: false, staleTime: 30_000 });
  const context = useQuery({ queryKey: ["code-context", sessionId], queryFn: () => codeApi.context(sessionId), retry: false, refetchInterval: false });
  const meter = threadContext(view.data, context.data);
  const [changesPath, setChangesPath] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const refresh = async () => { await Promise.all([queryClient.invalidateQueries({ queryKey: ["code-session", sessionId] }), queryClient.invalidateQueries({ queryKey: ["code-messages", sessionId] }), queryClient.invalidateQueries({ queryKey: ["code-sessions"] })]); };
  const run = async (action: () => Promise<unknown>, fallback: string) => {
    setError(""); setBusy(true);
    try { await action(); await refresh(); }
    catch (problem) { setError(codeErrorLine(problem, fallback)); await refresh(); }
    finally { setBusy(false); }
  };
  // Undo asks first: the dialog shows what would change, and only its button goes back.
  const [undoing, setUndoing] = useState<string | null>(null);
  const undo = (checkpointId: string) => setUndoing(checkpointId);
  const goBack = (checkpointId: string) => { setUndoing(null); void run(() => codeApi.undo(sessionId, checkpointId), i18n._({ id: "Could not undo that. Try again.", message: "Could not undo that. Try again." })); };
  const undoDialog = (
    <Dialog open={undoing !== null} onOpenChange={(next) => { if (!next) setUndoing(null); }}>
      <DialogContent aria-describedby={undefined}>
        <DialogHeader><DialogTitle>{i18n._({ id: "Go back to this point?", message: "Go back to this point?" })}</DialogTitle></DialogHeader>
        {undoing !== null ? <UndoPreview queryKey={[sessionId, undoing]} load={() => codeApi.undoPreview(sessionId, undoing)} busy={busy} onCancel={() => setUndoing(null)} onConfirm={() => goBack(undoing)} errorLine={(problem) => codeErrorLine(problem, i18n._({ id: "Could not read what would change. Try again.", message: "Could not read what would change. Try again." }))} /> : null}
      </DialogContent>
    </Dialog>
  );

  const activity: SessionActivity = activityOf(messages);
  const tabs = session ? [
    { id: "changes", label: i18n._({ id: "Changes", message: "Changes" }), content: <><ChangesTab session={session} context={meter} storage={storage.data} activity={activity} busy={busy} selectedPath={changesPath} onUndo={undo} onPush={() => void run(() => codeApi.push(sessionId), i18n._({ id: "Could not push. Try again.", message: "Could not push. Try again." }))} onPullRequest={() => void run(() => codeApi.pullRequest(sessionId), i18n._({ id: "Could not open the pull request. Try again.", message: "Could not open the pull request. Try again." }))} />{undoDialog}</> },
    { id: "files", label: i18n._({ id: "Files", message: "Files" }), content: <FilesTab session={session} activity={activity} /> },
    { id: "activity", label: i18n._({ id: "Activity", message: "Activity" }), content: <><ActivityTab session={session} activity={activity} busy={busy} onUndo={undo} />{undoDialog}</> },
    { id: "progress", label: i18n._({ id: "Progress", message: "Progress" }), content: <ProgressTab key={sessionId} workRef={{ kind: "coding", id: sessionId }} onShow={showWaiting} /> },
    { id: "notes", label: i18n._({ id: "Notes", message: "Notes" }), content: <NotesTab sessionId={sessionId} /> },
  ] : [];
  return { tabs, session: session as CodeSession | undefined, context: meter, busy, error, setChangesPath, openChanges: (path: string | null) => { const target = changesTabTarget(path); setChangesPath(target.path); return target.tab; } };
}
