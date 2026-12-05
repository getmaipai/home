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
  { id: "chat", label: "Chat", groups: [{ heading: "Chat", rows: CHAT_SHORTCUTS.map(([label, keys]) => ({ label, keys })) }] },
];

/** The single shell-wide keyboard reference. */
export function ChatShortcutReference() {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (pageSheets > 0 || event.key !== "?" || event.metaKey || event.ctrlKey || event.altKey) return;
      const target = event.target as HTMLElement | null;
      if (target?.closest("input, textarea, select, [contenteditable='true'], [role='textbox']")) return;
      setOpen(true);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);
  return <ShortcutSheet open={open} onOpenChange={setOpen} tabs={tabs} title={i18n._({ id: "Keyboard shortcuts", message: "Keyboard shortcuts" })} />;
}

/** Chat and Code keep their own sheet and keyboard shortcuts (new chat or new session, hide the column, stop). Code passes its own "new" word. */
export function ChatShortcutReferenceInPage({ onNew, newLabel }: { onNew?: () => void; newLabel?: string; description?: string } = {}) {
  const aui = useAui();
  const isRunning = useAuiState((state) => state.thread.isRunning);
  const availability = useContext(ChatAvailabilityContext);
  const [open, setOpen] = useState(false);
  const chatColumn = useContext(ChatColumnControlContext);
  useEffect(() => { pageSheets += 1; return () => { pageSheets -= 1; }; }, []);
  useEffect(() => registerChatShortcuts({ aui, isRunning, unavailable: availability === "unavailable", setReferenceOpen: setOpen, toggleSidebar: chatColumn?.toggle, onNew }), [aui, availability, isRunning, chatColumn, onNew]);
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "?" || event.metaKey || event.ctrlKey || event.altKey) return;
      const target = event.target as HTMLElement | null;
      if (target?.closest("input, textarea, select, [contenteditable='true'], [role='textbox']")) return;
      setOpen(true);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);
  const chatTab = tabs.find((tab) => tab.id === "chat");
  const pageTabs = tabs.map((tab) => tab.id === "chat" && newLabel ? { ...tab, groups: tab.groups.map((group) => ({ ...group, rows: group.rows.map((row) => row.label === "New chat" ? { ...row, label: newLabel } : row) })) } : tab);
  const ordered = newLabel && chatTab ? [pageTabs.find((tab) => tab.id === "chat")!, ...pageTabs.filter((tab) => tab.id !== "chat")] : pageTabs;
  return <ShortcutSheet open={open} onOpenChange={setOpen} tabs={ordered} title={i18n._({ id: "Keyboard shortcuts", message: "Keyboard shortcuts" })} />;
}
