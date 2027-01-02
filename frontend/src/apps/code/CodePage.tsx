// CODE-APP-01: the Code app at /apps/code. The shell's rail entry comes from the bundled `code` package (hidden by the hub when Coding is off, paused or
// not allowed for the person); the page is drawn here because a live transcript, a composer and a right pane are not schema nodes. A wide screen has the
// sessions column beside the page; a phone has the same column in Chat's left sheet (CODE-UI-03), opened from the header's menu button on the new session
// page and inside a session. Code draws no phone list of its own.
import { i18n } from "@lingui/core";
import { useEffect, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useLocation, useNavigate } from "react-router-dom";
import { useBreakpoint } from "@maipai/ui/src/hooks/useBreakpoint";
import { ChatHeader } from "@maipai/ui/src/elements/chat-header";
import { ErrorState } from "@maipai/ui/src/elements/error-state";
import { EmptyState } from "@maipai/ui/src/primitives/EmptyState";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@maipai/ui/src/ui/sheet";
import { getIcon } from "@maipai/ui/src/icons";
import { ApiError } from "@/lib/api";
import { codeApi, type CodeSession } from "./codeApi";
import { arrangeSessions, needsSeenMark } from "./codeList";
import { CODE_SESSIONS_KEY, NewSession } from "./NewSession";
import { CodeSidebar, useCodeSessions, type FilteredColumn } from "./SessionList";
import { useCodeFilteredList } from "./codeFilteredList";
import { SessionView } from "./SessionView";
import { useCodeAttention } from "./useCodeAttention";
import { codeErrorLine } from "./codeShared";
import { chatColumnSheetFor, useChatColumn } from "@/shell/pages/ChatColumn";
import { registerSidebarToggleShortcut, registerStepShortcut, stepThrough } from "@/shell/pages/chatShortcuts";
import { useCodeRedirectSetting } from "@/shell/codeRedirect";
import { useAppsQuery } from "@/shell/useAppCatalog";

const TerminalIcon = getIcon("terminal");

/** The session id in /apps/code/<id>, or undefined on the index. */
export const sessionIdOf = (pathname: string): string | undefined => /^\/apps\/code\/(csess-[a-z0-9]+)\/?$/.exec(pathname)?.[1];

/** The value after `delay` ms of quiet, so a keystroke does not ask the hub for every letter. */
function useSettled(value: string, delay = 250): string {
  const [settled, setSettled] = useState(value);
  useEffect(() => { const timer = setTimeout(() => setSettled(value), delay); return () => clearTimeout(timer); }, [value, delay]);
  return settled;
}

export function CodePage() {
  const location = useLocation();
  const navigate = useNavigate();
  const breakpoint = useBreakpoint();
  const phone = breakpoint.width < 1024;
  const column = useChatColumn({ isDesktop: !phone, railSlot: "code-rail" });
  // Cmd/Ctrl+B hides and shows the column (or opens the phone sheet): the one binding Chat and Settings use. The composer's shortcut reference does not
  // register it again here, so it never toggles twice.
  useEffect(() => registerSidebarToggleShortcut(column.control.toggle), [column.control]);
  const id = sessionIdOf(location.pathname);
  // CODE-09: under `filtered_view` the list is the chat list's Code filter (the hub searches, filters and pages it); every other value keeps the Code app's own list.
  const setting = useCodeRedirectSetting();
  const filteredOn = setting.ready && setting.mode === "filtered_view";
  const [needsYouOnly, setNeedsYouOnly] = useState(false);
  const [showArchived, setShowArchived] = useState(false);
  const [composing, setComposing] = useState(false);
  const search = useSettled(column.search.trim());
  const filteredList = useCodeFilteredList({ enabled: filteredOn, query: search, needsYouOnly, includeArchived: showArchived });
  const apps = useAppsQuery();
  // The hub lists Code only for someone who may use it (an adult owner at the adult band); a teen, a child and a demoted owner get a screen with no list, no count and no New session.
  const codeAllowed = !Array.isArray(apps.data) || apps.data.some((row) => row.package === "code");
  const sessions = useCodeSessions(setting.ready && !filteredOn);
  const rows = filteredOn ? filteredList.sessions : sessions.data ?? [];
  const params = new URLSearchParams(location.search);
  const showComposer = !filteredOn || !phone || composing || params.has("conversation") || params.has("like");
  // CODE-UX-01: a session in view is seen. When the hub says the open session is unread (it settled while you looked), tell it so the dot never stays lit for it.
  const queryClient = useQueryClient();
  const current = rows.find((row) => row.id === id);
  // Option/Alt+Up and Down: the previous or next session, in the order the column draws them.
  useEffect(() => registerStepShortcut((delta) => {
    const next = stepThrough(arrangeSessions(rows, { showArchived }).shown.map((row) => row.id), id, delta);
    if (next) navigate(`/apps/code/${next}`);
  }), [rows, showArchived, id, navigate]);
  // CODE-UX-03: a session that finishes or asks for you while another is open raises the tab title and, if allowed, a plain browser notification.
  useCodeAttention(rows, id);
  const unseen = needsSeenMark(current, id);
  useEffect(() => {
    if (!unseen || !id) return;
    void codeApi.opened(id).then((next) => queryClient.setQueryData<CodeSession[]>(CODE_SESSIONS_KEY, (list) => list?.map((row) => (row.id === next.id ? { ...row, ...next } : row)))).catch(() => undefined);
  }, [unseen, id, current?.last_activity_at, queryClient]);
  const failed = filteredOn ? filteredList.isError : sessions.isError;
  const failure = filteredOn ? filteredList.error : sessions.error;
  const refused = failed && failure instanceof ApiError && failure.status === 403;
  const line = failed ? codeErrorLine(failure, i18n._({ id: "Could not load your sessions. Try again.", message: "Could not load your sessions. Try again." })) : "";
  // A phone has no column: under `filtered_view` the list is the page, and the header's menu button comes back to it from the composer.
  const openSessions = filteredOn ? () => { setComposing(false); if (location.search) navigate("/apps/code", { replace: true }); } : () => column.setSheetOpen(true);
  const filtered: FilteredColumn | undefined = filteredOn ? {
    needsYouTotal: filteredList.needsYouTotal, archivedTotal: filteredList.archivedTotal, needsYouOnly, onNeedsYouOnly: setNeedsYouOnly, showArchived, onShowArchived: setShowArchived,
    hasMore: filteredList.hasMore, loadMore: filteredList.loadMore, loadingMore: filteredList.loadingMore, canStart: codeAllowed,
    open: (sessionId) => { const conversation = filteredList.conversationOf(sessionId); if (conversation) navigate(`/chat?conversation=${encodeURIComponent(conversation)}`); },
    onNew: () => { setComposing(true); if (location.search) navigate("/apps/code"); },
  } : undefined;
  const page = id
    ? <SessionView key={id} id={id} {...(phone ? { onOpenSessions: openSessions } : {})} />
    : <div className="flex min-h-0 min-w-0 flex-1 flex-col" data-slot="code-new-session">
      {/* CODE-UI-04: the same header as a session (its name), on every width; the phone's opens the sessions sheet. */}
      <ChatHeader name={i18n._({ id: "New session", message: "New session" })} media={<TerminalIcon aria-hidden className="size-6" />} {...(phone ? { onMenu: openSessions, menuExpanded: column.sheetOpen, menuControls: "code-sessions-sheet" } : {})} />
      <NewSession />
    </div>;
  if (filteredOn && !codeAllowed) return <EmptyState icon="terminal" text={i18n._({ id: "Code is not available for you. Open Chat to keep going.", message: "Code is not available for you. Open Chat to keep going." })} actionLabel={i18n._({ id: "Open Chat", message: "Open Chat" })} onAction={() => navigate("/chat")} />;
  const body = refused
    ? <EmptyState icon="terminal" text={line} actionLabel={i18n._({ id: "Open Chat", message: "Open Chat" })} onAction={() => navigate("/chat")} />
    : failed ? <ErrorState title={line} retrying={filteredOn ? filteredList.isPending : sessions.isFetching} onRetry={() => { if (filteredOn) filteredList.refetch(); else void sessions.refetch(); }} /> : page;
  // The phone's list page: the same column the wide screen draws beside the composer (the shell's own header already says Code).
  const phoneList = <div className="flex min-h-0 min-w-0 flex-1 flex-col" data-slot="code-frame" data-workspace-fill="">
    <CodeSidebar sessions={rows} currentId={id} column={column} mobile {...(filtered ? { filtered } : {})} />
  </div>;
  if (filteredOn && phone && !showComposer) return phoneList;
  return <>
    <div className="flex min-h-0 min-w-0 flex-1" data-workspace-fill="" data-slot="code-frame">
      {phone ? null : <CodeSidebar sessions={rows} currentId={id} column={column} {...(filtered ? { filtered } : {})} />}
      {body}
    </div>
    {phone && !filteredOn ? <Sheet open={column.sheetOpen} onOpenChange={column.setSheetOpen}>
      <SheetContent {...chatColumnSheetFor(breakpoint.width)}>
        <SheetHeader className="sr-only">
          <SheetTitle>{i18n._({ id: "Sessions", message: "Sessions" })}</SheetTitle>
          <SheetDescription>{i18n._({ id: "Your coding sessions", message: "Your coding sessions" })}</SheetDescription>
        </SheetHeader>
        <CodeSidebar sessions={rows} currentId={id} column={column} mobile />
      </SheetContent>
    </Sheet> : null}
  </>;
}
