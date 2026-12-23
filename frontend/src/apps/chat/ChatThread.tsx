import { useChatDraft } from "./chatDrafts";
import { i18n } from "@lingui/core";
import { ChatWorkspaceCards } from "@/shell/ChatWorkspaceCards";
import { ReadAloudBar } from "@/apps/chat/ReadAloudBar";
import { ReplyAnnouncer } from "@/shell/ReplyAnnouncer";
import { api } from "@/lib/api";
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore, type CSSProperties, type RefObject } from "react";
import { useAssistantDataUI, useAssistantToolUI, useAui, useAuiState, type ToolCallMessagePartComponent } from "@assistant-ui/react";
import { Thread, type ThreadComponents, type ThreadSlashCommand } from "@maipai/ui/src/elements/thread.aui";
import { setPendingChatFolder } from "@/apps/chat/chatThreadListAdapter";
import { AdminToolFallback, DATA_BINDINGS, MODEL_TRAILING_SLOT, THREAD_SLOTS, TOOL_BINDINGS, type DataBinding, type ToolBinding } from "@/apps/chat/elementBindings";
import { ChatConnectionBanner } from "@/apps/chat/chatConnectionBanner";
import { ChatThreadExtras } from "@/apps/chat/ChatThreadExtras";
import { ChatAvailabilityContext, engineDownReason } from "@/apps/chat/useChatAvailability";
import { useComposerFocus } from "@/apps/chat/useComposerFocus";
import { ChatColumnControlContext } from "@/apps/chat/chatColumnControl";
import { AdminContext, ChatAgeBandContext, ChatViewerOwnershipContext } from "@/apps/chat/chatThreadContexts";
import { messageForTurn } from "./chatTurnDeepLinkModel";
import { earlierState, loadOlderTurns } from "@/apps/chat/chatHistoryWindow";
import { useLiveChatFollow } from "@/apps/chat/useLiveChatFollow";
import { useEarlierMessages } from "@/apps/chat/useEarlierMessages";
import { useReplyFace } from "@/apps/chat/useReplyFace";
import { ASK_MODE, pickedComposerMode, setComposerPick, subscribeComposerMode } from "@/apps/chat/chatComposerHint";
import { useComposerModes, useComposerState } from "@/shell/composer/composerModes";
import "@/apps/chat/chatOriginHighlight.css";
import { useChatWorkspace } from "@/shell/chatWorkspacePane";
import { codeApi } from "@/apps/code/codeApi";
import { codeCommandDescriptions, codeStatusLine, compactFailureLine } from "@/apps/code/codeCommands";
import { AgentPlan } from "@maipai/ui/src/elements/agent-plan";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "@maipai/ui/src/ui/button";

type OriginHighlightStyle = CSSProperties & {
  "--origin-left": string;
  "--origin-top": string;
  "--origin-width": string;
  "--origin-height": string;
};

export type ChatExtrasContextValue = {
  rootRef: RefObject<HTMLDivElement | null>;
  canUseIncognito: boolean;
  focusChatSearch: () => void;
  toggleSidebar: () => void;
  openSettings?: () => void;
};

/** CHAT-18: how many older pages (50 turns each) a link to a turn may read back before the chat says the message is gone. */
const ORIGIN_MAX_PAGES = 20;

export const ChatExtrasContext = createContext<ChatExtrasContextValue | null>(null);

// SHARED-THREAD-01: the one thread composition. The chat page and the /dev/ui
// showcase both render this and nothing else for the thread; which Element
// renders what lives in elementBindings.ts. A page passes behaviour props (the
// runtime comes from the AssistantRuntimeProvider around this), never its own
// slot components. Chat-only wiring (providers for the artifact canvas,
// sources panel, ...) wraps this in the page; the contexts default safely.

function ElementBinding({ binding }: { binding: ToolBinding }) {
  useAssistantToolUI({ toolName: binding.toolName, render: binding.render, display: binding.display ?? "standalone" });
  return null;
}

function DataElementBinding({ binding }: { binding: DataBinding }) {
  useAssistantDataUI({ name: binding.name, render: binding.render });
  return null;
}

const BoundToolFallbackGuard: ToolCallMessagePartComponent = (props) => {
  const admin = useContext(AdminContext);
  const band = useContext(ChatAgeBandContext);
  if (!admin && (band === "child" || band === "teen" || band === "adult")) return null;
  return <AdminToolFallback {...props} />;
};

/** getmaipai/home#206: the longest Send waits for a saved chat to open. */
const OPENING_HOLD_MS = 15_000;

let lastWrittenWarmAt = 0;

export function ChatThread({ personId, temporary, onEditSend, thinkingModeVisible = false, canUseIncognito = false, onOpenSettings, openingConversationId, originConversationId, originTurnId, originMessageRole = "assistant", pageSlots, projectFolderId, focusKey, viewerIsOwner = true }: {
  /** Who is typing: keeps a half-written message per person and chat. */
  personId?: string | undefined;
  /** Incognito: the kit's temporary-thread styling. */
  temporary?: boolean;
  /** Called with the superseded turn id when an edited message is sent. */
  onEditSend?: (messageId: string, turnId?: string) => void;
  /** Gate for the composer's thinking mode control. */
  thinkingModeVisible?: boolean;
  /** The signed-in person can use Incognito. */
  canUseIncognito?: boolean;
  /** Open the app's Settings route. */
  onOpenSettings?: () => void;
  /** The saved chat the page is opening (its id from the address). Until
   * the thread list has switched to it, Send waits (getmaipai/home#206). */
  openingConversationId?: string;
  /** Optional Library deep link destination. */
  originConversationId?: string;
  originTurnId?: string;
  originMessageRole?: "user" | "assistant";
  /** Project-home content supplied through the shipped Thread page slots. */
  pageSlots?: Pick<ThreadComponents, "Welcome" | "WelcomeContent" | "BelowComposer" | "BelowComposerContent" | "emptyLayout" | "composerDensity" | "composerPlaceholder">;
  /** Route scope to start a fresh conversation in this project. */
  projectFolderId?: string;
  /** Changes each time the person arrives on Chat (the rail's Chat, New chat); the composer takes focus on each. */
  focusKey?: string;
  /** False for a shared or read-only thread opened by someone other than its owner. */
  viewerIsOwner?: boolean;
}) {
  const rootRef = useRef<HTMLDivElement>(null);
  const ageBand = useContext(ChatAgeBandContext);
  const { sessionId: workspaceSessionId } = useChatWorkspace();
  const queryClient = useQueryClient();
  const [todoVisible, setTodoVisible] = useState(true);
  const [, setCommandNotice] = useState<string | null>(null);
  const workspaceTranscript = useQuery({ queryKey: ["code-messages", workspaceSessionId, "tail"], queryFn: async () => (await codeApi.messagePage(workspaceSessionId!, undefined, 50)).messages, enabled: ageBand === "adult" && Boolean(workspaceSessionId), refetchInterval: 1000 });
  const workspacePlan = useMemo(() => [...(workspaceTranscript.data ?? [])].reverse().flatMap((message) => message.parts).find((part) => part.type === "plan"), [workspaceTranscript.data]);
  const workspaceCommands = useMemo<ThreadSlashCommand[] | undefined>(() => {
    if (ageBand !== "adult" || temporary || !workspaceSessionId) return undefined;
    return [
      { id: "compact", label: "/compact", description: codeCommandDescriptions.compact(), execute: async () => { try { const result = await codeApi.compact(workspaceSessionId); setCommandNotice(result.message); void queryClient.invalidateQueries({ queryKey: ["code-messages", workspaceSessionId] }); } catch { setCommandNotice(compactFailureLine()); } } },
      { id: "todo", label: "/todo", description: codeCommandDescriptions.todo(), execute: () => setTodoVisible((shown) => !shown) },
      { id: "status", label: "/status", description: codeCommandDescriptions.status(), execute: async () => { try { const [view, context] = await Promise.all([codeApi.view(workspaceSessionId), codeApi.context(workspaceSessionId)]); setCommandNotice(codeStatusLine(view.session, context.model_name)); } catch { setCommandNotice(i18n._({ id: "Workspace status is unavailable.", message: "Workspace status is unavailable." })); } } },
    ];
  }, [ageBand, queryClient, temporary, workspaceSessionId]);
  const replyFace = useReplyFace();
  // A new or switched chat (also from a menu item, which closes after the click) is an arrival too.
  const mainThreadId = useAuiState((s) => s.threads.mainThreadId);
  useComposerFocus(rootRef, `${focusKey ?? ""}:${mainThreadId}`);
  // COLUMN-01: the history column owns these (ChatColumn.tsx); the page
  // provides them, and a ChatThread shown outside the chat page has none.
  const chatColumn = useContext(ChatColumnControlContext);
  const focusChatSearch = useCallback(() => chatColumn?.openSearch(), [chatColumn]);
  const toggleSidebar = useCallback(() => chatColumn?.toggle(), [chatColumn]);
  // W2-D: Command F (Ctrl F off a Mac) opens the kit's find box over this thread, Escape closes it.
  const [findOpen, setFindOpen] = useState(false);
  const [findQuery, setFindQuery] = useState("");
  // CHAT-CALM-ERRORS-01d (design section 7): while the engine is down or
  // starting, the person can keep typing but Send waits for `ready`.
  // ENGINE-DOWN-UI-01: the same state also holds every other engine-dependent
  // control, through the kit Thread's one `engineDown` prop.
  const engineDown = engineDownReason(useContext(ChatAvailabilityContext));
  const aui = useAui();
  const originMessages = useAuiState((s) => s.thread.messages);
  const originIsLoading = useAuiState((s) => s.thread.isLoading);
  const originRemoteId = useAuiState((s) => s.threadListItem.remoteId);
  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      const root = rootRef.current;
      const target = event.target;
      if (!root || !(target instanceof Node) || !root.contains(target)) return;
      const key = event.key.toLowerCase();
      if ((event.metaKey || event.ctrlKey) && key === "f") {
        if (originMessages.length === 0) return;
        event.preventDefault();
        event.stopPropagation();
        setFindOpen(true);
        return;
      }
      if (findOpen && key === "escape") {
        event.preventDefault();
        event.stopPropagation();
        setFindOpen(false);
      }
    }
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [findOpen, originMessages.length]);
  useEffect(() => {
    if (!findOpen) return;
    rootRef.current?.querySelector<HTMLInputElement>('[data-slot="aui_thread-find"] input')?.focus();
  }, [findOpen]);
  const [originMissing, setOriginMissing] = useState(false);
  const [originHighlight, setOriginHighlight] = useState<OriginHighlightStyle | null>(null);
  const handledOrigin = useRef<string | null>(null);
  const originPages = useRef(0);
  // WRITTEN-WARM-01: opening the chat puts this person's prompt start back in the engine's cache (at most once every 5 minutes), so the first message is not read cold. Best effort.
  useEffect(() => {
    const now = Date.now();
    if (now - lastWrittenWarmAt < 5 * 60_000) return;
    lastWrittenWarmAt = now;
    try { void Promise.resolve(api.prewarmTurn?.("written")).catch(() => undefined); } catch { /* best effort */ }
  }, []);
  useEffect(() => {
    if (!originConversationId || !originTurnId || originRemoteId !== originConversationId || originIsLoading) return;
    const key = `${originConversationId}:${originTurnId}`;
    if (handledOrigin.current === key) return;
    setOriginMissing(false);
    const messageId = messageForTurn(originMessages.map((message) => ({
      id: message.id,
      role: message.role,
      turnId: typeof message.metadata?.custom?.turnId === "string" ? message.metadata.custom.turnId : undefined,
    })), originTurnId, originMessageRole);
    if (!messageId) {
      // CHAT-18: the turn may sit on an older page of a long chat: read back a page at a time (at most ORIGIN_MAX_PAGES) before giving up.
      if (earlierState(originConversationId).hasEarlier && originPages.current < ORIGIN_MAX_PAGES) {
        originPages.current += 1;
        void loadOlderTurns(originConversationId, () => aui.threads.reloadMainThread()).then((ok) => { if (!ok) { setOriginMissing(true); handledOrigin.current = key; } });
        return;
      }
      setOriginMissing(true);
      handledOrigin.current = key;
      return;
    }
    originPages.current = 0;
    let highlightTimer = 0;
    let removeScrollTracking = () => {};
    const openTimer = window.setTimeout(() => {
      const target = [...document.querySelectorAll<HTMLElement>("[data-message-id]")].find((element) => element.dataset.messageId === messageId);
      if (!target) return;
      const reduced = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;
      const updateHighlight = () => {
        const rect = target.getBoundingClientRect();
        setOriginHighlight({ "--origin-left": `${rect.left}px`, "--origin-top": `${rect.top}px`, "--origin-width": `${rect.width}px`, "--origin-height": `${rect.height}px` });
      };
      const trackScroll = () => updateHighlight();
      document.addEventListener("scroll", trackScroll, true);
      removeScrollTracking = () => document.removeEventListener("scroll", trackScroll, true);
      target.scrollIntoView?.({ behavior: reduced ? "auto" : "smooth", block: "center" });
      highlightTimer = window.setTimeout(() => {
        updateHighlight();
        highlightTimer = window.setTimeout(() => { removeScrollTracking(); setOriginHighlight(null); }, reduced ? 700 : 1800);
      }, reduced ? 0 : 350);
      handledOrigin.current = key;
    }, 0);
    return () => { window.clearTimeout(openTimer); window.clearTimeout(highlightTimer); removeScrollTracking(); };
  }, [aui, originConversationId, originIsLoading, originMessageRole, originMessages, originRemoteId, originTurnId]);
  // getmaipai/home#206: while a saved chat is still opening (a slow hub
  // answering for its details), the composer belongs to a blank placeholder
  // thread; a message sent there vanished when the saved chat replaced it.
  // Send waits while that blank placeholder stands in for the chat in the
  // address (never while another saved chat is showing), and at most
  // OPENING_HOLD_MS, so a switch that fails some other way never holds it
  // for good; the typed text moves into the opened chat.
  const mainRemoteId = useAuiState((s) => s.threadListItem.remoteId);
  const mainIsPlaceholder = useAuiState((s) => s.threadListItem.status === "new");
  const placeholderForSavedChat = openingConversationId !== undefined && mainIsPlaceholder && mainRemoteId !== openingConversationId;
  // Keyed by the chat being opened, so opening another chat starts afresh.
  const openingKey = placeholderForSavedChat ? openingConversationId : undefined;
  const [openingTimedOut, setOpeningTimedOut] = useState(false);
  useEffect(() => {
    setOpeningTimedOut(false);
    if (openingKey === undefined) return;
    const timer = setTimeout(() => setOpeningTimedOut(true), OPENING_HOLD_MS);
    return () => clearTimeout(timer);
  }, [openingKey]);
  const opening = openingKey !== undefined && !openingTimedOut;
  // One answer style, Max: Send waits until the lease is ready (the composer notice says why).
  const sendHeld = opening;
  // Text typed while the placeholder stands in for the chat (even past the
  // cap) moves into the opened chat's composer, so nothing typed is lost in
  // the switch. Only what changed during the open moves: a draft that was
  // already in the box beforehand stays where it was typed.
  useEffect(() => {
    if (!projectFolderId) return;
    let active = true;
    void Promise.resolve(aui.threads().switchToNewThread()).then(() => {
      if (!active) return;
      return aui.threads().reload().then(() => {
        if (active) setPendingChatFolder({ threadId: aui.threads().getState().mainThreadId, folderId: projectFolderId });
      });
    });
    return () => { active = false; };
  }, [aui, projectFolderId]);
  const composerText = useAuiState((s) => s.composer.text);
  // A temporary chat keeps nothing, so it keeps no draft either.
  useChatDraft(temporary || openingKey !== undefined ? undefined : personId, mainRemoteId ?? "new", composerText, useCallback((text: string) => aui.composer().setText(text), [aui]));
  const carry = useRef<{ before: string; latest: string } | null>(null);
  useEffect(() => {
    if (openingKey === undefined) return;
    const text = aui.composer().getState().text;
    carry.current = { before: text, latest: text };
  }, [openingKey, aui]);
  useEffect(() => {
    if (openingKey !== undefined && carry.current) carry.current.latest = composerText;
  }, [openingKey, composerText]);
  useEffect(() => {
    if (openingKey !== undefined) return;
    const typed = carry.current;
    carry.current = null;
    if (!typed || !typed.latest || typed.latest === typed.before) return;
    if (!aui.composer().getState().text) aui.composer().setText(typed.latest);
  }, [openingKey, aui]);
  // ONE-COMPOSER-2026-11-13 (COMPOSER-04): the kit draws the mode pill, slots and chips inside Thread; Home passes the hub's data and keeps the
  // pick for the one send that follows (chatComposerHint.ts). A person with plain chat only gets today's composer unchanged.
  const modeData = useComposerModes();
  const composer = useComposerState(modeData, useCallback((text: string) => aui.composer().setText(text), [aui]));
  const storedMode = useSyncExternalStore(subscribeComposerMode, pickedComposerMode);
  const { mode: pickedMode, setMode: pickMode, settings: pickedSettings } = composer;
  useEffect(() => { if (storedMode !== pickedMode) pickMode(storedMode); }, [storedMode, pickMode]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    const { tier, ...chips } = pickedSettings;
    setComposerPick(pickedMode, tier !== undefined ? { ...chips, quality: tier } : chips);
  }, [pickedMode, pickedSettings]);
  // Plain chat keeps the Thread's own placeholder (or the project's), so the Ask mode carries none.
  const chatModes = useMemo(() => composer.kitModes.map((m) => (m.id === ASK_MODE ? { ...m, placeholder: undefined } : m)), [composer.kitModes]);
  const composerModes = useMemo(() => modeData.modes.length > 1 ? { modes: chatModes, mode: composer.mode, onModeChange: composer.setMode, quality: composer.quality } : undefined, [modeData.modes.length, chatModes, composer.mode, composer.setMode, composer.quality]);
  // A mode with reference slots or presets (Picture, Video) needs the kit's unified panel: its own text line, the references above it, the options row below.
  // The slim one-row composer has no room for them, so only those modes leave compact density; Ask and plain chat keep it.
  const pickedKitMode = chatModes.find((m) => m.id === composer.mode);
  const roomyComposer = composerModes !== undefined && ((pickedKitMode?.references?.length ?? 0) > 0 || Boolean(pickedKitMode?.presets));
  // CHAT-18: older turns of a long chat (the kit's "Show earlier messages", pressed on reaching the top).
  const isStreaming = useAuiState((s) => s.thread.isRunning);
  const rebuildThread = useCallback(() => aui.threads.reloadMainThread(), [aui]);
  const earlier = useEarlierMessages(mainRemoteId, rootRef, isStreaming, originMessages.length, rebuildThread);
  // CHAT-17: the same chat open on another device shows its new turns here within a few seconds.
  useLiveChatFollow(mainRemoteId, temporary, isStreaming, rootRef, rebuildThread);
  const extraContext = useMemo(() => ({ rootRef, canUseIncognito, focusChatSearch, toggleSidebar, openSettings: onOpenSettings }), [canUseIncognito, focusChatSearch, onOpenSettings, toggleSidebar]);
  return (
    <div
      ref={rootRef}
      tabIndex={-1}
      onPointerDownCapture={(event) => {
        const target = event.target;
        if (target instanceof Element && target.closest("input, button, a, textarea, select, [contenteditable='true']")) return;
        rootRef.current?.focus();
      }}
      className="relative flex min-h-0 flex-1 flex-col outline-none"
    >
      {TOOL_BINDINGS.map((binding) => <ElementBinding key={binding.toolName} binding={binding} />)}
      {DATA_BINDINGS.map((binding) => <DataElementBinding key={binding.name} binding={binding} />)}
      <ReplyAnnouncer />
      <div className="flex justify-center">
        <ChatConnectionBanner />
      </div>
      <ChatExtrasContext.Provider value={extraContext}>
        {originMissing ? <p role="status" className="px-4 py-2 text-sm text-muted-foreground">{i18n._({ id: "That message is no longer available. This chat is open at the end.", message: "That message is no longer available. This chat is open at the end." })}</p> : null}
        {originHighlight ? <div data-origin-highlight aria-hidden="true" className="pointer-events-none z-50 rounded-lg border-2 border-primary bg-primary/10 motion-reduce:transition-none" style={{ "--origin-left": originHighlight["--origin-left"], "--origin-top": originHighlight["--origin-top"], "--origin-width": originHighlight["--origin-width"], "--origin-height": originHighlight["--origin-height"] } as CSSProperties} /> : null}
        <ReadAloudBar />
        <ChatViewerOwnershipContext.Provider value={viewerIsOwner}>
        <Thread
          tourId="chat.thread"
          composerTourId="chat.composer"
          sendButtonTourId="chat.send"
          temporary={temporary}
          slashCommands={workspaceCommands}
          scrollToBottomOffset={56}
          components={{
            ...THREAD_SLOTS,
            ToolFallback: BoundToolFallbackGuard,
            composerNoticeLayout: "wrap",
            // CHAT-COMPOSER-SLOT-01: the notice line is always there, empty or not.
            composerNoticeReserve: true,
            BelowComposer: () => <>
              {THREAD_SLOTS.BelowComposer?.()}
              <ChatWorkspaceCards person={{ age_band: ageBand }} />
              {workspacePlan?.type === "plan" && workspacePlan.items.length ? <section aria-label={i18n._({ id: "Task list", message: "Task list" })}>
                <div><h2>{i18n._({ id: "Task list", message: "Task list" })}</h2><Button variant="ghost" size="sm" onClick={() => setTodoVisible((shown) => !shown)}>{i18n._({ id: todoVisible ? "Hide task card" : "Show task card", message: todoVisible ? "Hide task card" : "Show task card" })}</Button></div>
                {todoVisible ? <AgentPlan steps={workspacePlan.items.map((item) => item.done ? `✓ ${item.text}` : item.text)} activeIndex={workspacePlan.items.filter((item) => item.done).length} title={i18n._({ id: "Plan", message: "Plan" })} /> : null}
              </section> : null}
            </>,
            onEditSend,
            sendHeld,
            engineDown,
            replyFace,
            find: findOpen ? { query: findQuery, onQueryChange: setFindQuery } : undefined,
            // CHAT-ACTION-ROW-01: copy, listen, rate, refresh and more sit under every reply, as in ChatGPT, not only the last.
            assistantActionBarAutohide: "never",
            earlier,
            ThreadViewportExtra: ChatThreadExtras,
            viewport: {
              turnAnchor: "bottom",
              autoScroll: true,
              scrollToBottomOnRunStart: true,
              scrollToBottomOnInitialize: true,
              scrollToBottomOnThreadSwitch: true,
            },
            ...(thinkingModeVisible ? { ComposerExtraEnd: MODEL_TRAILING_SLOT } : {}),
            ...(composerModes ? { composerModes } : {}),
            ...pageSlots,
            ...(roomyComposer ? { composerDensity: undefined } : {}),
          }}
        />
        </ChatViewerOwnershipContext.Provider>
      </ChatExtrasContext.Provider>
    </div>
  );
}
