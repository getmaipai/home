import { i18n } from "@lingui/core";
import { useContext, useEffect, useState } from "react";
import { useAui, useAuiState } from "@assistant-ui/react";
import { ShortcutSheet, type ShortcutSheetTab } from "@maipai/ui/src/elements/shortcut-sheet";
import { CHAT_SHORTCUTS, registerChatShortcuts } from "@/shell/pages/chatShortcuts";
import { ChatAvailabilityContext } from "@/apps/chat/useChatAvailability";
import { ChatColumnControlContext } from "@/apps/chat/chatColumnControl";

const tabsFor = (newLabel?: string): ShortcutSheetTab[] => {
  const all: ShortcutSheetTab[] = [
  { id: "everywhere", label: "Everywhere", groups: [{ heading: "Navigation", rows: [{ label: "Open command search", keys: ["Mod", "K"] }, { label: "Keyboard shortcuts", keys: "?" }] }] },
  { id: "studio", label: "Studio", groups: [{ heading: "Editing", rows: [
    { label: "Play or pause", keys: "Space" }, { label: "Split at playhead", keys: "S" }, { label: "Delete selection", keys: "D" },
    { label: "Delete", keys: "Delete" }, { label: "Ripple delete", keys: ["Shift", "Delete"] }, { label: "Redo", keys: ["Shift", "Z"] }, { label: "New", keys: "N" }, { label: "Keyboard shortcuts", keys: "?" },
  ] }] },
  { id: "library", label: "Library", groups: [{ heading: "Playback", rows: [{ label: "Play or pause", keys: "Space" }, { label: "Delete", keys: "Del" }] }] },
  { id: "chat", label: "Chat", groups: [{ heading: "Chat", rows: CHAT_SHORTCUTS.map(([label, keys]) => ({ label: newLabel && label === "New chat" ? newLabel : label, keys })) }] },
];
  // Code passes its own "new" word and opens on the chat keys; the shared sheet opens on its first tab.
  return newLabel ? [...all.filter((tab) => tab.id === "chat"), ...all.filter((tab) => tab.id !== "chat")] : all;
};

/** The one keyboard reference. Chat mounts it bare; Code passes its own "new" action and the word for it. `description` is accepted for existing callers; the shared sheet has no description line. */
export function ChatShortcutReference({ onNew, newLabel }: { onNew?: () => void; newLabel?: string; description?: string } = {}) {
  const aui = useAui();
  const isRunning = useAuiState((state) => state.thread.isRunning);
  const availability = useContext(ChatAvailabilityContext);
  const [open, setOpen] = useState(false);
  const chatColumn = useContext(ChatColumnControlContext);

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

  return <ShortcutSheet open={open} onOpenChange={setOpen} tabs={tabsFor(newLabel)} title={i18n._({ id: "Keyboard shortcuts", message: "Keyboard shortcuts" })} />;
}
