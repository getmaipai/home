import { useState } from "react";
import { i18n } from "@lingui/core";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { codeApi, type CodeSession } from "./codeApi";
import { codeErrorLine } from "./codeShared";
import { isBusy, activityOf, changesTabTarget, type SessionActivity } from "./codeTranscript";
import type { CodeMessage } from "./codeApi";
import { ChangesTab, FilesTab, NotesTab, PlanTab } from "./SessionTabs";
import { ActivityTab } from "./ActivityTab";

export function useCodingPanel(sessionId: string, messages: CodeMessage[] = []) {
  const queryClient = useQueryClient();
  const view = useQuery({ queryKey: ["code-session", sessionId], queryFn: () => codeApi.view(sessionId), retry: false, refetchInterval: (q) => q.state.data && isBusy(q.state.data.session.state) ? 1000 : false, refetchIntervalInBackground: true });
  const session = view.data?.session;
  const storage = useQuery({ queryKey: ["code-storage"], queryFn: codeApi.storage, retry: false, staleTime: 30_000 });
  const context = useQuery({ queryKey: ["code-context", sessionId], queryFn: () => codeApi.context(sessionId), retry: false, refetchInterval: (q) => q.state.data && session && isBusy(session.state) ? 4000 : 20000 });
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
  const undo = (checkpointId: string) => void run(() => codeApi.undo(sessionId, checkpointId), i18n._({ id: "Could not undo that. Try again.", message: "Could not undo that. Try again." }));

  const activity: SessionActivity = activityOf(messages);
  const tabs = session ? [
    { id: "changes", label: i18n._({ id: "Changes", message: "Changes" }), content: <ChangesTab session={session} context={context.data} storage={storage.data} activity={activity} busy={busy} selectedPath={changesPath} onUndo={undo} onPush={() => void run(() => codeApi.push(sessionId), i18n._({ id: "Could not push. Try again.", message: "Could not push. Try again." }))} onPullRequest={() => void run(() => codeApi.pullRequest(sessionId), i18n._({ id: "Could not open the pull request. Try again.", message: "Could not open the pull request. Try again." }))} /> },
    { id: "files", label: i18n._({ id: "Files", message: "Files" }), content: <FilesTab session={session} activity={activity} /> },
    { id: "activity", label: i18n._({ id: "Activity", message: "Activity" }), content: <ActivityTab session={session} activity={activity} busy={busy} onUndo={undo} /> },
    { id: "plan", label: i18n._({ id: "Plan", message: "Plan" }), content: <PlanTab activity={activity} /> },
    { id: "notes", label: i18n._({ id: "Notes", message: "Notes" }), content: <NotesTab sessionId={sessionId} /> },
  ] : [];
  return { tabs, session: session as CodeSession | undefined, context: context.data, busy, error, setChangesPath, openChanges: (path: string | null) => { const target = changesTabTarget(path); setChangesPath(target.path); return target.tab; } };
}
