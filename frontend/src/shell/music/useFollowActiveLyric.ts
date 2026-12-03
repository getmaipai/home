// FA1: keeps the playing line of the kit LyricsList in view in the song details pane. It finds the list by the kit's
// data-slot="lyrics-list" and the playing line by data-active="true" inside `root`; where either is missing it does nothing.
// A hand scroll (wheel, touch, pointer, keyboard) in the pane pauses the follow for 4 seconds. Clicking a line to seek is the kit's own onSeek.
import { useEffect, useRef, type RefObject } from "react";

export const FOLLOW_PAUSE_MS = 4_000;
const HAND_EVENTS = ["wheel", "touchmove", "pointerdown", "keydown"] as const;

/** The nearest ancestor that scrolls, or null for the page itself. */
function scrollerOf(root: HTMLElement): HTMLElement | null {
  for (let node = root.parentElement; node; node = node.parentElement) {
    const overflow = window.getComputedStyle(node).overflowY;
    if (overflow === "auto" || overflow === "scroll") return node;
  }
  return null;
}

export function useFollowActiveLyric(root: RefObject<HTMLElement | null>, time: number): void {
  const lastHand = useRef(Number.NEGATIVE_INFINITY);
  const lastShown = useRef<Element | null>(null);

  useEffect(() => {
    const hand = (event: Event) => {
      const box = root.current;
      const target = event.target;
      if (!box || !(target instanceof Node)) return;
      const scroller = scrollerOf(box);
      if (scroller && !scroller.contains(target)) return;
      lastHand.current = Date.now();
      lastShown.current = null;
    };
    for (const name of HAND_EVENTS) document.addEventListener(name, hand, { capture: true, passive: true });
    return () => { for (const name of HAND_EVENTS) document.removeEventListener(name, hand, { capture: true }); };
  }, [root]);

  useEffect(() => {
    const box = root.current;
    if (!box || Date.now() - lastHand.current < FOLLOW_PAUSE_MS) return;
    const active = box.querySelector<HTMLElement>('[data-slot="lyrics-list"] [data-active="true"]');
    if (!active || active === lastShown.current) return;
    lastShown.current = active;
    const reduced = !!window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    active.scrollIntoView?.({ block: "center", behavior: reduced ? "instant" : "smooth" });
  }, [root, time]);
}
