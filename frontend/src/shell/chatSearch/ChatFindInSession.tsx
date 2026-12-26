// CODE-09 find in session: a find box for the open workspace chat. It searches only this chat, on the hub (so a hit older than the
// loaded window is found too), and hands the hit to the chat's own open-at-message path. Shown only while a workspace chat is open.
import { useEffect, useRef, useState } from "react";
import { i18n } from "@lingui/core";
import { Button } from "@maipai/ui/src/ui/button";
import { Input } from "@maipai/ui/src/ui/input";
import { getIcon } from "@maipai/ui/src/icons";
import type { ChatSearchMessage } from "@/lib/api";
import { useChatWorkspace } from "@/shell/chatWorkspacePane";
import { ChatSearchResults } from "./ChatSearchResults";

const SearchIcon = getIcon("search");

/** The chat header's "Find in session" menu item asks this box to open; the closed box draws nothing, so no empty strip sits under the header. */
export const FIND_IN_SESSION_EVENT = "maipai:find-in-session";

export function ChatFindInSession({ onOpen }: { onOpen: (hit: ChatSearchMessage) => void }) {
  const { sessionId, conversationId } = useChatWorkspace();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const field = useRef<HTMLInputElement>(null);
  useEffect(() => { if (open) field.current?.focus(); }, [open]);
  useEffect(() => {
    const show = () => setOpen(true);
    window.addEventListener(FIND_IN_SESSION_EVENT, show);
    return () => window.removeEventListener(FIND_IN_SESSION_EVENT, show);
  }, []);
  if (!sessionId || !conversationId || !open) return null;
  const close = () => { setOpen(false); setQuery(""); };
  return (
    <div data-slot="chat-find-in-session" className="flex min-w-0 flex-col gap-1 px-3 pt-1">
      {open ? (
        <div className="flex min-w-0 flex-wrap items-center gap-1">
          <div className="min-w-48 flex-1"><Input type="search" ref={field} leading={<SearchIcon aria-hidden="true" />} aria-label={i18n._({ id: "Find in this session", message: "Find in this session" })} placeholder={i18n._({ id: "Find in this session", message: "Find in this session" })} value={query} onChange={(event) => setQuery(event.currentTarget.value)} onKeyDown={(event) => { if (event.key === "Escape") close(); }} /></div>
          <Button type="button" size="sm" variant="ghost" onClick={close}>{i18n._({ id: "Close", message: "Close" })}</Button>
        </div>
      ) : null}
      {open ? (
        <div className="max-h-60 overflow-y-auto rounded-lg border border-border bg-background">
          <ChatSearchResults query={query} conversationId={conversationId} onOpen={(_id, _messageId, hit) => { onOpen(hit); close(); }} />
        </div>
      ) : null}
    </div>
  );
}
