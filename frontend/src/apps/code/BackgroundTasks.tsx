// The background commands of the running turn (commands, servers, monitors), each stoppable by itself after a yes. The list ends with the turn.
import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { i18n } from "@lingui/core";
import { Button } from "@maipai/ui/src/ui/button";
import { TaskCard } from "@maipai/ui/src/elements/task-card";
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
    <div data-slot="code-background" className="flex max-h-48 flex-col gap-2 overflow-y-auto px-3 py-2">
      {list.map((task) => (
        <TaskCard key={task.id} width="fill" open label={showHiddenChars(task.name)} state="working"
          meta={task.monitor ? i18n._({ id: "watching", message: "watching" }) : i18n._({ id: "in the background", message: "in the background" })}
          actions={task.can_stop ? <Button variant="outline" size="sm" aria-label={i18n._({ id: "Stop {title}", message: "Stop {title}", values: { title: task.name } })} onClick={() => setAsking(task)}>{i18n._({ id: "Stop", message: "Stop" })}</Button> : undefined}>
          {task.description && task.description !== task.name ? <p className="text-supporting text-muted-foreground">{showHiddenChars(task.description)}</p> : null}
        </TaskCard>
      ))}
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
    </div>
  );
}
