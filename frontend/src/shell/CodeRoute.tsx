// Rule 12 step 11, CODE-08 step 7: the /apps/code route. Household coding.legacy_redirect = redirect (the default): an old Code link lands in the chat that
// holds the session (or the chat list's Code filter) with a one-time "moved" notice. moved_page: one plain page, no lookup, no notice. off: the Code screen as before.
import { i18n } from "@lingui/core";
import { useEffect, type ReactNode } from "react";
import { Link, Navigate, useLocation, useNavigate } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { notify } from "@/lib/notify";
import { EmptyState, EmptyStateGreeting } from "@maipai/ui/src/elements/empty-state";
import { Button } from "@maipai/ui/src/ui/button";
import { codeApi } from "@/apps/code/codeApi";
import { RouteFallback } from "@/shell/RouteFallback";
import { CODE_FILTER_PATH, codeLinkOf, codeRedirectPath, useCodeRedirectSetting } from "@/shell/codeRedirect";

const SEEN_KEY = "maipai.code-moved-notice";
// The phone workspace drawer rises from the bottom and the toaster's bottom place sits on its tabs, so on a phone this one notice goes to the top.
const PHONE = "(max-width: 639.98px)";
const onPhone = () => typeof window !== "undefined" && window.matchMedia?.(PHONE).matches === true;
const movedLine = () => i18n._({ id: "Code now lives in chat. Your sessions are in the Code filter.", message: "Code now lives in chat. Your sessions are in the Code filter." });

export function CodeRoute({ legacy }: { legacy: ReactNode }) {
  const location = useLocation();
  const setting = useCodeRedirectSetting();
  const link = codeLinkOf(location.pathname, location.search);
  const sessionId = link.kind === "session" ? link.sessionId : null;
  const lookup = useQuery({ queryKey: ["code-session-conversation", sessionId], queryFn: () => codeApi.conversation(sessionId!), enabled: setting.ready && setting.mode === "redirect" && sessionId !== null, retry: false, staleTime: 60_000 });
  if (!setting.ready) return <RouteFallback variant="list" />;
  if (setting.mode === "off" || link.kind === "keep") return <>{legacy}</>;
  // The moved-page end state: the same plain page for every old Code address and every person. It reads nothing about a session (no title, id, path,
  // status or lookup), so it cannot tell who may open what; its one link goes to the Code filter, which lists only what the person may see.
  if (setting.mode === "moved_page") return (<>
    <EmptyState data-testid="code-moved-page">
      <EmptyStateGreeting>{i18n._({ id: "Code sessions now open as chats.", message: "Code sessions now open as chats." })}</EmptyStateGreeting>
      <p className="text-center text-muted-foreground">{i18n._({ id: "Open your chats and choose the Code filter.", message: "Open your chats and choose the Code filter." })}</p>
      <Button asChild><Link to={CODE_FILTER_PATH}>{i18n._({ id: "Open your coding chats", message: "Open your coding chats" })}</Link></Button>
    </EmptyState>
  </>);
  if (link.kind === "session" && lookup.isPending) return <RouteFallback variant="list" />;
  const conversationId = link.kind === "session" && lookup.data && typeof lookup.data.conversation_id === "string" ? lookup.data.conversation_id : null;
  return <Navigate to={codeRedirectPath(link, conversationId)} replace state={{ codeMoved: true }} />;
}

/** One line, once: shown (as a toast) after a redirect, never again in this tab. The history state is cleared so a reload does not bring it back. */
export function CodeMovedNotice() {
  const location = useLocation();
  const navigate = useNavigate();
  const moved = (location.state as { codeMoved?: boolean } | null)?.codeMoved === true;
  useEffect(() => {
    if (!moved) return;
    let seen = false;
    try { seen = sessionStorage.getItem(SEEN_KEY) === "1"; sessionStorage.setItem(SEEN_KEY, "1"); } catch { /* storage blocked: show it */ }
    if (!seen) notify.info(movedLine(), { id: "code-moved", dismissible: true, ...(onPhone() ? { position: "top-center" as const } : {}) });
    navigate({ pathname: location.pathname, search: location.search }, { replace: true, state: null });
  }, [moved, location.pathname, location.search, navigate]);
  return null;
}
