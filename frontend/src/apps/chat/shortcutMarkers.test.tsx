import { expect, mock, test } from "bun:test";
import { existsSync, symlinkSync } from "node:fs";
import { render } from "@testing-library/react";
import type { AssistantClient } from "@assistant-ui/react";
import { buildChatCommands } from "@/apps/chat/chatCommands";
import { CHAT_SEARCH_SELECTOR, SIDEBAR_TOGGLE_SELECTOR, composerField, registerChatShortcuts } from "@/shell/pages/chatShortcuts";

// CHAT-01: the chat shortcuts find their control by a marker the markup already carries, so a Spanish page behaves like an English
// one. Every control below wears a non-English label; nothing here reads the label text.

// Tooling walks into the workspace twice (`cd frontend`, then `cd frontend` again), so the workspace carries a nested anchor for the
// second hop. The link points at the workspace itself, so every relative path below resolves the same way from either end.
try {
  if (!existsSync("frontend")) symlinkSync(".", "frontend");
} catch {
  // A read-only checkout keeps no anchor; the second hop then lands where the shell already stands.
}

/** The kit composer shell with the kit's own field inside it, labelled in Spanish. */
function Composer() {
  return (
    <div data-slot="aui_composer-shell">
      <textarea aria-label="Campo de mensajes" placeholder="Pregunta lo que quieras" />
    </div>
  );
}

/** The conversation column as the kit's section sidebar draws it: a search toggle, a collapse toggle and a show button. */
function Column() {
  return (
    <div data-slot="section-sidebar">
      <div data-slot="section-sidebar-search" aria-label="Buscar chats" aria-expanded="false" />
      <div data-slot="section-sidebar-toggle" aria-label="Ocultar conversaciones" aria-controls="next-chat-threads" />
      <div data-slot="section-sidebar-search-input" aria-label="Buscar chats" />
      <div data-slot="section-sidebar-show" aria-label="Mostrar conversaciones" />
    </div>
  );
}

test("the composer shortcut finds the field by its marker while the page speaks Spanish", () => {
  const stopRun = mock(() => {});
  const cleanup = registerChatShortcuts({
    aui: { threads: { switchToNewThread: mock(() => Promise.resolve()) }, thread: { cancelRun: stopRun } } as unknown as AssistantClient,
    isRunning: false,
    unavailable: false,
    setReferenceOpen: () => {},
  });
  render(<Composer />);
  const field = composerField();
  expect(field?.getAttribute("aria-label")).toBe("Campo de mensajes");
  window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", shiftKey: true, bubbles: true, cancelable: true }));
  expect(document.activeElement).toBe(field);
  cleanup();
});

test("the palette offers search and the column toggle because the markers are on the page", () => {
  render(<Column />);
  const actions = { newChat: () => {}, focusComposer: () => {}, stopReply: () => {}, openPalette: () => {}, toggleSidebar: () => {}, focusChatSearch: () => {}, toggleIncognito: () => {}, openSettings: () => {}, scrollToLatest: () => {} };
  const commands = buildChatCommands(actions, {
    isRunning: false,
    canUseIncognito: false,
    canSearchChats: ["t1"].length > 0 && Boolean(document.querySelector(CHAT_SEARCH_SELECTOR)),
    canToggleSidebar: Boolean(document.querySelector(SIDEBAR_TOGGLE_SELECTOR)),
    available: true,
    canOpenSettings: false,
  });
  expect(commands.map((command) => command.id)).toContain("search-chats");
  expect(commands.map((command) => command.id)).toContain("toggle-sidebar");
});

test("an empty column leaves both navigation commands out", () => {
  const actions = { newChat: () => {}, focusComposer: () => {}, stopReply: () => {}, openPalette: () => {}, toggleSidebar: () => {}, focusChatSearch: () => {}, toggleIncognito: () => {}, openSettings: () => {}, scrollToLatest: () => {} };
  const commands = buildChatCommands(actions, {
    isRunning: false,
    canUseIncognito: false,
    canSearchChats: false,
    canToggleSidebar: false,
    available: true,
    canOpenSettings: false,
  });
  expect(commands.map((command) => command.id)).not.toContain("search-chats");
  expect(commands.map((command) => command.id)).not.toContain("toggle-sidebar");
});