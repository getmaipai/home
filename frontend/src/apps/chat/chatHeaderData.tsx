import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from "react";

/** CHAT-HEADER-01: the shell header's own `headerExtra` slot (ui-v0.5.35,
 * `useHeaderExtra(Component)`) takes a stable COMPONENT reference, mounted
 * by FullLayout's own Header - a sibling of `/chat`'s own Outlet
 * content, never a descendant of it. That means `ChatHeaderBar` (the
 * component ChatPage.tsx hands to `useHeaderExtra`) renders OUTSIDE
 * ChatPage's own AssistantRuntimeProvider tree, so it can't call
 * `useAui()`/`useAuiState()` directly - there is no runtime in its own
 * ancestry to read.
 *
 * This context bridges the gap: RoutesInner (Routes.tsx) provides
 * it, wrapping every `/*` page; a small always-mounted component
 * INSIDE ChatPage's own runtime tree (which does have real access)
 * pushes fresh data into it on every relevant change; `ChatHeaderBar`
 * reads it back out. Plain data and callbacks, never JSX or a component
 * reference - a data context is exactly what the shipped slot's own
 * ComponentType shape doesn't provide for itself, and the alternative
 * (hoisting the whole assistant-ui runtime provider above every shell
 * page just so the header can reach it) would mount a chat runtime on
 * pages that have nothing to do with chat. */
export interface ChatHeaderData {
  title: string;
  /** An opened chat whose title has not arrived yet (neither the thread list nor the conversation record has it): the phone header holds its title trigger and sub-line until it does. */
  titlePending?: boolean;
  ttsAvailable: boolean;
  autoReadReplies: boolean;
  onAutoReadRepliesChange: (enabled: boolean) => void;
  onRename: (title: string) => Promise<void>;
  onDelete: () => Promise<void>;
  /** The same Pin / Unpin and Archive the history column's row menu has.
   * `pinnable` is false in a temporary chat (nothing is kept to pin). */
  pinnable: boolean;
  pinned: boolean;
  onPinChange: (pinned: boolean) => Promise<void>;
  onArchive: () => Promise<void>;
  companionId: string | null;
  conversationExists?: boolean;
  person?: import("@/lib/api").Roster;
  conversationId?: string;
  codingSessionId?: string | null;
  codingSessions?: Array<{ id: string; title: string }>;
  /** False when this person may not use coding: the header then offers no workspace item (unset counts as allowed). */
  codingAllowed?: boolean;
  onWorkspaceChange?: (sessionId: string | null) => Promise<void>;
  onStartWorkspace?: () => void;
  companionName?: string;
  assistantReplySignal?: string | number;
  companionSpeaking?: boolean;
  companionActivityLine?: string;
  /** The kit avatar ring for THIS chat (idle, thinking, working, needs-you, done), or none for an idle plain chat. */
  /** The phone header's muted second line for a coding chat (worker, project, state); a plain chat shows the companion's name. */
  phoneSubline?: string | undefined;
  companionRing?: import("@/apps/chat/chatPresence").PresenceRing;
  onOpenCompanion?: () => void;
  /** The signed-in person's selected companion for a not-yet-created chat. */
  defaultCompanionId?: string | null;
  companions: Array<{ id: string; name: string; tagline?: string; portrait?: string | null }>;
  onCompanionChange: (companionId: string | null) => Promise<void>;
  /** The history sheet's open state and toggle, for a phone, where the toggle sits in the shell bar beside the title. */
  sheetOpen?: boolean;
  onToggleSheet?: () => void;
  /** The phone title switcher's recent chats and the call that opens one. */
  switcher?: import("@/shell/TitleSwitcher").SwitcherData;
  /** True while the shell's top bar carries this header (a phone), so it draws as the phone row with the toggle first. */
  inShellBar?: boolean;
}

const ChatHeaderDataContext = createContext<{
  data: ChatHeaderData | null;
  setData: (data: ChatHeaderData | null) => void;
}>({ data: null, setData: () => {} });

// One page (ChatPage) writes, one component (ChatHeaderBar) reads -
// a plain useState here is exactly what that needs; RoutesInner
// wraps every shell page, but only a chat page ever calls the setter
// below, so a non-chat page's own render is never touched by this.
export function ChatHeaderDataProvider({ children }: { children: ReactNode }) {
  const [data, setData] = useState<ChatHeaderData | null>(null);
  return <ChatHeaderDataContext.Provider value={{ data, setData }}>{children}</ChatHeaderDataContext.Provider>;
}

export function useChatHeaderData(): ChatHeaderData | null {
  return useContext(ChatHeaderDataContext).data;
}

/** Sets the header's data for as long as the calling page stays
 * mounted; clears it on unmount.
 *
 * An infinite render loop, found live wiring a real
 * `ChatHeaderDataProvider` around `ChatPage` in a test for the
 * first time (every prior test rendered the page with no real
 * provider in its ancestry, so `setData` was the context's own
 * default no-op and this never actually ran): `data` is a fresh object
 * literal built on every render of the caller (`ChatHeaderDataBridge`,
 * `ChatPage.tsx`), never memoized - depending on its reference
 * directly re-runs this effect, and therefore calls `setData`, on
 * every single render. `setData` changes `ChatHeaderDataProvider`'s
 * own state, which re-renders every consumer of this context
 * INCLUDING THE CALLER ITSELF, producing another fresh object and
 * re-triggering the effect again, with nothing to ever settle it.
 * Depending on the actual primitive fields instead - the values that
 * genuinely distinguish one call from the next - breaks the cycle: a
 * ref always holds the latest full object (including its closures)
 * for the one effect run that actually happens on a real change, so
 * `onRename`/`onDelete` are never stale, but the effect itself stops
 * re-firing on identity churn alone. */
export function useSetChatHeaderData(data: ChatHeaderData | null): void {
  const { setData } = useContext(ChatHeaderDataContext);
  const dataRef = useRef(data);
  dataRef.current = data;
  const title = data?.title;
  const titlePending = data?.titlePending;
  const ttsAvailable = data?.ttsAvailable;
  const autoReadReplies = data?.autoReadReplies;
  const pinnable = data?.pinnable;
  const pinned = data?.pinned;
  const companionId = data?.companionId;
  const conversationExists = data?.conversationExists;
  const person = data?.person;
  const conversationId = data?.conversationId;
  const codingSessionId = data?.codingSessionId;
  const codingAllowed = data?.codingAllowed;
  const codingSessions = Array.isArray(data?.codingSessions) ? data.codingSessions.map(({ id, title }) => `${id}\u0000${title}`).join("\u0001") : undefined;
  const onWorkspaceChange = data?.onWorkspaceChange;
  const defaultCompanionId = data?.defaultCompanionId;
  const companions = data?.companions?.map(({ id, name, tagline, portrait }) => `${id}\u0000${name}\u0000${tagline ?? ""}\u0000${portrait ?? ""}`).join("\u0001");
  const companionName = data?.companionName;
  const assistantReplySignal = data?.assistantReplySignal;
  const companionSpeaking = data?.companionSpeaking;
  const companionActivityLine = data?.companionActivityLine;
  const companionRing = data?.companionRing;
  const phoneSubline = data?.phoneSubline;
  const sheetOpen = data?.sheetOpen;
  const switcherKey = data?.switcher?.items.map((i) => `${i.id}\u0000${i.title}\u0000${i.line ?? ""}\u0000${i.needsYou ? 1 : 0}`).join("\u0001");
  const inShellBar = data?.inShellBar;
  useEffect(() => {
    setData(dataRef.current);
    return () => setData(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- deliberately narrower than `data` itself; see this function's own comment above.
  }, [data === null, title, titlePending, ttsAvailable, autoReadReplies, pinnable, pinned, companionId, conversationExists, person?.id, person?.age_band, conversationId, codingSessionId, codingAllowed, codingSessions, onWorkspaceChange, companionName, assistantReplySignal, companionSpeaking, defaultCompanionId, companions, sheetOpen, inShellBar, companionActivityLine, companionRing, phoneSubline, switcherKey, setData]);
}
