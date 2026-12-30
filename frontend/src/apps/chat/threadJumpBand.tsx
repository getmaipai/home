import { useSyncExternalStore, type ReactNode } from "react";

// M6: the kit's "Jump to latest" pill is absolutely placed at `top: calc(-3.5rem - var(--thread-scroll-to-bottom-offset))` of the thread's
// sticky footer, so with no offset it hangs 56 px above the footer, on the transcript. While the pill shows, the footer's queue slot starts
// with an empty 44 px row (JumpBand) and the offset moves the pill into it: no overlay on messages, images or the working line.
// The offset is -56 so that top = -56 - (-56) = 0, the row's top edge; the row's height is the pill's min-h-11.
export const JUMP_BAND_OFFSET = -56;

const PILL = '[data-slot="aui_jump-to-latest"]';

type Place = "hidden" | "row" | "above";
const ROW = 44;

/** A queue tall enough to scroll (approval cards on a phone) has no room for the pill's row: whatever row it got would cover a card. */
function place(): Place {
  const pill = Array.from(document.querySelectorAll<HTMLElement>(PILL)).find((p) => !p.hidden);
  if (!pill) return "hidden";
  const queue = (pill.closest(".aui-thread-viewport-footer") ?? document).querySelector<HTMLElement>('[data-slot="aui_composer-queue"]');
  if (!queue) return "row";
  const max = parseFloat(getComputedStyle(queue).maxHeight);
  // Measured as if the row were there, so drawing or dropping it never flips the answer.
  const content = queue.scrollHeight - (queue.querySelector('[data-slot="thread-jump-band"]') ? ROW : 0);
  // A max-height given in dvh computes to pixels in a browser; anything unreadable keeps the row.
  return content + ROW > max ? "above" : "row";
}

function subscribe(onChange: () => void): () => void {
  const observer = new MutationObserver(onChange);
  observer.observe(document.body, { attributes: true, attributeFilter: ["hidden"], childList: true, characterData: true, subtree: true });
  window.addEventListener("resize", onChange);
  return () => { observer.disconnect(); window.removeEventListener("resize", onChange); };
}

const usePlace = (): Place => useSyncExternalStore(subscribe, place, () => "hidden" as const);

/** The pill's offset: inside the reserved row, or (0) its own place above the footer when the queue scrolls. The row is not always the
 * footer's first: follow-up chips sit above it, so the offset follows the row down and the pill never covers a chip. */
function offset(): number {
  if (place() === "above") return 0;
  const band = document.querySelector<HTMLElement>('[data-slot="thread-jump-band"]');
  return JUMP_BAND_OFFSET - (band?.offsetTop ?? 0);
}
export function useJumpOffset(): number {
  return useSyncExternalStore(subscribe, offset, () => JUMP_BAND_OFFSET);
}

/** The reserved row for the Jump to latest pill, to be drawn first in a footer queue slot; null (and so no space) while the pill is hidden or the queue scrolls. */
export function useJumpBand(): ReactNode {
  return usePlace() === "row" ? <div data-slot="thread-jump-band" aria-hidden="true" className="h-11 shrink-0" /> : null;
}
