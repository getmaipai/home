// CODE-STEP6B: the one send path for a conversation that holds a coding workspace. The chat composer posts to the conversation's workspace
// queue routes instead of the model turn. A plain chat with no outside agent picked, or a local-coder workspace that is not ready, returns
// false, so the caller sends the message the usual way. PREP-34: a plain chat with an outside agent (Codex, Claude) picked starts that
// agent's session in this chat with the message, so the local model never answers in its place; a refusal is shown, never swallowed.
import type { QueryClient } from "@tanstack/react-query";
import { i18n } from "@lingui/core";
import { api } from "@/lib/api";
import { codeApi } from "@/apps/code/codeApi";
import { loadCodingChat } from "@/apps/code/usePrefetchCodingChats";
import { setAttachingConversation } from "./attachingConversation";
import { CODE_READINESS_KEY } from "@/apps/code/useCodeReadiness";
import { getPick, pickToCreateFields, providerName } from "@/shell/composer/composerPick";
import { askHandoff, withHandoff, type HandoffTurn } from "./agentHandoff";
import { getChatWorkspace } from "./chatWorkspacePane";

/** PREP-40: what the person attached. No `file` means an agent cannot take it (a recording or a video). */
export interface ChatAttachment { name: string; file?: File }
const UNSUPPORTED_LINE = () => i18n._({ id: "The coding agent cannot take recordings or videos. Remove it, or attach a picture or a document instead.", message: "The coding agent cannot take recordings or videos. Remove it, or attach a picture or a document instead." });

/** PREP-42: what was said before this message, and the send's own stop signal. */
export interface WorkspaceSendContext { history?: readonly HandoffTurn[]; signal?: AbortSignal }
/** "cancelled" means the person said no: nothing was sent and no model should answer. */
export type WorkspaceSendResult = boolean | "cancelled";

export const workspaceQueueKey = (conversationId: string | null) => ["workspace-queue", conversationId];

/** True when the session runs on an outside agent, which needs no local coder. A read that fails counts as local. */
async function outsideSession(sessionId: string): Promise<boolean> {
  const kind = await codeApi.view(sessionId).then((v) => v.session.agent_kind).catch(() => undefined);
  return Boolean(kind && kind !== "local");
}

export function createWorkspaceSend(client: QueryClient): (text: string, conversation?: () => Promise<string>, attachments?: readonly ChatAttachment[], context?: WorkspaceSendContext) => Promise<WorkspaceSendResult> {
  return async (text, conversation, attachments = [], context = {}) => {
    const { sessionId, conversationId } = getChatWorkspace();
    if (!sessionId || !conversationId) return startPickedAgent(client, text, conversation, attachments, context);
    const outside = await outsideSession(sessionId);
    if (!outside) {
      // A local-coder workspace takes attachments the way it always has: with the chat turn.
      if (attachments.length) return false;
      const readiness = await client.fetchQuery({ queryKey: CODE_READINESS_KEY, queryFn: codeApi.readiness, staleTime: 5_000 }).catch(() => null);
      if (readiness?.ready !== true) return false;
    }
    if (attachments.length) {
      await sendWithAttachments(sessionId, text, attachments);
    } else await api.workspaceSend(conversationId, text);
    await Promise.all([client.invalidateQueries({ queryKey: workspaceQueueKey(conversationId) }), client.invalidateQueries({ queryKey: ["code-session", sessionId] }), client.invalidateQueries({ queryKey: ["code-messages", sessionId] })]);
    return true;
  };
}

async function startPickedAgent(client: QueryClient, text: string, conversation: (() => Promise<string>) | undefined, attachments: readonly ChatAttachment[], { history = [], signal }: WorkspaceSendContext): Promise<WorkspaceSendResult> {
  const fields = pickToCreateFields(getPick());
  if (!fields.worker || !conversation) return false;
  // Refuse before anything is made, so a refused message leaves no empty session behind.
  if (attachments.some((a) => !a.file)) throw new Error(UNSUPPORTED_LINE());
  if (history.length && !(await askHandoff(providerName(fields.worker), signal))) return "cancelled";
  const conversationId = await conversation();
  const message = withHandoff(history, text);
  setAttachingConversation(conversationId);
  try {
    const made = await codeApi.createForConversation(conversationId, { title: text.split("\n")[0]!.slice(0, 100), tier: "standard", mode: fields.mode, allowed: fields.mode === "auto_edit", ...(attachments.length ? {} : { firstTask: message }), worker: fields.worker, ...(fields.model_id ? { modelId: fields.model_id } : {}), ...(fields.effort ? { effort: fields.effort } : {}) });
    if (attachments.length) await sendWithAttachments(made.coding_session_id, message, attachments);
    await loadCodingChat(client, made.coding_session_id);
    await Promise.all([client.invalidateQueries({ queryKey: ["conversation", conversationId] }), client.invalidateQueries({ queryKey: ["code-sessions"] })]);
    return true;
  } finally { setAttachingConversation(null); }
}

/** The Code screen's own two steps: each file is uploaded into the session's folder, then the message names them. */
async function sendWithAttachments(sessionId: string, text: string, attachments: readonly ChatAttachment[]): Promise<void> {
  if (attachments.some((a) => !a.file)) throw new Error(UNSUPPORTED_LINE());
  const uploaded = await Promise.all(attachments.map(async (a) => ({ kind: "file" as const, name: a.name, path: (await codeApi.upload(sessionId, a.file!)).path })));
  await codeApi.send(sessionId, text, uploaded);
}
