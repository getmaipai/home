import type { AssistantClient } from "@assistant-ui/react";
import { CHAT_COMMAND_SHORTCUTS } from "@/apps/chat/chatCommands";

export const CHAT_SHORTCUTS = CHAT_COMMAND_SHORTCUTS.map(({ name, shortcut }) => [name, shortcut] as const);

// CHAT-01: the chat shortcuts find their control by a marker the markup already carries, never by an English aria-label, so the
// same binding works in every language. The composer's field sits inside the kit composer shell (`data-slot="aui_composer-shell"`),
// the conversation column's search is the kit section sidebar's own search slots, and the column toggle is either the kit sidebar's
// toggle or show button or the phone header's button pointing at the thread column.
/** Where the composer's text field lives, best marker first: the kit composer
 * shell's slot, then the kit field's own class. */
export const COMPOSER_FIELD_SELECTORS = ['[data-slot="aui_composer-shell"] textarea', "textarea.aui-composer-input"] as const;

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

/** True when a key belongs to whatever has focus: a text field holding words, or an open menu, list or dialog. */
function keyIsTaken(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false;
  if (target.closest('[role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"]')) return true;
  const field = target.closest<HTMLElement>("input, textarea, select, [contenteditable='true']");
  if (!field) return false;
  const words = field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement ? field.value : field.textContent ?? "";
  return field instanceof HTMLSelectElement || words.trim() !== "";
}

/** Option/Alt with Up or Down goes to the previous or next row of the open list (chats, or coding sessions). Browsers leave the pair free. */
export function registerStepShortcut(step: (delta: -1 | 1) => void): () => void {
  function onKeyDown(event: KeyboardEvent) {
    if (!event.altKey || event.metaKey || event.ctrlKey || event.shiftKey || event.defaultPrevented) return;
    if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
    if (keyIsTaken(event.target)) return;
    event.preventDefault();
    step(event.key === "ArrowUp" ? -1 : 1);
  }
  window.addEventListener("keydown", onKeyDown);
  return () => window.removeEventListener("keydown", onKeyDown);
}

/** The id `delta` rows from `current` in the list's own order, wrapping round; from outside the list it enters at the near end. */
export function stepThrough(ids: readonly string[], current: string | undefined, delta: -1 | 1): string | undefined {
  if (ids.length === 0) return undefined;
  const at = current === undefined ? -1 : ids.indexOf(current);
  const next = at < 0 ? (delta === 1 ? 0 : ids.length - 1) : (at + delta + ids.length) % ids.length;
  return ids[next] === current ? undefined : ids[next];
}

/** The chats in the order the column draws them: the ones that need the person (longest wait first), then pinned, then the rest (newest
 * first), a helper chat under the chat that started it. `visible` is the column's filter, when one is on. */
export function drawnChatOrder(threads: readonly { id: string; pinned?: boolean; at?: Date }[], rows: Readonly<Record<string, { attention?: boolean; parentId?: string | null } | undefined>> | undefined, visible: ReadonlySet<string> | null): string[] {
  const shown = threads.filter((thread) => !visible || visible.has(thread.id));
  const known = new Set(shown.map((thread) => thread.id));
  const parentOf = (id: string): string | undefined => {
    const parent = rows?.[id]?.parentId;
    return parent && parent !== id && known.has(parent) ? parent : undefined;
  };
  // A chat with no message yet counts as the newest, as the column counts it.
  const time = (thread: { at?: Date }) => thread.at?.getTime() ?? Number.MAX_SAFE_INTEGER;
  const top = shown.filter((thread) => !parentOf(thread.id));
  const waiting = top.filter((thread) => rows?.[thread.id]?.attention).sort((a, b) => time(a) - time(b));
  const calm = top.filter((thread) => !rows?.[thread.id]?.attention).sort((a, b) => time(b) - time(a));
  const withHelpers = (id: string): string[] => [id, ...shown.filter((thread) => parentOf(thread.id) === id).flatMap((thread) => withHelpers(thread.id))];
  return [...waiting, ...calm.filter((thread) => thread.pinned), ...calm.filter((thread) => !thread.pinned)].flatMap((thread) => withHelpers(thread.id));
}

/** Shift+Tab in the message box moves to the next mode on offer. It only picks: a mode that needs a yes still asks for it. A pick the person
 * turned down is passed over on the next press, so the key never stops at the same question. */
export function registerModeCycleShortcut({ modes, current, pick }: { modes: () => readonly string[]; current: () => string; pick: (mode: string) => void }): () => void {
  let offered: { from: string; mode: string } | null = null;
  function onKeyDown(event: KeyboardEvent) {
    if (event.key !== "Tab" || !event.shiftKey || event.metaKey || event.ctrlKey || event.altKey || event.defaultPrevented || event.repeat) return;
    if (!(event.target instanceof Element) || !event.target.closest('[data-slot="aui_composer-shell"]') || !event.target.closest("textarea, input, [contenteditable='true'], [role='textbox']")) return;
    const list = modes();
    const here = current();
    const next = stepThrough(list, offered?.from === here ? offered.mode : here, 1);
    if (next === undefined) return;
    event.preventDefault();
    offered = { from: here, mode: next };
    if (next !== here) pick(next);
  }
  window.addEventListener("keydown", onKeyDown);
  return () => window.removeEventListener("keydown", onKeyDown);
}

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
