import { useCallback, useEffect, useMemo, useRef, useSyncExternalStore, type RefObject } from "react";
import { chatWindowsVersion, earlierState, loadOlderTurns, subscribeChatWindows } from "@/apps/chat/chatHistoryWindow";
import { watchThreadTop } from "@/apps/chat/chatPagingScroll";

const VIEWPORT = '[data-slot="aui_thread-viewport"]';
const MESSAGE = "[data-message-id]";

/** CHAT-18: the kit Thread's `earlier` option for a long chat. The kit draws "Show earlier messages" above the first message; reaching the
 * top of the chat presses that same control. `rebuild` re-reads the thread from the chat's window of turns. It is hidden while a reply
 * streams, since rebuilding the thread then would cut the reply short.
 *
 * Position: the kit puts the first message of the rebuilt thread (now an older one) at the height the old first message had, which jumps
 * the view to the top of what just arrived. Here the message that was first before the load is found again afterwards and the viewport
 * is moved so it sits at the height it had, so the person keeps reading where they were. `messageCount` is the thread's message count;
 * a change in it is the signal that the older turns are on screen. */
export function useEarlierMessages(conversationId: string | undefined, rootRef: RefObject<HTMLElement | null>, isStreaming: boolean, messageCount: number, rebuild: () => Promise<unknown> | void) {
  useSyncExternalStore(subscribeChatWindows, chatWindowsVersion);
  const now = earlierState(conversationId);
  const anchor = useRef<{ id: string; top: number } | null>(null);
  const onLoad = useCallback(() => {
    const first = rootRef.current?.querySelector(`${VIEWPORT} ${MESSAGE}`);
    anchor.current = first ? { id: first.getAttribute("data-message-id") ?? "", top: first.getBoundingClientRect().top } : null;
    void loadOlderTurns(conversationId, rebuild).then((loaded) => { if (!loaded) anchor.current = null; });
  }, [conversationId, rebuild, rootRef]);
  const earlier = useMemo(() => ({ hasEarlier: now.hasEarlier && !isStreaming, loading: now.loading, onLoad }), [isStreaming, now.hasEarlier, now.loading, onLoad]);
  // Runs after the kit's own adjustment (a child's effect runs before its parent's), so it has the last word.
  useEffect(() => {
    const saved = anchor.current;
    const viewport = rootRef.current?.querySelector<HTMLElement>(VIEWPORT);
    if (!saved || !viewport) return;
    const again = [...viewport.querySelectorAll(MESSAGE)].find((el) => el.getAttribute("data-message-id") === saved.id);
    if (!again) return;
    anchor.current = null;
    const shift = again.getBoundingClientRect().top - saved.top;
    if (shift !== 0) viewport.scrollTop += shift;
  }, [messageCount, rootRef]);
  useEffect(() => {
    const root = rootRef.current;
    if (!root || !earlier.hasEarlier) return;
    return watchThreadTop(root, () => root.querySelector<HTMLButtonElement>('[data-slot="aui_thread-earlier"] button:not(:disabled)')?.click());
  }, [earlier.hasEarlier, rootRef]);
  return earlier;
}
