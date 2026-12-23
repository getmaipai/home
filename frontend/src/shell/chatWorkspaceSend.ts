// CODE-STEP6B: the one send path for a conversation that holds a coding workspace. The chat composer posts to the conversation's workspace
// queue routes instead of the model turn. A plain chat, a person whose Code is not ready, or a failed readiness read returns false, so the
// caller sends the message the usual way.
import type { QueryClient } from "@tanstack/react-query";
import { api } from "@/lib/api";
import { codeApi } from "@/apps/code/codeApi";
import { CODE_READINESS_KEY } from "@/apps/code/useCodeReadiness";
import { getChatWorkspace } from "./chatWorkspacePane";

export const workspaceQueueKey = (conversationId: string | null) => ["workspace-queue", conversationId];

export function createWorkspaceSend(client: QueryClient): (text: string) => Promise<boolean> {
  return async (text) => {
    const { sessionId, conversationId } = getChatWorkspace();
    if (!sessionId || !conversationId) return false;
    const readiness = await client.fetchQuery({ queryKey: CODE_READINESS_KEY, queryFn: codeApi.readiness, staleTime: 5_000 }).catch(() => null);
    if (readiness?.ready !== true) return false;
    await api.workspaceSend(conversationId, text);
    await Promise.all([client.invalidateQueries({ queryKey: workspaceQueueKey(conversationId) }), client.invalidateQueries({ queryKey: ["code-session", sessionId] }), client.invalidateQueries({ queryKey: ["code-messages", sessionId] })]);
    return true;
  };
}
