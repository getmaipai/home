import { useEffect, useSyncExternalStore } from "react";

// Phone keyboards cover the page without shrinking the layout viewport (iOS Safari, Android Chrome), so a composer pinned to the bottom of
// 100dvh ends up behind them. The visual viewport knows the real height: this writes the gap to --keyboard-inset and data-keyboard on <html>,
// and tokens.css sizes the chat workspace by it, so the composer lifts above the keyboard and the heading scrolls away instead.

/** A browser bar collapsing moves the visual viewport by well under this; a keyboard is always taller. */
const KEYBOARD_MIN_PX = 120;

export function keyboardInsetOf(vv: { height: number; offsetTop: number }, innerHeight: number): number {
  const gap = Math.round(innerHeight - vv.height - vv.offsetTop);
  return gap >= KEYBOARD_MIN_PX ? gap : 0;
}

type ViewportWindow = Pick<Window, "innerHeight"> & { visualViewport?: (EventTarget & { height: number; offsetTop: number }) | null };
type Root = Pick<HTMLElement, "style" | "setAttribute" | "removeAttribute">;

let current = 0;
const listeners = new Set<() => void>();

/** Starts following the keyboard; returns a function that stops and clears what it wrote. A browser without visualViewport is left alone. */
export function installKeyboardInset(win: ViewportWindow = window, root: Root = document.documentElement): () => void {
  const vv = win.visualViewport;
  if (!vv) return () => {};
  const update = () => {
    current = keyboardInsetOf(vv, win.innerHeight);
    root.style.setProperty("--keyboard-inset", `${current}px`);
    if (current > 0) root.setAttribute("data-keyboard", "open"); else root.removeAttribute("data-keyboard");
    listeners.forEach((listener) => listener());
  };
  update();
  vv.addEventListener("resize", update);
  vv.addEventListener("scroll", update);
  return () => {
    vv.removeEventListener("resize", update);
    vv.removeEventListener("scroll", update);
    root.style.removeProperty("--keyboard-inset");
    root.removeAttribute("data-keyboard");
    current = 0;
  };
}

/** Mounts the keyboard follower for as long as the caller is on screen and returns the current inset in pixels (0 with no keyboard). */
export function useKeyboardInset(): number {
  useEffect(() => installKeyboardInset(), []);
  return useSyncExternalStore((listener) => { listeners.add(listener); return () => { listeners.delete(listener); }; }, () => current, () => 0);
}
