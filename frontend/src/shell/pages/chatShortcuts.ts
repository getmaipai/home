import type { AssistantClient } from "@assistant-ui/react";
import { CHAT_COMMAND_SHORTCUTS } from "@/apps/chat/chatCommands";

export const CHAT_SHORTCUTS = CHAT_COMMAND_SHORTCUTS.map(({ name, shortcut }) => [name, shortcut] as const);

// CHAT-01: the chat shortcuts find their control by a marker the markup already carries, never by an English aria-label, so the
// same binding works in every language. The composer's field sits inside the kit composer shell (`data-slot="aui_composer-shell"`),
// the conversation column's search is the kit section sidebar's own search slots, and the column toggle is either the kit sidebar's
// toggle or show button or the phone header's button pointing at the thread column.
/** Where the composer's text field lives, best marker first: the kit composer
 * shell's slot, then the kit field's own class, then any labelled field. */
export const COMPOSER_FIELD_SELECTORS = ['[data-slot="aui_composer-shell"] textarea', "textarea.aui-composer-input", "textarea[aria-label]"] as const;

/** The composer's text field, or null when the page draws none. Markers are tried in order, so the first hit is the real field
 * rather than whichever labelled textarea happens to sit earlier in the document. */
export function composerField(root: ParentNode = document): HTMLElement | null {
  for (const selector of COMPOSER_FIELD_SELECTORS) {
    const found = root.querySelector<HTMLElement>(selector);
    if (found) return found;
  }
  return null;
}
/** The conversation column's search control, open or closed. */
export const CHAT_SEARCH_SELECTOR = '[data-slot="section-sidebar-search"], [data-slot="section-sidebar-search-button"], [data-slot="section-sidebar-search-input"], [data-slot="section-sidebar-show"], button[aria-controls="next-chat-threads"]';
/** The conversation column's collapse/expand control, desktop or phone. */
export const SIDEBAR_TOGGLE_SELECTOR = '[data-slot="section-sidebar-toggle"], [data-slot="section-sidebar-show"], button[aria-controls="next-chat-threads"]';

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
      composerField()?.focus();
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
