import { memo, Suspense, useCallback, useEffect, useMemo } from "react";
import { lazyNamed } from "@/shell/lazyNamed";
import { RouteFallback } from "@/shell/RouteFallback";
import { i18n } from "@lingui/core";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { CodeMessage } from "@/apps/code/codeApi";
import { codeApi } from "@/apps/code/codeApi";
import { useCodingPanel } from "@/apps/code/useCodingPanel";
import { useSessionStream } from "@/apps/code/useSessionStream";
import { mergeMessages } from "@/apps/code/transcriptWindow";
// BUNDLE-SPLIT-01: the terminal library loads only when a Terminal tab opens.
const TerminalPane = lazyNamed(() => import("@/apps/code/TerminalPane"), "TerminalPane");
import { UnattendedTab } from "@/apps/code/UnattendedTab";
import { EmptyState } from "@maipai/ui/src/primitives/EmptyState";
import { orderWorkspaceTabs, setChatWorkspaceTabs } from "./chatWorkspacePane";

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
  useSessionStream(sessionId, messages.data?.messages.at(-1)?.seq ?? 0, onStreamMessage, undefined, messages.data !== undefined);
  const panel = useCodingPanel(sessionId, messages.data?.messages ?? []);
  // Same query key as the panel, so this shares its cache entry: the live terminal is offered only when the hub says this person may open it.
  const view = useQuery({ queryKey: ["code-session", sessionId], queryFn: () => codeApi.view(sessionId), retry: false, refetchInterval: false });
  const terminalAllowed = view.data?.terminal_allowed === true;
  // Offered only when the hub lets this person open the live terminal (a person who may not never sees the tab).
  const terminalTab = useMemo(() => terminalAllowed ? { id: "code-terminal", label: i18n._({ id: "Terminal", message: "Terminal" }), content: <Suspense fallback={<RouteFallback variant="detail" />}><TerminalPane id={sessionId} /></Suspense> } : null, [terminalAllowed, sessionId]);
  // No preview source exists yet, so the tab says so plainly.
  const previewTab = useMemo(() => ({ id: "code-preview", label: i18n._({ id: "Preview", message: "Preview" }), content: <EmptyState icon="monitor" text={i18n._({ id: "No preview running.", message: "No preview running." })} /> }), []);
  // Offered only for an unattended session or one that already holds cycles; the branch is the workspace's real git branch from the same view.
  const cycles = view.data?.session.unattended_cycles;
  const unattended = view.data?.session.mode === "unattended" || (cycles?.length ?? 0) > 0;
  const branch = view.data?.runs_on?.branch ?? null;
  const session = view.data?.session;
  const unattendedTab = useMemo(() => unattended ? { id: "code-unattended", label: i18n._({ id: "Unattended", message: "Unattended" }), content: <UnattendedTab branch={branch} cycles={cycles ?? []} {...(session ? { state: session.state, session } : {})} /> } : null, [unattended, branch, cycles, session]);
  useEffect(() => {
    const next = panel.tabs.map((tab) => ({ ...tab, id: `code-${tab.id}` }));
    setChatWorkspaceTabs(sessionId, next.length ? orderWorkspaceTabs([...next, ...(unattendedTab ? [unattendedTab] : []), ...(terminalTab ? [terminalTab] : []), previewTab]) : next);
  }, [panel.tabs, terminalTab, previewTab, unattendedTab, sessionId]);
  return null;
});
