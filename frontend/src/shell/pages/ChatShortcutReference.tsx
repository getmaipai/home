import { i18n } from "@lingui/core";
import { useEffect, useState } from "react";
import { ShortcutSheet, type ShortcutSheetTab } from "@maipai/ui/src/elements/shortcut-sheet";
import { CHAT_SHORTCUTS } from "@/shell/pages/chatShortcuts";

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
      if (event.key !== "?" || event.metaKey || event.ctrlKey || event.altKey) return;
      const target = event.target as HTMLElement | null;
      if (target?.closest("input, textarea, select, [contenteditable='true'], [role='textbox']")) return;
      setOpen(true);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);
  return <ShortcutSheet open={open} onOpenChange={setOpen} tabs={tabs} title={i18n._({ id: "Keyboard shortcuts", message: "Keyboard shortcuts" })} />;
}
