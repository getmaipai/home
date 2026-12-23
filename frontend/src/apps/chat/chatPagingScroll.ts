/** CHAT-18: scroll helpers for the two paged lists (the chat list loads on reaching the bottom, a long chat on reaching the top). */

/** How close to the edge, in pixels, counts as reaching it. */
export const NEAR_EDGE_PX = 160;

/** The closest ancestor that scrolls vertically, or null when none does. */
export function nearestScroller(start: Element | null): HTMLElement | null {
  for (let node = start?.parentElement ?? null; node; node = node.parentElement) {
    const overflowY = getComputedStyle(node).overflowY;
    if (overflowY === "auto" || overflowY === "scroll") return node;
  }
  return null;
}

/** Calls `onReach` each time a scroll leaves the scroller within `NEAR_EDGE_PX` of its bottom. The caller decides whether anything is left to load. */
export function watchNearBottom(scroller: HTMLElement, onReach: () => void, threshold = NEAR_EDGE_PX): () => void {
  const onScroll = () => {
    if (scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight <= threshold) onReach();
  };
  scroller.addEventListener("scroll", onScroll, { passive: true });
  return () => scroller.removeEventListener("scroll", onScroll);
}

/** Calls `onReach` each time a scroll leaves the scroller within `NEAR_EDGE_PX` of its top. */
export function watchNearTop(scroller: HTMLElement, onReach: () => void, threshold = NEAR_EDGE_PX): () => void {
  const onScroll = () => {
    if (scroller.scrollTop <= threshold) onReach();
  };
  scroller.addEventListener("scroll", onScroll, { passive: true });
  return () => scroller.removeEventListener("scroll", onScroll);
}

/** One listener for every scroller that holds the chat list (the desktop column and the phone sheet are separate elements and come and go):
 * a scroll that ends within `NEAR_EDGE_PX` of the bottom of such a scroller, or a press on the list's own "show more" control, calls `onReach`. */
export function watchChatListReach(onReach: () => void, root: Document = document, threshold = NEAR_EDGE_PX): () => void {
  const LIST = '[data-slot="aui_thread-list-root"]';
  const onScroll = (event: Event) => {
    const target = event.target;
    if (!(target instanceof HTMLElement) || !target.querySelector(LIST)) return;
    if (target.scrollHeight - target.scrollTop - target.clientHeight <= threshold) onReach();
  };
  const onClick = (event: Event) => {
    const target = event.target;
    if (target instanceof Element && target.closest('[data-slot="aui_thread-list-group-show-more"]')) onReach();
  };
  root.addEventListener("scroll", onScroll, true);
  root.addEventListener("click", onClick, true);
  return () => {
    root.removeEventListener("scroll", onScroll, true);
    root.removeEventListener("click", onClick, true);
  };
}

/** Calls `onReach` when the chat's own viewport (inside `root`) is scrolled to within `NEAR_EDGE_PX` of its top. */
export function watchThreadTop(root: HTMLElement, onReach: () => void, threshold = NEAR_EDGE_PX): () => void {
  const onScroll = (event: Event) => {
    const target = event.target;
    if (!(target instanceof HTMLElement) || !target.matches('[data-slot="aui_thread-viewport"]')) return;
    if (target.scrollTop <= threshold) onReach();
  };
  root.addEventListener("scroll", onScroll, true);
  return () => root.removeEventListener("scroll", onScroll, true);
}
