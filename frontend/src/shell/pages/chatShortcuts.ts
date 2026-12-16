import type { AssistantClient } from "@assistant-ui/react";
import { CHAT_COMMAND_SHORTCUTS } from "@/apps/chat/chatCommands";

export const CHAT_SHORTCUTS = CHAT_COMMAND_SHORTCUTS.map(({ name, shortcut }) => [name, shortcut] as const);

/** The one Cmd/Ctrl+B binding for the current app column. Chat and Settings
 * both provide their own shared column hook's toggle here. */
export function registerSidebarToggleShortcut(toggleSidebar?: () => void): () => void {
  function onKeyDown(event: KeyboardEvent) {
    if (!(event.metaKey || event.ctrlKey) || event.shiftKey || event.altKey || event.key.toLowerCase() !== "b") return;
    event.preventDefault();
    toggleSidebar?.();
  }
  window.addEventListener("keydown", onKeyDown);
  return () => window.removeEventListener("keydown", onKeyDown);
}

export function registerChatShortcuts({
  aui,
  isRunning,
  unavailable,
  setReferenceOpen,
  toggleSidebar,
  onNew,
  doubleEscape,
}: {
  aui: AssistantClient;
  isRunning: boolean;
  unavailable: boolean;
  setReferenceOpen: (open: boolean) => void;
  /** COLUMN-01: the history column's own toggle (ChatColumnControl). */
  toggleSidebar?: () => void;
  /** CODE-UI-03: another app's own "new" (Code starts a new session); Chat leaves it out and gets a new thread. */
  onNew?: () => void;
  /** CODE-UI-03: stopping takes two Escapes inside 600 ms, so one stray press does not end a turn. */
  doubleEscape?: boolean;
}): () => void {
  const unregisterSidebarShortcut = registerSidebarToggleShortcut(toggleSidebar);
  // When the first Escape of a pair landed; null while no pair is open.
  let firstPressAt: number | null = null;
  function onKeyDown(event: KeyboardEvent) {
    const key = event.key.toLowerCase();
    const matches = (id: string) => {
      const shortcut = CHAT_COMMAND_SHORTCUTS.find((command) => command.id === id)?.shortcut;
      if (!shortcut) return false;
      const needsCommand = shortcut.includes("⌘/Ctrl+");
      const needsShift = shortcut.includes("⇧");
      const expectedKey = shortcut === "Esc" || shortcut.endsWith("Esc")
        ? "escape"
        : shortcut.slice(-1).toLowerCase();
      return (event.metaKey || event.ctrlKey) === needsCommand
        && event.shiftKey === needsShift
        && key === expectedKey;
    };
    if ((event.metaKey || event.ctrlKey) && key === "/") {
      event.preventDefault();
      setReferenceOpen(true);
    } else if (matches("new-chat")) {
      event.preventDefault();
      if (unavailable) return;
      if (onNew) onNew(); else void aui.threads.switchToNewThread();
    } else if (matches("focus-composer")) {
      event.preventDefault();
      document.querySelector<HTMLElement>('[aria-label="Message input"]')?.focus();
    } else if (matches("stop-reply") && isRunning && !event.defaultPrevented) {
      // ACTIVITY-01d: an Esc an open panel or menu already used to close
      // itself (Radix prevents its default) is not also a stop.
      event.preventDefault();
      if (!doubleEscape) {
        aui.thread.cancelRun();
        return;
      }
      const now = Date.now();
      if (firstPressAt !== null && now - firstPressAt <= 600) {
        firstPressAt = null;
        aui.thread.cancelRun();
      } else {
        firstPressAt = now;
      }
    }
  }
  window.addEventListener("keydown", onKeyDown);
  return () => {
    window.removeEventListener("keydown", onKeyDown);
    unregisterSidebarShortcut();
  };
}
