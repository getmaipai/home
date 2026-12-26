import { Children, Fragment, useSyncExternalStore, type ReactNode } from "react";

// M6: the kit's "Jump to latest" pill is absolutely placed at `top: calc(-3.5rem - var(--thread-scroll-to-bottom-offset))` of the thread's
// sticky footer, so with no offset it hangs 56 px above the footer, on the transcript. While the pill shows, the footer's queue slot starts
// with an empty 44 px row (JumpBand) and the offset moves the pill into it: no overlay on messages, images or the working line.
// The offset is -56 so that top = -56 - (-56) = 0, the row's top edge; the row's height is the pill's min-h-11.
export const JUMP_BAND_OFFSET = -56;

const PILL = '[data-slot="aui_jump-to-latest"]';

function pillShowing(): boolean {
  return Array.from(document.querySelectorAll<HTMLElement>(PILL)).some((pill) => !pill.hidden);
}

function subscribe(onChange: () => void): () => void {
  const observer = new MutationObserver(onChange);
  observer.observe(document.body, { attributes: true, attributeFilter: ["hidden"], subtree: true });
  return () => observer.disconnect();
}

/** The reserved row for the Jump to latest pill, to be drawn first in a footer queue slot; null (and so no space) while the pill is hidden. */
export function useJumpBand(): ReactNode {
  const showing = useSyncExternalStore(subscribe, pillShowing, () => false);
  return showing ? <div data-slot="thread-jump-band" aria-hidden="true" className="h-11 shrink-0" /> : null;
}

/** The footer queue slot's one stack: the Jump band first, then the content, capped at 40% of the height and scrolling inside itself so a strip of transcript stays above the dock at every width. Content that draws nothing leaves the slot empty (the kit hides an empty slot). */
export function DockQueue({ children }: { children?: ReactNode }) {
  const band = useJumpBand();
  const filled = Children.toArray(children).length > 0;
  return <Fragment>{band}{filled ? <div data-slot="dock-queue" className="max-h-[40dvh] overflow-y-auto overflow-x-hidden overscroll-contain">{children}</div> : null}</Fragment>;
}
