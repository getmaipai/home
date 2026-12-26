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

export function ChatFindInSession({ onOpen }: { onOpen: (hit: ChatSearchMessage) => void }) {
  const { sessionId, conversationId } = useChatWorkspace();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const field = useRef<HTMLInputElement>(null);
  useEffect(() => { if (open) field.current?.focus(); }, [open]);
  if (!sessionId || !conversationId) return null;
  const close = () => { setOpen(false); setQuery(""); };
  return (
    <div data-slot="chat-find-in-session" className="flex min-w-0 flex-col gap-1 px-3 pt-1">
      {open ? (
        <div className="flex min-w-0 flex-wrap items-center gap-1">
          <div className="min-w-48 flex-1"><Input type="search" ref={field} leading={<SearchIcon aria-hidden="true" />} aria-label={i18n._({ id: "Find in this session", message: "Find in this session" })} placeholder={i18n._({ id: "Find in this session", message: "Find in this session" })} value={query} onChange={(event) => setQuery(event.currentTarget.value)} onKeyDown={(event) => { if (event.key === "Escape") close(); }} /></div>
          <Button type="button" size="sm" variant="ghost" onClick={close}>{i18n._({ id: "Close", message: "Close" })}</Button>
        </div>
      ) : (
        <div><Button type="button" size="icon" variant="ghost" aria-expanded={false} aria-label={i18n._({ id: "Find in session", message: "Find in session" })} onClick={() => setOpen(true)}><SearchIcon aria-hidden="true" /></Button></div>
      )}
      {open ? (
        <div className="max-h-60 overflow-y-auto rounded-lg border border-border bg-background">
          <ChatSearchResults query={query} conversationId={conversationId} onOpen={(_id, _messageId, hit) => { onOpen(hit); close(); }} />
        </div>
      ) : null}
    </div>
  );
}
