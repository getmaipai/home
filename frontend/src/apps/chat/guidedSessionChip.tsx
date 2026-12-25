import { i18n } from "@lingui/core";
import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useAuiState } from "@assistant-ui/react";
import { Button as KitButton } from "@maipai/ui/src/ui/button";
import { TaskCard } from "@maipai/ui/src/elements/task-card";
import { StatusCard } from "@maipai/ui/src/elements/status-card";
import { api, type GuidedSessionView } from "@/lib/api";

// HOME-07: a small chip above the composer while a guided session is open in this chat: "Step 2 of 5: Mix", with Back, Next and Start over
// while running, Pause (Resume while paused) and Stop. The server holds the step; this only reads it and sends the person's own clicks. An empty or failed
// reply shows nothing.
const POLL_MS = 4000;

export function guidedChipLabel(session: Pick<GuidedSessionView, "current_step" | "total_steps" | "current_title">): string {
  const base = i18n._({ id: "Step {current} of {total}", message: "Step {current} of {total}", values: { current: session.current_step, total: session.total_steps } });
  return session.current_title ? `${base}: ${session.current_title}` : base;
}

export function GuidedSessionChip() {
  const conversationId = useAuiState((s) => s.threadListItem.remoteId);
  const running = useAuiState((s) => s.thread.isRunning);
  const queryClient = useQueryClient();
  const [problem, setProblem] = useState("");
  const queryKey = ["guided-session", conversationId ?? ""];
  const current = useQuery({
    queryKey,
    enabled: Boolean(conversationId),
    retry: false,
    refetchInterval: (query) => (query.state.data?.session ? POLL_MS : false),
    queryFn: () => api.guidedSessionCurrent(conversationId!),
  });
  // A finished answer may have moved the step: read it again when a run ends.
  useEffect(() => { if (!running && conversationId) void queryClient.invalidateQueries({ queryKey: ["guided-session", conversationId] }); }, [running, conversationId, queryClient]);
  const act = useMutation({
    mutationFn: ({ id, verb }: { id: string; verb: "advance" | "back" | "restart" | "pause" | "resume" | "cancel" }) => api.guidedSessionAct(id, verb),
    onMutate: () => setProblem(""),
    onSuccess: (session) => queryClient.setQueryData(queryKey, { session: session.state === "running" || session.state === "paused" ? session : null }),
    onError: () => setProblem(i18n._({ id: "Could not change the guided session. Try again.", message: "Could not change the guided session. Try again." })),
  });
  const session = current.data?.session;
  if (!session || (session.state !== "running" && session.state !== "paused")) return null;
  const paused = session.state === "paused";
  return (
    <>
      {problem ? <StatusCard kind="problem" title={i18n._({ id: "That did not work", message: "That did not work" })} line={problem} /> : null}
      <TaskCard
        role="status"
        aria-live="polite"
        label={guidedChipLabel(session)}
        state="waiting"
        meta={paused ? i18n._({ id: "Paused", message: "Paused" }) : session.title}
        calm
        size="comfortable"
        actions={[
          ...(paused ? [] : [
            <KitButton key="back" type="button" variant="outline" disabled={act.isPending || session.current_step <= 1} onClick={() => act.mutate({ id: session.id, verb: "back" })}>
              {i18n._({ id: "Back", message: "Back" })}
            </KitButton>,
            <KitButton key="next" type="button" variant="outline" disabled={act.isPending} onClick={() => act.mutate({ id: session.id, verb: "advance" })}>
              {i18n._({ id: "Next", message: "Next" })}
            </KitButton>,
            <KitButton key="restart" type="button" variant="ghost" disabled={act.isPending} onClick={() => act.mutate({ id: session.id, verb: "restart" })}>
              {i18n._({ id: "Start over", message: "Start over" })}
            </KitButton>,
          ]),
          <KitButton key="toggle" type="button" variant="outline" disabled={act.isPending} onClick={() => act.mutate({ id: session.id, verb: paused ? "resume" : "pause" })}>
            {paused ? i18n._({ id: "Resume", message: "Resume" }) : i18n._({ id: "Pause", message: "Pause" })}
          </KitButton>,
          <KitButton key="stop" type="button" variant="ghost" disabled={act.isPending} onClick={() => act.mutate({ id: session.id, verb: "cancel" })}>
            {i18n._({ id: "Stop", message: "Stop" })}
          </KitButton>,
        ]}
      />
    </>
  );
}
