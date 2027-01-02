import { i18n } from "@lingui/core";
import { useContext, useEffect, useState } from "react";
import { ShortcutSheet, type ShortcutSheetTab } from "@maipai/ui/src/elements/shortcut-sheet";
import { useAui, useAuiState } from "@assistant-ui/react";
import { CHAT_SHORTCUTS, registerChatShortcuts } from "@/shell/pages/chatShortcuts";
import { ChatAvailabilityContext } from "@/apps/chat/useChatAvailability";
import { ChatColumnControlContext } from "@/apps/chat/chatColumnControl";

let pageSheets = 0; // while Chat or Code draws its own sheet (with its own words), the shell sheet leaves "?" alone

const tabs: ShortcutSheetTab[] = [
  { id: "everywhere", label: "Everywhere", groups: [{ heading: "Navigation", rows: [{ label: "Open command search", keys: ["Mod", "K"] }, { label: "Keyboard shortcuts", keys: "?" }] }] },
  { id: "studio", label: "Studio", groups: [{ heading: "Editing", rows: [
    { label: "Play or pause", keys: "Space" }, { label: "Split at playhead", keys: "S" }, { label: "Delete selection", keys: "D" },
    { label: "Delete", keys: "Delete" }, { label: "Ripple delete", keys: ["Shift", "Delete"] }, { label: "Redo", keys: ["Shift", "Z"] }, { label: "New", keys: "N" }, { label: "Keyboard shortcuts", keys: "?" },
  ] }] },
  { id: "library", label: "Library", groups: [{ heading: "Playback", rows: [{ label: "Play or pause", keys: "Space" }, { label: "Delete", keys: "Del" }] }] },
  { id: "chat", label: "Chat", groups: [{ heading: "Chat", rows: [...CHAT_SHORTCUTS.map(([label, keys]) => ({ label, keys })), { label: "Find in conversation", keys: ["Mod", "F"] }, { label: "Previous chat", keys: ["Alt", "↑"] }, { label: "Next chat", keys: ["Alt", "↓"] }, { label: "Change mode (in the message box)", keys: ["Shift", "Tab"] }] }] },
];

export const OPEN_SHORTCUTS_EVENT = "maipai:open-shortcuts";

/** The one keyboard reference sheet. The shell mounts it for "?"; Chat and Code mount their own with their words (Code says "New session") and the shell one steps aside. */
export function ChatShortcutReference({ newLabel, stopLabel, scope = "shell" }: { newLabel?: string; stopLabel?: string; scope?: "shell" | "page"; description?: string } = {}) {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (scope !== "page") return undefined;
    pageSheets += 1;
    return () => { pageSheets -= 1; };
  }, [scope]);
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if ((scope === "shell" && pageSheets > 0) || event.key !== "?" || event.metaKey || event.ctrlKey || event.altKey) return;
      const target = event.target instanceof Element ? event.target : null;
      if (target?.closest("input, textarea, select, [contenteditable='true'], [role='textbox']")) return;
      setOpen(true);
    };
    const onOpen = () => { if (scope === "page" || pageSheets === 0) setOpen(true); };
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener(OPEN_SHORTCUTS_EVENT, onOpen);
    return () => { window.removeEventListener("keydown", onKeyDown); window.removeEventListener(OPEN_SHORTCUTS_EVENT, onOpen); };
  }, [scope]);
  const shown = !newLabel && !stopLabel ? tabs : [
    ...tabs.filter((tab) => tab.id === "chat").map((tab) => ({ ...tab, groups: tab.groups.map((group) => ({ ...group, rows: group.rows.map((row) => {
      const next = newLabel && row.label === "New chat" ? { ...row, label: newLabel } : row;
      if (newLabel && (row.label === "Previous chat" || row.label === "Next chat")) return { ...next, label: row.label.replace("chat", "session") };
      return stopLabel && row.label === "Stop reply" ? { ...next, keys: stopLabel } : next;
    }) })) })),
    ...tabs.filter((tab) => tab.id !== "chat"),
  ];
  return <ShortcutSheet open={open} onOpenChange={setOpen} tabs={shown} title={i18n._({ id: "Keyboard shortcuts", message: "Keyboard shortcuts" })} />;
}

/** The Chat and Code keyboard shortcuts (new chat or session, hide the column, stop, and the rest). Draws nothing; Ctrl+/ asks the sheet above to open. */
export function ChatShortcutRegistration({ onNew, doubleEscape }: { onNew?: () => void; doubleEscape?: boolean } = {}) {
  const aui = useAui();
  const isRunning = useAuiState((state) => state.thread.isRunning);
  const availability = useContext(ChatAvailabilityContext);
  const chatColumn = useContext(ChatColumnControlContext);
  useEffect(() => registerChatShortcuts({ aui, isRunning, unavailable: availability === "unavailable", setReferenceOpen: () => { window.dispatchEvent(new Event(OPEN_SHORTCUTS_EVENT)); }, toggleSidebar: chatColumn?.toggle, onNew, doubleEscape }), [aui, availability, isRunning, chatColumn, onNew, doubleEscape]);
  return null;
}
