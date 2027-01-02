// PC-CHATCODE-01 (docs/plans/chat-code-2026-12-16.md): the six `code-*` data parts, each drawn by one shipped kit Element or nothing (rule 9b).
// Every part carries only the session id; the data is the Code app's own routes, read only while a card shows the session, and every button calls the
// same Code route the Code screen calls with the person's own browser session. The chat model has no way to press any of them.
import { safeQuestion } from "@/apps/code/hiddenAsk";
import { showHiddenChars } from "@maipai/home-backend/src/lib/hiddenChars";
import { i18n } from "@lingui/core";
import { useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import type { ReactNode } from "react";
import type { DataMessagePartComponent } from "@assistant-ui/react";
import { useOpenCodeSession } from "@/lib/openCodeSession";
import { notify } from "@/lib/notify";
import { getIcon } from "@maipai/ui/src/icons";
import { TaskCard, type TaskCardState } from "@maipai/ui/src/elements/task-card";
import { ApprovalCard } from "@maipai/ui/src/elements/approval-card";
import { QuestionFlow } from "@maipai/ui/src/elements/question-flow";
import { ChangedFiles } from "@maipai/ui/src/elements/changed-files";
import { PendingActions, type PendingAction } from "@maipai/ui/src/elements/pending-actions";
import { HelpersList, ProjectAttached, workerWords } from "@/apps/code/codeThreadParts";
import { whereWords } from "@/apps/code/SessionRow";
import { useSelfEditConfirm } from "@/apps/code/useSelfEditConfirm";
import { codeApi, type CodeMessage, type CodePart, type CodeState } from "@/apps/code/codeApi";
import { errorLine } from "@/lib/hubReachability";
import { useCodeSessionLive } from "@/apps/code/useCodeSessionLive";
import { approvalAnswer } from "@/apps/code/approvalAnswer";
import { approvalWords, computerWords, isBusy, questionChoices, stateWord } from "@/apps/code/codeTranscript";

export type CodeSessionPart = { session_id: string };

const ShieldIcon = getIcon("shield-check");

// P2-T5-F1: no timer here; the session's one shared stream (codeSessionStore) refreshes these queries when something happens.

/** The session as its owner sees it; anyone else gets 404 and every card draws nothing. */
function useSession(id: string) {
  useCodeSessionLive(id === "" ? null : id);
  return useQuery({ queryKey: ["code-session", id], queryFn: () => codeApi.view(id), enabled: id !== "", retry: false, refetchInterval: false });
}
function useMessages(id: string, state: CodeState | undefined) {
  return useQuery({ queryKey: ["code-chat-messages", id, state], queryFn: () => codeApi.messages(id), retry: false, enabled: state !== undefined, refetchInterval: false });
}
function useRefresh(id: string): () => Promise<void> {
  const client = useQueryClient();
  return async () => { await Promise.all([client.invalidateQueries({ queryKey: ["code-session", id] }), client.invalidateQueries({ queryKey: ["code-chat-messages", id] }), client.invalidateQueries({ queryKey: ["code-chat-changes", id] })]); };
}
const parts = (messages: readonly CodeMessage[] | undefined): CodePart[] => (messages ?? []).flatMap((m) => m.parts);
/** The hub's own sentence when it answered (a plain line otherwise), as a notice: the card itself keeps showing what is still true. */
const failed = (error: unknown) => { notify.warning(errorLine(error, i18n._({ id: "That did not work. Open the session in Code and try again.", message: "That did not work. Open the session in Code and try again." }))); };

const taskState = (state: CodeState): TaskCardState => (state === "failed" ? "failed" : state === "needs_you" || state === "paused" || state === "queued" ? "waiting" : state === "working" || state === "starting" ? "working" : "done");

export const CodeTaskRender: DataMessagePartComponent<CodeSessionPart> = ({ data }) => {
  const view = useSession(data.session_id);
  if (!view.data) return null;
  const { session, runs_on } = view.data;
  return <TaskCard label={session.title} state={taskState(session.state)} meta={runs_on ? `${runs_on.computer} · ${stateWord(session.state)}` : stateWord(session.state)} />;
};

/** PREP-51: the plan is read in the Progress tab, from the hub's own record; the thread no longer derives a copy from the transcript. */
export const CodePlanRender: DataMessagePartComponent<CodeSessionPart> = () => null;

/** The oldest held request of a session and the words that say what it is; null while there is none or the words are not there yet. */
export function useHeld(id: string) {
  const view = useSession(id);
  const messages = useMessages(id, view.data?.session.state);
  const held = view.data?.requests[0];
  if (!held) return null;
  const part = parts(messages.data).find((p) => p.type === "approval" && p.request_id === held.request_id);
  // Without the request's own words there is nothing safe to say yes to.
  return part?.type === "approval" ? { requestId: held.request_id, effect: held.effect, approval: part } : null;
}

/** The oldest held request; the next appears once it is answered. A request on a computer is never offered "always". */
export const CodeRequestRender: DataMessagePartComponent<CodeSessionPart> = ({ data }) => {
  const refresh = useRefresh(data.session_id);
  const held = useHeld(data.session_id);
  if (!held) return null;
  const { approval } = held;
  const words = approvalWords(held.effect, approval.start_helper);
  return <ApprovalCard key={held.requestId} state="request" icon={<ShieldIcon aria-hidden />} title={words.title} subtitle={approval.where ? computerWords(approval.where) : words.subtitle} {...(approval.detail ? { detail: approval.detail } : {})} {...(approval.start_helper ? { detailOpen: true } : {})} {...(approval.change ? { change: approval.change } : {})} numbered
    scopes={approval.session_scope === true && !approval.where ? ["once", "session"] : ["once"]}
    {...approvalAnswer(data.session_id, held.requestId, refresh, failed, approval)} />;
};

export const CodeQuestionRender: DataMessagePartComponent<CodeSessionPart> = ({ data }) => {
  const view = useSession(data.session_id);
  const messages = useMessages(data.session_id, view.data?.session.state);
  const refresh = useRefresh(data.session_id);
  // CODE-09: the question the agent is waiting on, else the last one answered, kept as a receipt (as on the Code screen).
  const questions = parts(messages.data).filter((p) => p.type === "question");
  const open = questions.find((p) => p.type === "question" && p.answered === undefined) ?? questions[questions.length - 1];
  if (open?.type !== "question") return null;
  const safe = safeQuestion(open.question, open.options);
  const choices = questionChoices(safe.options, open.suggested);
  const answered = open.answered;
  if (answered !== undefined && !choices.some((c) => c.label === showHiddenChars(answered))) choices.push({ id: "own", label: showHiddenChars(answered) });
  const receipt = answered === undefined ? undefined : { [open.request_id]: [choices.find((c) => c.label === showHiddenChars(answered))?.id ?? "own"] };
  return <QuestionFlow steps={[{ id: open.request_id, question: safe.question, ...(safe.hidden ? { description: safe.hidden } : {}), options: choices }]} numbered {...(receipt ? { choice: receipt } : {})}
    onComplete={(answers) => {
      const picked = answers[open.request_id]?.[0];
      void codeApi.answerQuestion(data.session_id, open.request_id, choices[Number(picked)]?.label ?? choices[0]?.label ?? open.question).then(refresh, failed);
    }} />;
};

export const CodeChangesRender: DataMessagePartComponent<CodeSessionPart> = ({ data }) => {
  const view = useSession(data.session_id);
  const session = view.data?.session;
  const changes = useQuery({ queryKey: ["code-chat-changes", data.session_id, session?.last_activity_at], queryFn: () => codeApi.changes(data.session_id), retry: false, enabled: session !== undefined && session.changes.files > 0 && !session.environment_id?.startsWith("cenv-pc") });
  const openSession = useOpenCodeSession();
  if (!changes.data?.files.length) return null;
  return <ChangedFiles files={changes.data.files} onOpen={() => openSession(data.session_id)} />;
};

export const CodeActionsRender: DataMessagePartComponent<CodeSessionPart> = ({ data }) => {
  const view = useSession(data.session_id);
  const refresh = useRefresh(data.session_id);
  const openSession = useOpenCodeSession();
  const session = view.data?.session;
  const confirm = useSelfEditConfirm((mode) => { void codeApi.setMode(data.session_id, mode, mode === "auto_edit").then(refresh, failed); });
  const onHub = session !== undefined && !session.environment_id?.startsWith("cenv-pc");
  const plan = useQuery({ queryKey: ["code-chat-apply", data.session_id, session?.last_activity_at], queryFn: () => codeApi.applyPlan(data.session_id), retry: false, enabled: onHub && session.changes.files > 0 });
  if (!session) return null;
  const actions: PendingAction[] = [];
  const run = (label: string, call: () => Promise<unknown>, variant: PendingAction["variant"] = "outline") => actions.push({ label, variant, onSelect: () => { void call().then(refresh, failed); } });
  if (onHub && session.changes.files > 0 && !isBusy(session.state)) {
    run(i18n._({ id: "Apply", message: "Apply" }), async () => { const result = await codeApi.apply(data.session_id); if ("error" in result) notify.warning(result.error); }, "default");
    if (plan.data?.applied) run(i18n._({ id: "Undo", message: "Undo" }), () => codeApi.applyUndo(data.session_id));
  }
  if (isBusy(session.state) || session.state === "needs_you") run(i18n._({ id: "Stop", message: "Stop" }), () => codeApi.stop(data.session_id));
  if (session.mode !== "auto_edit") run(i18n._({ id: "Use Auto edit", message: "Use Auto edit" }), async () => confirm.pick("auto_edit"), "ghost");
  actions.push({ label: i18n._({ id: "Open in Code", message: "Open in Code" }), variant: "ghost", onSelect: () => openSession(data.session_id) });
  return <><PendingActions actions={actions} />{confirm.dialog}</>;
};

/** Decision 26: the line where this plain chat became a coding chat. Drawn once, ahead of the task card. */
export const CodeAttachedRender: DataMessagePartComponent<CodeSessionPart> = ({ data }) => {
  const view = useSession(data.session_id);
  if (!view.data) return null;
  const { session, runs_on } = view.data;
  return <ProjectAttached project={whereWords(session.repo) || session.title} where={runs_on ? `${runs_on.computer}${runs_on.branch ? `, ${runs_on.branch}` : ""}` : undefined} />;
};

/** The sessions this one started as helpers, one card each (decision 26). A helper that waits shows its held request on its card, answered with the same Code route its own screen calls. */
export const CodeHelpersRender: DataMessagePartComponent<CodeSessionPart> = ({ data }) => {
  const openSession = useOpenCodeSession();
  const client = useQueryClient();
  const list = useQuery({ queryKey: ["code-sessions-list"], queryFn: () => codeApi.list(), retry: false, refetchInterval: 30_000 });
  const helpers = (Array.isArray(list.data) ? list.data : []).filter((s) => s.parent_session_id === data.session_id);
  // What each helper's first turn answered: the parent's own summary rows, read again when a helper's state changes.
  const results = useQuery({ queryKey: ["code-helper-results", data.session_id, helpers.map((h) => `${h.id}:${h.state}`).join()], queryFn: () => codeApi.view(data.session_id), retry: false, enabled: helpers.length > 0 });
  const resultOf = (id: string): string | null => results.data?.helpers?.find((r) => r.child_session_id === id)?.summary ?? null;
  const waiting = helpers.filter((h) => h.state === "needs_you");
  const texts = useQueries({ queries: waiting.map((h) => ({ queryKey: ["code-chat-messages", h.id, h.state], queryFn: () => codeApi.messages(h.id), retry: false })) });
  const requestOf = (id: string): ReactNode => {
    const at = waiting.findIndex((h) => h.id === id);
    // The request the session is waiting on: the transcript's own pending approval, so the card never depends on a second lookup.
    const part = parts(texts[at]?.data).find((p) => p.type === "approval" && p.status === "pending");
    if (part?.type !== "approval") return undefined;
    const words = approvalWords(part.effect, part.start_helper);
    return <ApprovalCard key={part.request_id} state="request" icon={<ShieldIcon aria-hidden />} title={words.title} subtitle={part.where ? computerWords(part.where) : words.subtitle} {...(part.detail ? { detail: part.detail } : {})} {...(part.start_helper ? { detailOpen: true } : {})} {...(part.change ? { change: part.change } : {})} numbered scopes={["once"]}
      {...approvalAnswer(id, part.request_id, () => Promise.all([client.invalidateQueries({ queryKey: ["code-session", id] }), client.invalidateQueries({ queryKey: ["code-chat-messages", id] }), client.invalidateQueries({ queryKey: ["code-sessions-list"] })]), failed, part)} />;
  };
  return <HelpersList cards={helpers.map((h) => ({
    helper: { id: h.id, title: h.title, state: h.state, worker: workerWords(h.agent_kind), model: h.model, effort: h.effort, branch: h.repo.work_branch, result: resultOf(h.id) },
    onOpen: () => openSession(h.id),
    // The same condition as the session's own Stop: only a helper that is still running can be stopped, and only that one is.
    ...(isBusy(h.state) ? { onStop: () => { void codeApi.stop(h.id).then(() => client.invalidateQueries({ queryKey: ["code-sessions-list"] }), failed); } } : {}),
    request: requestOf(h.id),
  }))} />;
};
