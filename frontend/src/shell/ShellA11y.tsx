import { useEffect, useRef } from "react";
import { i18n } from "@lingui/core";
import { useLocation } from "react-router-dom";

/** The id the shell's main landmark carries; the skip link points at it. */
export const MAIN_LANDMARK_ID = "main-content";

/** The kit's FullLayout draws the one <main>; Home names it here instead of wrapping it. */
function findMain(): HTMLElement | null {
  const main = document.querySelector<HTMLElement>('main[data-slot="rail-workspace"]') ?? document.querySelector<HTMLElement>("main");
  if (main && !main.id) main.id = MAIN_LANDMARK_ID;
  return main;
}

function focusTarget(target: HTMLElement) {
  if (!target.hasAttribute("tabindex")) target.setAttribute("tabindex", "-1");
  target.focus({ preventScroll: false });
}

function isEditable(element: Element | null): boolean {
  if (!(element instanceof HTMLElement)) return false;
  return element.isContentEditable || element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement || element instanceof HTMLSelectElement;
}

/** CHAT-11: the first tab stop. Hidden until it has focus; Enter lands on the main landmark. */
export function SkipToMainLink() {
  return <a
    href={`#${MAIN_LANDMARK_ID}`}
    className="sr-only focus:not-sr-only focus:fixed focus:start-2 focus:top-16 focus:z-[100] focus:rounded-md focus:bg-background focus:px-3 focus:py-2 focus:text-foreground focus:ring-2 focus:ring-ring"
    onClick={(event) => {
      const main = findMain();
      if (!main) return;
      event.preventDefault();
      focusTarget(main);
    }}
  >{i18n._({ id: "Skip to main content", message: "Skip to main content" })}</a>;
}

/** CHAT-11: after each route change focus moves to the page's main heading (else the main landmark). Not on first load, and not out of a field that persists. */
export function MainLandmarkFocus() {
  const { key } = useLocation();
  const first = useRef(true);
  useEffect(() => {
    const main = findMain();
    if (first.current) { first.current = false; return; }
    if (!main) return;
    const active = document.activeElement;
    if (active && active !== document.body && active.isConnected && isEditable(active)) return;
    focusTarget(main.querySelector<HTMLElement>("h1") ?? main.querySelector<HTMLElement>("h2") ?? main);
  }, [key]);
  return null;
}
