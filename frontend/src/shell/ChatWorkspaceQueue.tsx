import { i18n } from "@lingui/core";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useAui } from "@assistant-ui/react";
import { Button } from "@maipai/ui/src/ui/button";
import { MessageQueue } from "@maipai/ui/src/elements/message-queue";
import { api } from "@/lib/api";
import { queuedWords } from "@/apps/code/codeTranscript";
import { useChatWorkspace } from "./chatWorkspacePane";
import { workspaceQueueKey } from "./chatWorkspaceSend";

/** CODE-STEP6B: the messages waiting for the workspace, above the composer: send now, remove, or take one back into the composer to edit. */
export function ChatWorkspaceQueue() {
  const { sessionId, conversationId } = useChatWorkspace();
  const client = useQueryClient();
  const aui = useAui();
  const active = Boolean(sessionId && conversationId);
  const queue = useQuery({ queryKey: workspaceQueueKey(conversationId), queryFn: () => api.workspaceQueue(conversationId!), enabled: active, retry: false, refetchInterval: (q) => (q.state.data?.queued?.length ?? 0) > 0 ? 2000 : 8000 });
  const queued = (active ? queue.data?.queued : undefined) ?? [];
  if (!active || queued.length === 0) return null;
  const refresh = () => Promise.all([client.invalidateQueries({ queryKey: workspaceQueueKey(conversationId) }), client.invalidateQueries({ queryKey: ["code-session", sessionId] })]);
  const remove = async (id: string) => { try { await api.workspaceCancel(conversationId!, id); } catch { /* already sent: the refresh shows it gone */ } await refresh(); };
  const sendNow = async (id: string) => { try { await api.workspaceSendNow(conversationId!, id); } catch { /* the refresh shows where it is */ } await refresh(); };
  const edit = async (item: { id: string; text: string }) => {
    try { await api.workspaceCancel(conversationId!, item.id); aui.composer().setText(item.text); } catch { /* it already started: nothing to take back */ }
    await refresh();
  };
  return <>
    <MessageQueue width="fill" running={i18n._({ id: "The workspace is busy", message: "The workspace is busy" })} queued={queued.map((q) => ({ id: q.id, text: queuedWords(q.text) }))} onCancel={(id) => void remove(id)} onSendNow={(id) => void sendNow(id)} />
    <span className="flex flex-wrap gap-2">{queued.map((q, i) => <Button key={q.id} variant="ghost" size="sm" aria-label={i18n._({ id: "Edit \"{text}\"", message: "Edit \"{text}\"", values: { text: queuedWords(q.text) } })} onClick={() => void edit(q)}>{i18n._({ id: "Edit {n}", message: "Edit {n}", values: { n: i + 1 } })}</Button>)}</span>
  </>;
}
