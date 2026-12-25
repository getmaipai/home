// CHAT-19: what the chat history search box finds inside chats. The list above it already
// narrows by title; this adds the messages that match, each with its chat, its date and the
// matching words marked. Opening one hands the chat, the message and the hit to `onOpen`.
import { useEffect, useState } from "react";
import { i18n } from "@lingui/core";
import { useInfiniteQuery } from "@tanstack/react-query";
import { Button } from "@maipai/ui/src/ui/button";
import { List } from "@maipai/ui/src/primitives/List";
import { api, type ChatSearchMessage } from "@/lib/api";
import { formatDate } from "@/lib/format";

export const CHAT_SEARCH_MIN_CHARS = 2;

function useDebounced(value: string, ms: number): string {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setDebounced(value), ms);
    return () => clearTimeout(timer);
  }, [value, ms]);
  return debounced;
}

export function ChatSearchResults({ query, onOpen, debounceMs = 250, conversationId }: { query: string; onOpen: (conversationId: string, messageId: string, hit: ChatSearchMessage) => void; debounceMs?: number; /** CODE-09 find in session: look inside this one chat only. */ conversationId?: string }) {
  const typed = query.trim();
  const settled = useDebounced(typed, debounceMs);
  const enabled = settled.length >= CHAT_SEARCH_MIN_CHARS && settled === typed;
  const search = useInfiniteQuery({
    queryKey: ["chat-search", settled, conversationId ?? null],
    queryFn: ({ pageParam }) => conversationId ? api.searchChats(settled, pageParam || undefined, conversationId) : api.searchChats(settled, pageParam || undefined),
    initialPageParam: 0,
    getNextPageParam: (last) => last.next_offset ?? undefined,
    enabled,
  });
  if (typed.length < CHAT_SEARCH_MIN_CHARS) return null;
  const messages = search.data?.pages.flatMap((page) => page.messages) ?? [];
  const untitled = i18n._({ id: "New chat", message: "New chat" });
  return (
    <section data-slot="chat-search-results" aria-label={i18n._({ id: "Messages that match", message: "Messages that match" })}>
      <h3 className="px-2.5 py-1.5 text-caption font-medium text-muted-foreground">{i18n._({ id: "Messages", message: "Messages" })}</h3>
      {search.isError ? (
        <p role="alert" className="px-2.5 py-2 text-body text-muted-foreground">{i18n._({ id: "Could not search your chats. Check the connection and try again.", message: "Could not search your chats. Check the connection and try again." })}</p>
      ) : search.isPending || !enabled ? (
        <p role="status" className="px-2.5 py-2 text-body text-muted-foreground">{i18n._({ id: "Searching…", message: "Searching…" })}</p>
      ) : messages.length === 0 ? (
        <p className="px-2.5 py-2 text-body text-muted-foreground">{i18n._({ id: "No messages match.", message: "No messages match." })}</p>
      ) : (
        <>
          <List
            items={messages}
            getKey={(item: ChatSearchMessage) => item.message_id}
            label={i18n._({ id: "Matching messages", message: "Matching messages" })}
            onSelect={(item: ChatSearchMessage) => onOpen(item.conversation_id, item.message_id, item)}
            renderItem={(item: ChatSearchMessage) => (
              <span className="flex min-w-0 flex-col gap-0.5 px-2.5 py-1.5 text-body">
                <span className="flex min-w-0 items-baseline justify-between gap-2">
                  <span className="truncate font-medium">{item.conversation_title || untitled}</span>
                  <span className="shrink-0 text-caption text-muted-foreground">
                    {item.archived ? <span data-slot="chat-search-archived">{i18n._({ id: "Archived", message: "Archived" })}</span> : null}
                    {item.archived ? " · " : null}
                    <span>{formatDate(item.created_at)}</span>
                  </span>
                </span>
                <span className="line-clamp-2 text-muted-foreground">
                  {item.snippet.map((part, index) => part.match ? <mark key={index} className="rounded-sm bg-primary/20 px-0.5 text-foreground">{part.text}</mark> : <span key={index}>{part.text}</span>)}
                </span>
              </span>
            )}
          />
          {search.hasNextPage ? (
            <Button type="button" variant="ghost" size="sm" disabled={search.isFetchingNextPage} onClick={() => void search.fetchNextPage()}>{i18n._({ id: "Show more", message: "Show more" })}</Button>
          ) : null}
        </>
      )}
    </section>
  );
}
