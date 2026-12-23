// Rule 12 step 11: the /apps/code route. While household coding.legacy_redirect is on (the default) an old Code link lands in the chat that holds
// the session (or the chat list's Code filter) and shows a one-time "moved" notice; off renders the Code screen as before.
import { i18n } from "@lingui/core";
import { useEffect, type ReactNode } from "react";
import { Navigate, useLocation, useNavigate } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { notify } from "@/lib/notify";
import { codeApi } from "@/apps/code/codeApi";
import { RouteFallback } from "@/shell/RouteFallback";
import { codeLinkOf, codeRedirectPath, useCodeRedirectSetting } from "@/shell/codeRedirect";

const SEEN_KEY = "maipai.code-moved-notice";
const movedLine = () => i18n._({ id: "Code now lives in chat. Your sessions are in the Code filter.", message: "Code now lives in chat. Your sessions are in the Code filter." });

export function CodeRoute({ legacy }: { legacy: ReactNode }) {
  const location = useLocation();
  const setting = useCodeRedirectSetting();
  const link = codeLinkOf(location.pathname, location.search);
  const sessionId = link.kind === "session" ? link.sessionId : null;
  const lookup = useQuery({ queryKey: ["code-session-conversation", sessionId], queryFn: () => codeApi.conversation(sessionId!), enabled: setting.ready && setting.on && sessionId !== null, retry: false, staleTime: 60_000 });
  if (!setting.ready) return <RouteFallback variant="list" />;
  if (!setting.on || link.kind === "keep") return <>{legacy}</>;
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
    if (!seen) notify.info(movedLine(), { id: "code-moved", dismissible: true });
    navigate({ pathname: location.pathname, search: location.search }, { replace: true, state: null });
  }, [moved, location.pathname, location.search, navigate]);
  return null;
}
