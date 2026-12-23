import { memo, useCallback, useEffect } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { CodeMessage } from "@/apps/code/codeApi";
import { codeApi } from "@/apps/code/codeApi";
import { useCodingPanel } from "@/apps/code/useCodingPanel";
import { useSessionStream } from "@/apps/code/useSessionStream";
import { mergeMessages } from "@/apps/code/transcriptWindow";
import { setChatWorkspaceTabs } from "./chatWorkspacePane";

// Memoized: the shell page that hosts this re-renders on every published tabs array, and a fresh array per render would loop.
export const ChatWorkspaceTabs = memo(function ChatWorkspaceTabs({ sessionId }: { sessionId: string }) {
  const queryClient = useQueryClient();
  const messages = useQuery({ queryKey: ["code-messages", sessionId], queryFn: async () => {
    const page = await codeApi.messagePage(sessionId, undefined, 50);
    return { messages: page.messages, hasEarlier: page.has_earlier };
  }, retry: false, refetchInterval: false });
  const onStreamMessage = useCallback((message: CodeMessage) => {
    queryClient.setQueryData<{ messages: CodeMessage[]; hasEarlier: boolean }>(["code-messages", sessionId], (old) => old ? { ...old, messages: mergeMessages(old.messages, [message]) } : old);
  }, [queryClient, sessionId]);
  useSessionStream(sessionId, messages.data?.messages.at(-1)?.seq ?? 0, onStreamMessage);
  const panel = useCodingPanel(sessionId, messages.data?.messages ?? []);
  useEffect(() => {
    const next = panel.tabs.map((tab) => ({ ...tab, id: `code-${tab.id}` }));
    setChatWorkspaceTabs(sessionId, next);
  }, [panel.tabs, sessionId]);
  return null;
});
