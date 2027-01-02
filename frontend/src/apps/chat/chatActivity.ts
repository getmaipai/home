import { hiddenAsk } from "@/apps/code/hiddenAsk";
import { i18n } from "@lingui/core";
import { useContext, useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "react-router-dom";
import { useAuiState } from "@assistant-ui/react";
import type { BackgroundRun } from "@maipai/ui/src/elements/background-inbox";
import { api, type HomeJobView } from "@/lib/api";
import { WakeWordPersonContext } from "@/apps/chat/chatThreadContexts";
import { NOTIFICATIONS_QUERY_KEY } from "@/shell/NotificationBell";
import { JOBS_KEY } from "@/lib/sharedReads";
import { bandOf } from "@/lib/audience";
import { codeApi } from "@/apps/code/codeApi";
import { approvalWords, computerWords } from "@/apps/code/codeTranscript";
import { useHeld } from "@/apps/chat/chatCodeCards";
import {
  runningNowView,
  withHeldRequest,
  type RunningNowActionKey,

  type RunningNowRow,
  type RunningNowView,
} from "@/shell/runningNow";

export const JOBS_QUERY_KEY = JOBS_KEY;
const ACTIVE_POLL_MS = 5_000;
const IDLE_POLL_MS = 30_000;
const RECENT_DONE_MS = 15 * 60_000;

export type ActivityCardPick = {
  row: RunningNowRow;
  kind: "waiting" | "running" | "done" | "failed";
  more: number;
};

/** Picks the urgent row for TaskCard; other live jobs are shown in BackgroundInbox. */
export function pickActivity(
  view: RunningNowView,
  currentConversationId: string | undefined,
  now: number,
  dismissed: ReadonlySet<string>,
): ActivityCardPick | null {
  const here = (row: RunningNowRow) => currentConversationId !== undefined && row.conversationId === currentConversationId && row.tone === "waiting";
  const waiting = view.waiting.filter((row) => !here(row));
  const running = view.running;
  const done = view.done.filter((row) => row.own && !dismissed.has(row.id) && row.finishedAt !== undefined && now - row.finishedAt <= RECENT_DONE_MS);
  if (waiting.length > 0) return { row: waiting[0]!, kind: "waiting", more: waiting.length - 1 };
  if (running.length > 0) return { row: running[0]!, kind: "running", more: running.length - 1 };
  const failed = done.find((row) => row.failed);
  if (failed) return { row: failed, kind: "failed", more: done.length - 1 };
  if (done.length > 0) return { row: done[0]!, kind: "done", more: done.length - 1 };
  return null;
}

export function useChatActivity() {
  const person = useContext(WakeWordPersonContext);
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const conversationId = useAuiState((s) => s.threadListItem.remoteId);
  const [dismissed, setDismissed] = useState<ReadonlySet<string>>(() => new Set());
  const [problem, setProblem] = useState("");
  const jobs = useQuery<HomeJobView[]>({
    queryKey: JOBS_QUERY_KEY,
    enabled: person !== null,
    refetchInterval: (query) => {
      const rows = Array.isArray(query.state.data) ? query.state.data : [];
      return rows.some((row) => row.state === "running" || row.state === "queued" || row.state === "paused" || row.state === "stalled" || row.state === "waiting_for_you") ? ACTIVE_POLL_MS : IDLE_POLL_MS;
    },
    queryFn: () => api.jobs(),
  });
  const viewer = useMemo(() => (person ? { id: person.id, band: bandOf(person), admin: person.role === "owner" || person.role === "admin" } : null), [person]);
  const rows = Array.isArray(jobs.data) ? jobs.data : [];
  const now = Date.now();
  const view = viewer ? runningNowView({ jobs: rows.filter((row) => row.kind !== "model_download"), viewer, now }) : null;

  const refresh = () => Promise.all([
    queryClient.invalidateQueries({ queryKey: JOBS_QUERY_KEY }),
    queryClient.invalidateQueries({ queryKey: NOTIFICATIONS_QUERY_KEY }),
  ]);
  const stop = useMutation({
    mutationFn: (id: string) => api.stopJob(id),
    onMutate: () => setProblem(""),
    onError: () => setProblem(i18n._({ id: "Could not stop that. Try again.", message: "Could not stop that. Try again." })),
    onSettled: refresh,
  });
  const decide = useMutation({
    mutationFn: ({ id, decision }: { id: string; decision: "approve" | "deny" }) => api.decideApproval(id, decision),
    onMutate: () => setProblem(""),
    onError: () => setProblem(i18n._({ id: "Could not save that answer. Try again.", message: "Could not save that answer. Try again." })),
    onSettled: refresh,
  });

  const picked = view ? pickActivity(view, conversationId, now, dismissed) : null;
  // PC-CHATCODE-01: a waiting coding row reads its held request from the Code routes (owner only) and answers it there.
  const sessionId = picked?.kind === "waiting" && picked.row.id.startsWith("code:") ? picked.row.id.slice("code:".length) : "";
  const held = useHeld(sessionId);
  const words = held ? [approvalWords(held.effect, held.approval.start_helper).title, held.approval.where ? computerWords(held.approval.where) : "", held.approval.detail ?? ""].filter(Boolean).join(" · ") : "";
  // A change (an edit, a delete) is only allowed from a card that shows it, so the row offers no answer for one; nor for an ask with hidden characters.
  const pick = picked && held && !held.approval.change && !hiddenAsk(held.approval) ? { ...picked, row: withHeldRequest(picked.row, { requestId: held.requestId, words }) } : picked;
  const backgroundRuns: BackgroundRun[] = view?.running
    .filter((row) => pick?.kind !== "running" || row.id !== pick.row.id)
    .map((row) => ({
      id: row.id,
      title: row.title,
      state: "running",
      elapsed: row.status,
      ...(row.detail ? { summary: row.detail } : {}),
    })) ?? [];
  const answer = useMutation({
    mutationFn: ({ session, request, decision }: { session: string; request: string; decision: "allow" | "deny" }) => codeApi.answer(session, request, decision, "once"),
    onMutate: () => setProblem(""),
    onError: () => setProblem(i18n._({ id: "Could not save that answer. Try again.", message: "Could not save that answer. Try again." })),
    onSettled: () => Promise.all([refresh(), queryClient.invalidateQueries({ queryKey: ["code-session", sessionId] })]),
  });
  const busy = stop.isPending || decide.isPending || answer.isPending;

  const act = (key: RunningNowActionKey) => {
    if (!pick) return;
    if (key === "stop") stop.mutate(pick.row.id);
    else if (held && (key === "approve" || key === "deny")) answer.mutate({ session: sessionId, request: held.requestId, decision: key === "approve" ? "allow" : "deny" });
    else if (key === "approve" || key === "deny") decide.mutate({ id: pick.row.id, decision: key });
    else if (key === "open" && pick.row.href) navigate(pick.row.href);
  };
  const dismiss = () => {
    if (pick) setDismissed((current) => new Set(current).add(pick.row.id));
  };

  const conversationRows = view ? [...view.running, ...view.waiting, ...view.done].filter((row) => row.conversationId === conversationId) : [];
  return {
    pick, backgroundRuns, busy, act, dismiss, problem,
    conversationRunning: conversationRows.some((row) => row.tone === "running"),
    conversationWaiting: conversationRows.some((row) => row.tone === "waiting"),
    conversationRunningIds: new Set(conversationRows.filter((row) => row.tone === "running").map((row) => row.id)),
    conversationDoneIds: new Set(conversationRows.filter((row) => row.tone === "done").map((row) => row.id)),
  };
}
