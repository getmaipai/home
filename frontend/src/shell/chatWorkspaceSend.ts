// CODE-STEP6B: the one send path for a conversation that holds a coding workspace. The chat composer posts to the conversation's workspace
// queue routes instead of the model turn. A plain chat with no outside agent picked, or a local-coder workspace that is not ready, returns
// false, so the caller sends the message the usual way. PREP-34: a plain chat with an outside agent (Codex, Claude) picked starts that
// agent's session in this chat with the message, so the local model never answers in its place; a refusal is shown, never swallowed.
import type { QueryClient } from "@tanstack/react-query";
import { api } from "@/lib/api";
import { codeApi } from "@/apps/code/codeApi";
import { CODE_READINESS_KEY } from "@/apps/code/useCodeReadiness";
import { getPick, pickToCreateFields } from "@/shell/composer/composerPick";
import { getChatWorkspace } from "./chatWorkspacePane";

export const workspaceQueueKey = (conversationId: string | null) => ["workspace-queue", conversationId];

/** True when the session runs on an outside agent, which needs no local coder. A read that fails counts as local. */
async function outsideSession(sessionId: string): Promise<boolean> {
  const kind = await codeApi.view(sessionId).then((v) => v.session.agent_kind).catch(() => undefined);
  return Boolean(kind && kind !== "local");
}

export function createWorkspaceSend(client: QueryClient): (text: string, conversation?: () => Promise<string>) => Promise<boolean> {
  return async (text, conversation) => {
    const { sessionId, conversationId } = getChatWorkspace();
    if (!sessionId || !conversationId) return startPickedAgent(client, text, conversation);
    if (!(await outsideSession(sessionId))) {
      const readiness = await client.fetchQuery({ queryKey: CODE_READINESS_KEY, queryFn: codeApi.readiness, staleTime: 5_000 }).catch(() => null);
      if (readiness?.ready !== true) return false;
    }
    await api.workspaceSend(conversationId, text);
    await Promise.all([client.invalidateQueries({ queryKey: workspaceQueueKey(conversationId) }), client.invalidateQueries({ queryKey: ["code-session", sessionId] }), client.invalidateQueries({ queryKey: ["code-messages", sessionId] })]);
    return true;
  };
}

async function startPickedAgent(client: QueryClient, text: string, conversation: (() => Promise<string>) | undefined): Promise<boolean> {
  const fields = pickToCreateFields(getPick());
  if (!fields.worker || !conversation) return false;
  const conversationId = await conversation();
  await codeApi.createForConversation(conversationId, { title: text.split("\n")[0]!.slice(0, 100), tier: "standard", mode: fields.mode, allowed: fields.mode === "auto_edit", firstTask: text, worker: fields.worker, ...(fields.model_id ? { modelId: fields.model_id } : {}), ...(fields.effort ? { effort: fields.effort } : {}) });
  await Promise.all([client.invalidateQueries({ queryKey: ["conversation", conversationId] }), client.invalidateQueries({ queryKey: ["code-sessions"] })]);
  return true;
}
