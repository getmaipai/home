import { ComposerExtraControls } from "./chatThreadSlots";
import { OutHoldContext, OutHoldLine, useOutHold } from "@/shell/composer/useOutHold";
import { ComposerRowPicker } from "@/shell/composer/ComposerSlot";
import { RunsOnFacts } from "@/apps/code/CodeThread";
import { useChatDraft } from "./chatDrafts";
import { useJumpOffset } from "@/apps/chat/threadJumpBand";
import { i18n } from "@lingui/core";
import { ChatWorkspaceCards } from "@/shell/ChatWorkspaceCards";
import { ReadAloudBar } from "@/apps/chat/ReadAloudBar";
import { ReplyAnnouncer } from "@/shell/ReplyAnnouncer";
import { api } from "@/lib/api";
import { isMinor } from "@/lib/audience";
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore, type CSSProperties, type RefObject } from "react";
import { useAssistantDataUI, useAssistantToolUI, useAui, useAuiState, type ToolCallMessagePartComponent } from "@assistant-ui/react";
import { Thread, type ThreadComponents, type ThreadSlashCommand } from "@maipai/ui/src/elements/thread.aui";
import { setPendingChatFolder } from "@/apps/chat/chatThreadListAdapter";
import { AdminToolFallback, DATA_BINDINGS, MODEL_TRAILING_SLOT, THREAD_SLOTS, TOOL_BINDINGS, type DataBinding, type ToolBinding } from "@/apps/chat/elementBindings";
import { ChatConnectionBanner } from "@/apps/chat/chatConnectionBanner";
import { ComposerModeOverrideContext, type ComposerModeOverrides } from "@/apps/chat/composerAddMenu";
import { useCodingOn } from "@/shell/composer/useCodingOn";
import { setSkillPick } from "@/apps/chat/skillPick";
import { useUsableSkills } from "@/apps/chat/useUsableSkills";
import { useComposerSlashCommands } from "@/shell/composer/ComposerSlot";
import { ChatThreadExtras } from "@/apps/chat/ChatThreadExtras";
import { ChatAvailabilityContext, engineDownReason } from "@/apps/chat/useChatAvailability";
import { useComposerFocus } from "@/apps/chat/useComposerFocus";
import { ChatColumnControlContext } from "@/apps/chat/chatColumnControl";
import { AdminContext, ChatAgeBandContext, ChatViewerOwnershipContext } from "@/apps/chat/chatThreadContexts";
import { messageForTurn } from "./chatTurnDeepLinkModel";
import { chatWindowsVersion, earlierState, loadOlderTurns, subscribeChatWindows, windowOldestTurnId } from "@/apps/chat/chatHistoryWindow";
import { useLiveChatFollow } from "@/apps/chat/useLiveChatFollow";
import { useEarlierMessages } from "@/apps/chat/useEarlierMessages";
import { useSpeakerMarker } from "@/apps/chat/useSpeakerMarker";
import { ASK_MODE, pickedComposerMode, setComposerPick, subscribeComposerMode } from "@/apps/chat/chatComposerHint";
import { useIsPhoneLayout } from "@maipai/ui/src/hooks/useIsPhoneLayout";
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
  messageId: string;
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
  // Every known band (the context is always one of the three); an admin still sees the raw fallback.
  if (!admin && Boolean(band)) return null;
  return <AdminToolFallback {...props} variant="row" />;
};

/** getmaipai/home#206: the longest Send waits for a saved chat to open. */
const OPENING_HOLD_MS = 15_000;

let lastWrittenWarmAt = 0;

/** PREP-21: where a plain chat runs: this Home. A plain chat has no project folder to name. */
const ChatWhere = () => <RunsOnFacts computer={i18n._({ id: "Home", message: "Home" })} />;

export function ChatThread({ personId, temporary, onEditSend, thinkingModeVisible = false, canUseIncognito = false, onOpenSettings, openingConversationId, originConversationId, originTurnId, originMessageRole = "assistant", originNonce = 0, pageSlots, projectFolderId, focusKey, viewerIsOwner = true }: {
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
  /** CHAT-19: changes on every click of a search hit, so the same hit clicked again scrolls and highlights again. */
  originNonce?: number;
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
  const jumpOffset = useJumpOffset();
  const rootRef = useRef<HTMLDivElement>(null);
  const ageBand = useContext(ChatAgeBandContext);
  const adultBand = !isMinor({ age_band: ageBand, role: "child" });
  const { sessionId: workspaceSessionId } = useChatWorkspace();
  const queryClient = useQueryClient();
  const [todoVisible, setTodoVisible] = useState(true);
  const [, setCommandNotice] = useState<string | null>(null);
  const workspaceTranscript = useQuery({ queryKey: ["code-messages", workspaceSessionId, "tail"], queryFn: async () => (await codeApi.messagePage(workspaceSessionId!, undefined, 50)).messages, enabled: adultBand && Boolean(workspaceSessionId), refetchInterval: 1000 });
  const workspacePlan = useMemo(() => [...(workspaceTranscript.data ?? [])].reverse().flatMap((message) => message.parts).find((part) => part.type === "plan"), [workspaceTranscript.data]);
  const workspaceCommands = useMemo<ThreadSlashCommand[] | undefined>(() => {
    if (!adultBand || temporary || !workspaceSessionId) return undefined;
    return [
      { id: "compact", label: "/compact", description: codeCommandDescriptions.compact(), execute: async () => { try { const result = await codeApi.compact(workspaceSessionId); setCommandNotice(result.message); void queryClient.invalidateQueries({ queryKey: ["code-messages", workspaceSessionId] }); } catch { setCommandNotice(compactFailureLine()); } } },
      { id: "todo", label: "/todo", description: codeCommandDescriptions.todo(), execute: () => setTodoVisible((shown) => !shown) },
      { id: "status", label: "/status", description: codeCommandDescriptions.status(), execute: async () => { try { const [view, context] = await Promise.all([codeApi.view(workspaceSessionId), codeApi.context(workspaceSessionId)]); setCommandNotice(codeStatusLine(view.session, context.model_name)); } catch { setCommandNotice(i18n._({ id: "Folder status is unavailable.", message: "Folder status is unavailable." })); } } },
    ];
  }, [adultBand, queryClient, temporary, workspaceSessionId]);
  const codingOn = useCodingOn();
  const composerCommands = useComposerSlashCommands();
  const usableSkills = useUsableSkills();
  const skillCommands = useMemo<ThreadSlashCommand[]>(() => usableSkills.map((skill) => ({ id: skill.id, label: `/${skill.name.toLowerCase().replace(/\s+/g, "-")}`, description: skill.when_to_use, execute: () => setSkillPick({ id: skill.id, name: skill.name }) })), [usableSkills]);
  const allSlashCommands = useMemo(() => (workspaceCommands || composerCommands || skillCommands.length ? [...(workspaceCommands ?? []), ...(composerCommands ?? []), ...skillCommands] : undefined), [workspaceCommands, composerCommands, skillCommands]);
  const speakerMarker = useSpeakerMarker();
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
  const originScheduled = useRef<string | null>(null);
  const originCleanup = useRef<() => void>(() => {});
  useEffect(() => () => originCleanup.current(), []);
  const originWaitStart = useRef<number | null>(null);
  const [originWaitTick, setOriginWaitTick] = useState(0);
  // A read of older turns in flight must finish (and be seen) before the next page is asked for: the origin effect runs again when the window changes.
  const windowsVersion = useSyncExternalStore(subscribeChatWindows, chatWindowsVersion);
  // WRITTEN-WARM-01: opening the chat puts this person's prompt start back in the engine's cache (at most once every 5 minutes), so the first message is not read cold. Best effort.
  useEffect(() => {
    const now = Date.now();
    if (now - lastWrittenWarmAt < 5 * 60_000) return;
    lastWrittenWarmAt = now;
    try { void Promise.resolve(api.prewarmTurn?.("written")).catch(() => undefined); } catch { /* best effort */ }
  }, []);
  useEffect(() => {
    if (!originConversationId || !originTurnId || originRemoteId !== originConversationId || originIsLoading) return;
    const key = `${originConversationId}:${originTurnId}:${originNonce}`;
    if (handledOrigin.current === key) return;
    setOriginMissing(false);
    const messageId = messageForTurn(originMessages.map((message) => ({
      id: message.id,
      role: message.role,
      turnId: typeof message.metadata?.custom?.turnId === "string" ? message.metadata.custom.turnId : undefined,
    })), originTurnId, originMessageRole);
    if (!messageId) {
      // CHAT-18: the turn may sit on an older page of a long chat: read back a page at a time (at most ORIGIN_MAX_PAGES) before giving up.
      // Wait until the thread shows what the window holds: right after a switch it can still hold the previous page, and the window learns of an
      // older page before the thread draws it (reading that as "gone" or asking for yet another page would be wrong).
      const oldestHeld = windowOldestTurnId(originConversationId);
      if (oldestHeld && !originMessages.some((message) => message.metadata?.custom?.turnId === oldestHeld)) {
        // At most 3 seconds: a turn the thread never draws (it is not drawn at all) must not hold the answer back for good.
        originWaitStart.current ??= Date.now();
        const left = 3000 - (Date.now() - originWaitStart.current);
        if (left > 0) {
          const timer = window.setTimeout(() => setOriginWaitTick((tick) => tick + 1), left);
          return () => window.clearTimeout(timer);
        }
      }
      if (earlierState(originConversationId).loading) return;
      if (earlierState(originConversationId).hasEarlier && originPages.current < ORIGIN_MAX_PAGES) {
        originPages.current += 1;
        originWaitStart.current = null;
        void loadOlderTurns(originConversationId, () => aui.threads.reloadMainThread()).then((ok) => { if (!ok) { originWaitStart.current = null; setOriginMissing(true); handledOrigin.current = key; } });
        return;
      }
      originWaitStart.current = null;
      setOriginMissing(true);
      handledOrigin.current = key;
      return;
    }
    if (originScheduled.current === key) return;
    originScheduled.current = key;
    originCleanup.current();
    originPages.current = 0;
    originWaitStart.current = null;
    let highlightTimer = 0;
    let removeScrollTracking = () => {};
    const reduced = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;
    const findTarget = () => [...document.querySelectorAll<HTMLElement>("[data-message-id]")].find((element) => element.dataset.messageId === messageId) ?? null;
    const outOfView = (element: HTMLElement) => {
      const box = element.getBoundingClientRect();
      const frame = element.closest<HTMLElement>('[data-slot="aui_thread-viewport"]')?.getBoundingClientRect();
      return Boolean(frame && (box.bottom < frame.top || box.top > frame.bottom));
    };
    const showAt = (element: HTMLElement) => {
      const rect = element.getBoundingClientRect();
      setOriginHighlight({ "--origin-left": `${rect.left}px`, "--origin-top": `${rect.top}px`, "--origin-width": `${rect.width}px`, "--origin-height": `${rect.height}px`, messageId });
    };
    // The highlight belongs to the message found by id, once it exists and has stopped moving (an older window draws, the thread scrolls itself to the
    // newest message, images size): a fixed delay measured a rect that was still moving, or the wrong message. Its lifetime starts from that moment.
    const startedAt = Date.now();
    let lastKey = "";
    let stableTicks = 0;
    let shownAt = 0;
    const trackScroll = () => { const element = findTarget(); if (element && shownAt) showAt(element); };
    const tick = () => {
      const element = findTarget();
      const now = Date.now();
      if (!shownAt) {
        if (!element) {
          if (now - startedAt > 8000) { originScheduled.current = null; return; }
          highlightTimer = window.setTimeout(tick, 50);
          return;
        }
        if (stableTicks === 0 || outOfView(element)) element.scrollIntoView?.({ behavior: "instant", block: "center" });
        const rect = element.getBoundingClientRect();
        const rectKey = `${Math.round(rect.top)}:${Math.round(rect.height)}`;
        stableTicks = rectKey === lastKey ? stableTicks + 1 : 1;
        lastKey = rectKey;
        if (stableTicks < 4 && now - startedAt < 8000) { highlightTimer = window.setTimeout(tick, 50); return; }
        shownAt = now;
        handledOrigin.current = key;
        document.addEventListener("scroll", trackScroll, true);
        removeScrollTracking = () => document.removeEventListener("scroll", trackScroll, true);
        showAt(element);
      } else if (element) {
        if (outOfView(element)) element.scrollIntoView?.({ behavior: "instant", block: "center" });
        showAt(element);
      }
      if (now - shownAt >= (reduced ? 700 : 1800)) { removeScrollTracking(); setOriginHighlight(null); return; }
      highlightTimer = window.setTimeout(tick, 50);
    };
    const openTimer = window.setTimeout(tick, 0);
    // Not a cleanup of this run: the effect runs again when a poll touches the window, and that must not cancel the scroll checks and the highlight in flight.
    originCleanup.current = () => { window.clearTimeout(openTimer); window.clearTimeout(highlightTimer); removeScrollTracking(); };
  }, [aui, originConversationId, originIsLoading, originMessageRole, originMessages, originRemoteId, originTurnId, originNonce, windowsVersion, originWaitTick]);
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
  // PREP-49: a kept pick of a worker that is out of usage cannot be sent (Picture and the other modes are not the worker's).
  const workerHold = useOutHold(codingOn);
  const outHold = composer.mode === ASK_MODE ? workerHold : undefined;
  // Send waits while the chat is still opening, or while the picked worker is out.
  const sendHeld = opening || outHold !== undefined;
  const storedMode = useSyncExternalStore(subscribeComposerMode, pickedComposerMode);
  const { mode: pickedMode, setMode: pickMode, settings: pickedSettings } = composer;
  useEffect(() => { if (storedMode !== pickedMode) pickMode(storedMode); }, [storedMode, pickMode]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    const { tier, ...chips } = pickedSettings;
    setComposerPick(pickedMode, tier !== undefined ? { ...chips, quality: tier } : chips);
  }, [pickedMode, pickedSettings]);
  // Plain chat keeps the Thread's own placeholder (or the project's), so the Ask mode carries none.
  const chatModes = useMemo(() => composer.kitModes.map((m) => (m.id === ASK_MODE ? { ...m, placeholder: undefined } : m)), [composer.kitModes]);
  // One quiet row: while plain Ask is picked the kit sees Ask alone (no mode pill beside the box); the other modes are an override in the "+" menu.
  // Once one is picked the full list returns so the pill can switch back.
  const composerModes = useMemo(() => modeData.modes.length > 1 ? { modes: composer.mode === ASK_MODE ? chatModes.filter((m) => m.id === ASK_MODE) : chatModes, mode: composer.mode, onModeChange: composer.setMode, quality: composer.quality } : undefined, [modeData.modes.length, chatModes, composer.mode, composer.setMode, composer.quality]);
  const modeOverrides = useMemo<ComposerModeOverrides | null>(() => modeData.modes.length > 1 ? { modes: chatModes.map((m) => ({ id: m.id, label: m.label, icon: m.icon ?? "sparkles" })), mode: composer.mode, setMode: composer.setMode, askId: ASK_MODE } : null, [modeData.modes.length, chatModes, composer.mode, composer.setMode]);
  // A mode with reference slots or presets (Picture, Video) needs the kit's unified panel: its own text line, the references above it, the options row below.
  // The slim one-row composer has no room for them, so only those modes leave compact density; Ask and plain chat keep it.
  const pickedKitMode = chatModes.find((m) => m.id === composer.mode);
  const roomyComposer = composerModes !== undefined && ((pickedKitMode?.references?.length ?? 0) > 0 || Boolean(pickedKitMode?.presets));
  // CHAT-18: older turns of a long chat (the kit's "Show earlier messages", pressed on reaching the top).
  const isStreaming = useAuiState((s) => s.thread.isRunning);
  // PH3: a phone keeps its own one-row box; the row under the box is the wide screens'.
  const phoneBox = useIsPhoneLayout();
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
      <OutHoldContext.Provider value={outHold}>
      <ChatExtrasContext.Provider value={extraContext}>
        {originMissing ? <p role="status" className="px-4 py-2 text-sm text-muted-foreground">{i18n._({ id: "That message is no longer available. This chat is open at the end.", message: "That message is no longer available. This chat is open at the end." })}</p> : null}
        {originHighlight ? <div data-origin-highlight data-origin-message-id={originHighlight.messageId} aria-hidden="true" className="pointer-events-none z-50 rounded-lg border-2 border-primary bg-primary/10 motion-reduce:transition-none" style={{ "--origin-left": originHighlight["--origin-left"], "--origin-top": originHighlight["--origin-top"], "--origin-width": originHighlight["--origin-width"], "--origin-height": originHighlight["--origin-height"] } as CSSProperties} /> : null}
        <ReadAloudBar />
        <ChatViewerOwnershipContext.Provider value={viewerIsOwner}>
        <ComposerModeOverrideContext.Provider value={modeOverrides}>
        <Thread
          tourId="chat.thread"
          composerTourId="chat.composer"
          sendButtonTourId="chat.send"
          temporary={temporary}
          slashCommands={allSlashCommands}
          scrollToBottomOffset={jumpOffset}
          components={{
            ...THREAD_SLOTS,
            composerSuggestion: true,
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
            ...(outHold ? { ComposerHoldLine: OutHoldLine } : {}),
            engineDown,
            speakerMarker,
            find: findOpen ? { query: findQuery, onQueryChange: setFindQuery } : undefined,
            // CHAT-ACTION-ROW-01: copy, listen, rate, refresh and more sit under every reply, as in ChatGPT, not only the last.
            assistantActionBarAutohide: "never",
            earlier,
            ThreadViewportExtra: ChatThreadExtras,
            viewport: {
              turnAnchor: "bottom",
              followLimit: "reply-start",
              autoScroll: true,
              scrollToBottomOnRunStart: true,
              scrollToBottomOnInitialize: true,
              scrollToBottomOnThreadSwitch: true,
            },
            ...(thinkingModeVisible || codingOn ? { ComposerExtraEnd: MODEL_TRAILING_SLOT } : {}),
            ...(composerModes ? { composerModes } : {}),
            ...pageSlots,
            ...(roomyComposer ? { composerDensity: undefined } : {}),
            // PREP-21: on a wide screen every chooser sits in the row under the box, and the box keeps Add, the text, mic, voice and Send.
            ...(phoneBox ? {} : { composerUnderRow: true, ComposerFooterStart: ChatWhere, ...(composerModes && composer.mode === ASK_MODE ? { composerModes: { ...composerModes, modes: composerModes.modes.map((m) => ({ ...m, label: "" })) } } : {}), ComposerExtraEnd: ComposerExtraControls, ...(thinkingModeVisible || codingOn ? { ComposerFooterLead: ComposerRowPicker } : {}) }),
          }}
        />
        </ComposerModeOverrideContext.Provider>
        </ChatViewerOwnershipContext.Provider>
      </ChatExtrasContext.Provider>
      </OutHoldContext.Provider>
    </div>
  );
}
