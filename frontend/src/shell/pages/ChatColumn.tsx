import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import type { AssistantRuntime } from "@assistant-ui/react";
import { dateGroupLabel, startOfLocalDay } from "@maipai/ui/src/elements/thread-list.aui";
import type { SearchableThread } from "@maipai/ui/src/elements/thread-search";
import type { SectionSidebarGroup } from "@maipai/ui/src/primitives/SectionSidebar";
import { type ChatColumnControl } from "@/apps/chat/chatColumnControl";
import { readRailCollapsePreference, writeRailCollapsePreference } from "@/shell/railCollapsePreference";

// COLUMN-01 (owner, 2026-10-06: "the show/hide column is quirky, layout is
// busy, buttons are ugly"): the chat history column, rebuilt calm and
// ChatGPT-shaped. One hide/show control and quiet 36px rows.

export const CHAT_COLUMN_ID = "chat-rail";
const CHAT_COLUMN_SLOT = "chat-rail";
/** Below this width the column starts hidden (a default, never a lock). */
export const CHAT_COLUMN_AUTO_COLLAPSE_MAX_WIDTH = 1024;

/** Where "Chat settings" goes: Settings, Me tab, Chat section. */
export const CHAT_SETTINGS_PATH = "/settings/assistant/chat";

// The shared sidebar owns focus behavior for its collapse and search controls.

function isMacPlatform(): boolean {
  return typeof navigator !== "undefined" && /mac|iphone|ipad/i.test(navigator.platform || navigator.userAgent);
}

export function chatColumnShortcutLabel(): string {
  return isMacPlatform() ? "⌘B" : "Ctrl+B";
}

type ChatThreadListState = ReturnType<AssistantRuntime["threads"]["getState"]>;

export function useChatThreadListState(runtime: AssistantRuntime): ChatThreadListState {
  const threads = runtime.threads;
  const subscribe = useCallback((notify: () => void) => threads.subscribe(notify), [threads]);
  const getSnapshot = useCallback(() => threads.getState(), [threads]);
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

/** Use the kit's date grouping so search and the sidebar share the same buckets. */
export function searchableThreadsFor(state: ChatThreadListState, temporary: boolean): SearchableThread[] {
  const startOfToday = startOfLocalDay(new Date());
  return state.threadIds.flatMap((id): SearchableThread[] => {
    const item = state.threadItems[id];
    if (!item || item.status === "archived") return [];
    return [{
      id,
      title: item.title || "New Chat",
      group: dateGroupLabel(item.lastMessageAt, startOfToday),
      pinned: !temporary && Boolean(item.custom?.pinned),
    }];
  });
}

/** How many recent chats the phone menu drawer lists under New chat; the full list stays in the Chats sheet. */
export const CHAT_DRAWER_RECENT_LIMIT = 12;

/** CHAT-PHONE-SHEET-01: the phone menu drawer's rows for Chat, the same entries the desktop column lists, as the kit's drawer groups (`SectionSidebarDrawerSections`). */
export function chatDrawerGroups(state: ChatThreadListState, options: {
  temporary: boolean;
  newChatLabel: string;
  untitledLabel: string;
  recentLabel: string;
  newChatDisabled?: boolean;
  onNewChat: () => void;
  onOpen: (id: string) => void;
}): SectionSidebarGroup[] {
  const recent = state.threadIds.flatMap((id) => {
    const item = state.threadItems[id];
    return item && item.status !== "archived" ? [{ id, title: item.title || options.untitledLabel }] : [];
  }).slice(0, CHAT_DRAWER_RECENT_LIMIT);
  const groups: SectionSidebarGroup[] = [{
    id: "new",
    items: options.newChatDisabled ? [] : [{ id: "new-chat", label: options.newChatLabel, icon: "plus", href: "/chat", onClick: (event) => { event.preventDefault(); options.onNewChat(); } }],
  }];
  if (recent.length > 0) {
    groups.push({
      id: "recent",
      label: options.recentLabel,
      items: recent.map((row) => ({ id: row.id, label: row.title, icon: "message-square", href: "/chat", active: row.id === state.mainThreadId && !options.temporary, onClick: (event) => { event.preventDefault(); options.onOpen(row.id); } })),
    });
  }
  return groups.filter((group) => group.items.length > 0);
}

/** The desktop column's open or hidden state, remembered per browser, and
 * the phone sheet's open state. Chat and Code share it (CODE-UI-01): `railSlot` is the data-slot of the column the hook moves focus in. */
export function useChatColumn({ isDesktop, railSlot = CHAT_COLUMN_SLOT }: { isDesktop: boolean; railSlot?: string }) {
  const [collapsed, setCollapsed] = useState(() => {
    const stored = readRailCollapsePreference();
    if (stored !== null) return stored;
    return typeof window !== "undefined" && window.matchMedia(`(max-width: ${CHAT_COLUMN_AUTO_COLLAPSE_MAX_WIDTH}px)`).matches;
  });
  const [sheetOpen, setSheetOpen] = useState(false);
  const [search, setSearch] = useState("");
  const setCollapsedPreference = useCallback((next: boolean) => {
    collapsedRef.current = next;
    setCollapsed(next);
    writeRailCollapsePreference(next);
  }, []);
  const collapsedRef = useRef(collapsed);
  collapsedRef.current = collapsed;
  // Focus inside the column when Cmd/Ctrl+B hides it: the column goes inert, so focus moves to the header's show control.
  const focusShowAfterHide = useRef(false);
  const wasCollapsed = useRef(collapsed);
  useEffect(() => {
    const previous = wasCollapsed.current;
    wasCollapsed.current = collapsed;
    if (!isDesktop || previous === collapsed) return;
    if (collapsed) {
      if (!focusShowAfterHide.current) return;
      focusShowAfterHide.current = false;
      document.querySelector<HTMLElement>('[data-slot="section-sidebar-show"]')?.focus({ preventScroll: true });
      return;
    }
    // Showing from the header's control: its button leaves with the change, so focus goes back to the column's own hide control.
    if (document.activeElement && document.activeElement !== document.body) return;
    document.querySelector<HTMLElement>('[data-slot="section-sidebar-toggle"]')?.focus({ preventScroll: true });
  }, [collapsed, isDesktop]);

  const control = useMemo<ChatColumnControl>(() => ({
    toggle: () => {
      if (isDesktop) {
        focusShowAfterHide.current = !collapsedRef.current && Boolean(document.querySelector(`[data-slot="${railSlot}"]`)?.contains(document.activeElement));
        setCollapsedPreference(!collapsedRef.current);
      } else setSheetOpen(true);
    },
    openSearch: () => {
      if (isDesktop) setCollapsedPreference(false);
      else setSheetOpen(true);
    },
  }), [isDesktop, railSlot, setCollapsedPreference]);

  return {
    collapsed,
    sheetOpen,
    setSheetOpen,
    search,
    setSearch,
    setCollapsedPreference,
    control,
  };
}


/** The phone and tablet history column's sheet: Chat and Code both render `<SheetContent {...chatColumnSheetContent}>` (CODE-UI-03), so the sheet's edge, focus
 *  and Escape behaviour are defined once; each page puts its own sidebar inside. */
export const chatColumnSheetContent = {
  "data-chat-column-mobile": "",
  // Bottom-anchored and edge to edge (the kit's bottom side is inset-x-0 with the safe-area bottom padding, which `pb` must not undo, so no `p-0`).
  side: "bottom" as const,
  className: "h-[85dvh] max-h-[85dvh] gap-0 px-0 pt-0 [&_[data-slot='sheet-close']]:right-3 [&_[data-slot='sheet-close']]:top-3.5 lg:hidden",
  // While the search field has focus, Escape belongs to the field (it clears the text, then closes the field); only an Escape outside the field closes the sheet.
  onEscapeKeyDown: (event: KeyboardEvent) => {
    if (event.target instanceof HTMLInputElement && event.target.type === "search") event.preventDefault();
  },
  // The sheet takes focus itself rather than its first button, so opening it never pops that button's tooltip.
  onOpenAutoFocus: (event: Event) => {
    event.preventDefault();
    (event.currentTarget as HTMLElement | null)?.focus({ preventScroll: true });
  },
};

/** I13: from this width up (a tablet, or a narrow desktop pane) the chats list opens as a left drawer beside the dimmed thread; below it, as the phone's bottom sheet. */
export const CHAT_COLUMN_DRAWER_MIN_WIDTH = 600;

const chatColumnDrawerContent = {
  ...chatColumnSheetContent,
  side: "left" as const,
  className: "w-[320px] max-w-[85vw] gap-0 p-0 sm:max-w-[320px] [&_[data-slot='sheet-close']]:right-3 [&_[data-slot='sheet-close']]:top-3.5 lg:hidden",
};

export function chatColumnSheetFor(width: number) {
  return width >= CHAT_COLUMN_DRAWER_MIN_WIDTH ? chatColumnDrawerContent : chatColumnSheetContent;
}
