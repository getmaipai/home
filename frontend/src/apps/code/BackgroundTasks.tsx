// The background commands of the running turn (commands, servers, monitors), each stoppable by itself after a yes. The list ends with the turn.
import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { i18n } from "@lingui/core";
import { BackgroundInbox } from "@maipai/ui/src/elements/background-inbox";
import { DestructiveConfirm } from "@maipai/ui/src/primitives/DestructiveConfirm";
import { codeApi, type CodeBackgroundTask } from "@/apps/code/codeApi";
import { showHiddenChars } from "@maipai/home-backend/src/lib/hiddenChars";
import { errorLine } from "@/lib/hubReachability";

export function BackgroundTasks({ sessionId, working }: { sessionId: string; working: boolean }) {
  const client = useQueryClient();
  const key = ["code-background", sessionId];
  const tasks = useQuery({ queryKey: key, queryFn: () => codeApi.background(sessionId), enabled: working, retry: false, refetchInterval: 2000 });
  const [asking, setAsking] = useState<CodeBackgroundTask | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const list = working ? (tasks.data ?? []) : [];

  const stop = async (task: CodeBackgroundTask) => {
    setBusy(true); setError(null);
    try { await codeApi.stopBackground(sessionId, task.id); } catch (e) { setError(errorLine(e, i18n._({ id: "That command did not stop. Try again.", message: "That command did not stop. Try again." }))); }
    setBusy(false); setAsking(null);
    await client.invalidateQueries({ queryKey: key });
  };

  if (list.length === 0 && !error) return null;
  return (
    <>
      {list.length > 0 ? (
        <BackgroundInbox calm size="comfortable" heading={i18n._({ id: "In the background", message: "In the background" })}
          runs={list.map((task) => ({
            id: task.id, title: showHiddenChars(task.name), state: "running" as const, stoppable: task.can_stop,
            elapsed: task.monitor ? i18n._({ id: "watching", message: "watching" }) : "",
            ...(task.description && task.description !== task.name ? { summary: showHiddenChars(task.description) } : {}),
          }))}
          onStop={(id) => setAsking(list.find((task) => task.id === id) ?? null)} />
      ) : null}
      {asking ? (
        <DestructiveConfirm
          message={i18n._({ id: "Stop this command?", message: "Stop this command?" })}
          detail={i18n._({ id: "{name} stops. The agent keeps working.", message: "{name} stops. The agent keeps working.", values: { name: asking.name } })}
          confirmLabel={i18n._({ id: "Stop command", message: "Stop command" })}
          busyLabel={i18n._({ id: "Stopping", message: "Stopping" })}
          cancelLabel={i18n._({ id: "Keep it running", message: "Keep it running" })}
          busy={busy}
          onConfirm={() => void stop(asking)}
          onCancel={() => setAsking(null)}
        />
      ) : null}
      {error ? <p role="alert" className="text-supporting text-muted-foreground">{error}</p> : null}
    </>
  );
}
