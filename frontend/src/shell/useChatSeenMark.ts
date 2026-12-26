// P3-PORT-P1-SEEN (CODE-UX-01 in the chat screen): a coding chat in view is seen. When the hub says the open session is unread (it settled while the
// person looked, or it failed and was read), tell it once so the dot never stays lit. The hub clears `unread` only through POST /api/code/sessions/{id}/opened
// (lib/codingSessions.ts markSessionOpened); reading the conversation does not. Rows come from the person's own list, so a viewer who is not the owner
// finds no row and makes no call. Same rule and same effect as the Code screen's, over the same cached list.
import { useEffect } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { codeApi, type CodeSession } from "@/apps/code/codeApi";
import { needsSeenMark } from "@/apps/code/codeList";
import { CODE_SESSIONS_KEY } from "@/apps/code/NewSession";

export function useChatSeenMark(sessionId: string | null): void {
  const queryClient = useQueryClient();
  const list = useQuery({ queryKey: CODE_SESSIONS_KEY, queryFn: codeApi.list, enabled: sessionId !== null, retry: false });
  const current = sessionId !== null && Array.isArray(list.data) ? list.data.find((row) => row.id === sessionId) : undefined;
  const unseen = needsSeenMark(current, sessionId ?? undefined);
  useEffect(() => {
    if (!unseen || sessionId === null) return;
    void codeApi.opened(sessionId).then((next) => queryClient.setQueryData<CodeSession[]>(CODE_SESSIONS_KEY, (rows) => rows?.map((row) => (row.id === next.id ? { ...row, ...next } : row)))).catch(() => undefined);
  }, [unseen, sessionId, current?.last_activity_at, queryClient]);
}
