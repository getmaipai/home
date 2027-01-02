import { ApprovalCard } from "@maipai/ui/src/elements/approval-card";
import { approvalAnswer } from "@/apps/code/approvalAnswer";
import { safeQuestion } from "@/apps/code/hiddenAsk";
import { useState } from "react";
import { isAdultBand, isAdultRole } from "@/lib/audience";
import { i18n } from "@lingui/core";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Card, CardContent } from "@maipai/ui/src/dashboard/components/ui/card";
import { Button } from "@maipai/ui/src/ui/button";
import { useCodeSessionLive } from "@/apps/code/useCodeSessionLive";
import { codeApi, type CodeMessage } from "@/apps/code/codeApi";
import type { ApplyPlan } from "@/apps/code/codeApi";
import { approvalWords, computerWords, questionChoices } from "@/apps/code/codeTranscript";
import { notify } from "@/lib/notify";
import { errorLine } from "@/lib/hubReachability";
import { useChatWorkspace, useEmbeddedThread } from "./chatWorkspacePane";
import { ChatWorkspaceFooter } from "./ChatWorkspaceFooter";

type Person = { role?: string; age_band?: string; ageBand?: string };

/** Under the composer: the request and apply cards, then the status footer. Both stay empty unless this conversation holds a coding session. */
export function ChatWorkspaceCards({ person }: { person: Person }) {
  const adult = isAdultBand(person.age_band) || isAdultBand(person.ageBand) || isAdultRole(person.role ?? "");
  return <><ChatWorkspaceRequests person={person} />{adult ? <ChatWorkspaceFooter /> : null}</>;
}

function ChatWorkspaceRequests({ person }: { person: Person }) {
  const { sessionId } = useChatWorkspace();
  const queryClient = useQueryClient();
  const adult = isAdultBand(person.age_band) || isAdultBand(person.ageBand) || isAdultRole(person.role ?? "");
  const embeddedThread = useEmbeddedThread();
  const [draft, setDraft] = useState("");
  const [applyPlan, setApplyPlan] = useState<ApplyPlan | null>(null);
  const view = useQuery({ queryKey: ["code-session", sessionId], queryFn: () => codeApi.view(sessionId!), enabled: adult && !!sessionId, retry: false, refetchInterval: false });
  const transcript = useQuery({ queryKey: ["code-messages", sessionId, "tail"], queryFn: async () => (await codeApi.messagePage(sessionId!, undefined, 50)).messages, enabled: adult && !!sessionId, retry: false, refetchInterval: false });
  useCodeSessionLive(sessionId, adult);
  if (!adult || !sessionId || !view.data) return null;
  const messages: CodeMessage[] = transcript.data ?? [];
  const waiting = messages.flatMap((message) => message.parts).reverse().find((part) => part.type === "approval" && part.status === "pending" || part.type === "question" && part.answered === undefined);
  const refresh = async () => { await Promise.all([queryClient.invalidateQueries({ queryKey: ["code-session", sessionId] }), queryClient.invalidateQueries({ queryKey: ["code-messages", sessionId] }), queryClient.invalidateQueries({ queryKey: ["code-sessions"] })]); };
  // S15: when the session's own thread is on the page it draws these requests; a second card would answer the same one twice.
  const requestCard = embeddedThread === sessionId ? null : waiting?.type === "approval" ? <ApprovalCard key={waiting.request_id} state="request" width="fill" title={approvalWords(waiting.effect, waiting.start_helper).title} subtitle={waiting.where ? computerWords(waiting.where) : approvalWords(waiting.effect, waiting.start_helper).subtitle} {...(waiting.start_helper ? { detailOpen: true } : {})} {...(waiting.detail ? { detail: waiting.detail } : {})} {...(waiting.change ? { change: waiting.change } : {})}
    {...approvalAnswer(sessionId, waiting.request_id, refresh, (error) => { notify.warning(errorLine(error, i18n._({ id: "That did not work. Open the session in Code and try again.", message: "That did not work. Open the session in Code and try again." }))); }, waiting)} />
  : waiting?.type === "question" ? <Card key={waiting.request_id}><CardContent><form onSubmit={(event) => { event.preventDefault(); const answer = draft.trim(); if (!answer) return; void codeApi.answerQuestion(sessionId, waiting.request_id, answer).then(() => { setDraft(""); return refresh(); }); }}><p className="text-row">{safeQuestion(waiting.question, waiting.options).question}</p>{safeQuestion(waiting.question, waiting.options).hidden ? <p className="text-supporting">{safeQuestion(waiting.question, waiting.options).hidden}</p> : null}{safeQuestion(waiting.question, waiting.options).options.length ? <div className="flex flex-wrap gap-2">{questionChoices(safeQuestion(waiting.question, waiting.options).options).map((choice) => <Button key={choice.id} type="button" size="sm" variant="outline" onClick={() => { void codeApi.answerQuestion(sessionId, waiting.request_id, choice.label).then(refresh); }}>{choice.label}</Button>)}</div> : null}<input aria-label={i18n._({ id: "Your answer", message: "Your answer" })} value={draft} onChange={(event) => setDraft(event.target.value)} /><Button type="submit" size="sm" disabled={!draft.trim()}>{i18n._({ id: "Send", message: "Send" })}</Button></form></CardContent></Card> : null;
  const files = view.data.session.changes.files;
  const canApply = view.data.session.repo.kind === "hub_folder" && files > 0;
  if (!requestCard && !canApply) return null;
  return <div data-slot="chat-workspace-cards" className="flex flex-col gap-2">{requestCard}{canApply ? <Card><CardContent><p className="text-row">{i18n._({ id: "{count} files changed", message: "{count} files changed", values: { count: files } })}</p>{applyPlan ? <><p className="text-supporting">{i18n._({ id: "{added} added, {modified} modified, {deleted} deleted", message: "{added} added, {modified} modified, {deleted} deleted", values: { added: applyPlan.added.length, modified: applyPlan.modified.length, deleted: applyPlan.deleted.length } })}</p><Button size="sm" onClick={() => void codeApi.apply(sessionId).then(() => { setApplyPlan(null); return refresh(); })}>{i18n._({ id: "Apply", message: "Apply" })}</Button><Button size="sm" variant="ghost" onClick={() => setApplyPlan(null)}>{i18n._({ id: "Cancel", message: "Cancel" })}</Button></> : <Button size="sm" onClick={() => void codeApi.applyPlan(sessionId).then(setApplyPlan)}>{i18n._({ id: "Apply", message: "Apply" })}</Button>}</CardContent></Card> : null}</div>;
}
