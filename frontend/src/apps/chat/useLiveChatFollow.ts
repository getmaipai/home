import { useEffect, useRef, type RefObject } from "react";
import { followChatWindow } from "@/apps/chat/chatHistoryWindow";

/** CHAT-17: how often an open, visible chat looks for turns made on another device, and how often when its tab is hidden. */
export const FOLLOW_MS = 3000;
export const FOLLOW_HIDDEN_MS = 30_000;
const VIEWPORT = '[data-slot="aui_thread-viewport"]';
const NEAR_BOTTOM_PX = 160;

/** The person is reading at the bottom (or the thread has no scroll yet). Reading older messages is not near the bottom. */
export function nearBottom(root: HTMLElement | null): boolean {
  const viewport = root?.querySelector<HTMLElement>(VIEWPORT);
  if (!viewport) return true;
  return viewport.scrollHeight - viewport.scrollTop - viewport.clientHeight <= NEAR_BOTTOM_PX;
}

/** CHAT-17: follows an open chat live. The same person's chat open on a second device shows turns made on the first within about
 * FOLLOW_MS. It polls the chat's newest few turns (the existing turns route), joins them to the chat's window, and asks the thread to
 * rebuild. It never polls a temporary chat or one with no id, stops while a turn streams on this device (the finished reply rebuilds the
 * thread itself), slows to FOLLOW_HIDDEN_MS while the tab is hidden, and holds off while the person has scrolled up to read, so the
 * view never jumps. */
export function useLiveChatFollow(conversationId: string | undefined, temporary: boolean | undefined, isStreaming: boolean, rootRef: RefObject<HTMLElement | null>, rebuild: () => Promise<unknown> | void): void {
  const rebuildRef = useRef(rebuild);
  rebuildRef.current = rebuild;
  useEffect(() => {
    if (!conversationId || temporary || isStreaming) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let busy = false;
    const delay = () => (document.visibilityState === "hidden" ? FOLLOW_HIDDEN_MS : FOLLOW_MS);
    const schedule = () => {
      if (stopped) return;
      clearTimeout(timer);
      timer = setTimeout(() => void tick(), delay());
    };
    const tick = async () => {
      if (stopped || busy) return;
      busy = true;
      try {
        if (nearBottom(rootRef.current) && await followChatWindow(conversationId) && !stopped) await rebuildRef.current();
      } catch { /* the next poll tries again */ } finally {
        busy = false;
        schedule();
      }
    };
    const onVisible = () => { if (document.visibilityState === "visible") { clearTimeout(timer); void tick(); } else schedule(); };
    document.addEventListener("visibilitychange", onVisible);
    schedule();
    return () => {
      stopped = true;
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [conversationId, temporary, isStreaming, rootRef]);
}
