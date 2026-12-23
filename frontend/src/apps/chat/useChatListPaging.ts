import { useEffect } from "react";
import type { RemoteThreadListAdapter } from "@assistant-ui/react";
import { threadListPagerOf } from "@/apps/chat/chatThreadListAdapter";
import { watchChatListReach } from "@/apps/chat/chatPagingScroll";

/** CHAT-18: the chat list loads its next page when the person scrolls near the bottom (or opens "show more"), and all of it while a
 * search is typed, so a search looks through every chat and not only the pages shown. `reload` is the runtime's `threads.reload()`. */
export function useChatListPaging(adapter: RemoteThreadListAdapter, reload: () => Promise<unknown>, searching: boolean): void {
  useEffect(() => {
    const pager = threadListPagerOf(adapter);
    if (!pager) return;
    return watchChatListReach(() => { if (pager.hasMore()) void pager.loadMore(reload).catch(() => {}); });
  }, [adapter, reload]);
  useEffect(() => {
    const pager = threadListPagerOf(adapter);
    if (searching && pager?.hasMore()) void pager.loadAll(reload).catch(() => {});
  }, [adapter, reload, searching]);
}
