// PREP-51: a header button, or /todo, asks whoever owns the right pane to show the Progress tab.
import type { WorkRef } from "./workStatusApi";

export const OPEN_PROGRESS_EVENT = "maipai:open-progress";
export function openProgress(ref: WorkRef): void {
  window.dispatchEvent(new CustomEvent<WorkRef>(OPEN_PROGRESS_EVENT, { detail: ref }));
}

/** "Show" on a waiting item: bring the card that waits to the middle. The card stays the one place to answer it. */
export function showWaiting(): void {
  const cards = document.querySelectorAll('[data-waiting="true"]');
  cards[cards.length - 1]?.scrollIntoView?.({ block: "center" });
}
