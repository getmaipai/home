import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useAui } from "@assistant-ui/react";
import { api } from "@/lib/api";
import { useChatWorkspace } from "./chatWorkspacePane";
import { workspaceQueueKey } from "./chatWorkspaceSend";
import { QueuedChips } from "./QueuedChips";
import { useCodingOn } from "./composer/useCodingOn";

/** CODE-STEP6B, Q1-QUEUEDCHIP: the messages waiting for the workspace, as quiet chips above the composer: send now, remove, or take one back into the composer to edit. */
export function ChatWorkspaceQueue() {
  const { sessionId, conversationId } = useChatWorkspace();
  const client = useQueryClient();
  const aui = useAui();
  const codingOn = useCodingOn();
  const active = codingOn && Boolean(sessionId && conversationId);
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
  return <QueuedChips queued={queued} onCancel={(id) => void remove(id)} onSendNow={(id) => void sendNow(id)} onEdit={(item) => void edit(item)} />;
}
