import { chatLevelOfPick, getPick, startNewChatPick } from "@/shell/composer/composerPick";
import { EmptyState } from "@maipai/ui/src/primitives/EmptyState";
import { RouteFallback } from "@/shell/RouteFallback";
import { useAssistantName } from "@/lib/useAssistantName";
import { i18n } from "@lingui/core";
import { starterGreeting } from "@/apps/chat/starterGreeting";
import { lazy, Suspense, useCallback, useContext, useEffect, useMemo, useRef, useState, } from "react";
import { describeMedia, useDeleteMediaAsk } from "@/apps/chat/chatDeleteMedia";
import { useRemixAsk } from "@/apps/chat/chatRemix";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@maipai/ui/src/dashboard/components/ui/alert-dialog";
import { Textarea } from "@maipai/ui/src/ui/textarea";
import { DeleteCancelled } from "@/apps/chat/chatThreadListAdapter";
import { isAdultBand, isChildBand, isChildRole, isMinor } from "@/lib/audience";
import { currentLocationIfGranted } from "@/lib/currentLocation";
import { Link, useLocation, useMatch, useNavigate, useSearchParams } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { notify } from "@/lib/notify";
import { voiceFailureMessage, type VoiceFailureKind } from "@maipai/home-backend/src/lib/failureCopy";
import { translateDescriptor } from "@/apps/chat/serverLines";
import { AssistantRuntimeProvider, useAui, useAuiState, useLocalRuntime, useRemoteThreadListRuntime } from "@assistant-ui/react";
import { useLockProof } from "@maipai/ui/src/elements/adult-lock";
import { ChatThread } from "@/apps/chat/ChatThread";
import { RetryWithCurrentCompanionSetterContext } from "@/apps/chat/chatThreadContexts";
import { PageContext } from "@/shell/pages/chatProjectPageContext";
import { isThreadPinned, ThreadListItems, ThreadListRoot, type ThreadListProjects } from "@maipai/ui/src/elements/thread-list.aui";
import { SectionSidebar, SectionSidebarDrawerSections, SectionSidebarShowButton } from "@maipai/ui/src/primitives/SectionSidebar";
import { SidebarProvider } from "@maipai/ui/src/dashboard/components/ui/sidebar";
import type { ProjectSettingsValue } from "@maipai/ui/src/elements/project-settings";
import { MarkdownDocument } from "@/shell/pages/MarkdownDocument";
import { SessionView, leadingMessages } from "@/apps/code/SessionView";
import { usePrefetchCodingChats } from "@/apps/code/usePrefetchCodingChats";
import { codeApi } from "@/apps/code/codeApi";
import { NewSession } from "@/apps/code/NewSession";
import { CODE_READINESS_KEY } from "@/apps/code/useCodeReadiness";
import { CodeNotReadyNote } from "@/apps/code/CodeNotReadyNote";
import { publishChatWorkspaceForAudience, setChatWorkspace } from "@/shell/chatWorkspacePane";
import { useChatSeenMark } from "@/shell/useChatSeenMark";
import { createWorkspaceSend } from "@/shell/chatWorkspaceSend";
import { useAttachingConversation } from "@/shell/attachingConversation";
import { takeBackUnsent } from "@/shell/agentHandoff";
import { useAgentHandoffConfirm } from "@/shell/useAgentHandoffConfirm";
// APPROVE-CARD-02: the confirm ask uses the kit ApprovalCard renderer
// registered in elementBindings.ts; this page supplies its lifted answer
// callback through ConfirmAskAnswerProvider below.
// The Elements' own smaller `Button` (not the dashboard `Button` this
// file otherwise uses), because this one renders as a sibling of Copy/
// Reload/etc INSIDE the assistant-ui action bar itself (matching what
// TooltipIconButton, thread.aui.tsx's own action-bar button, wraps) -
// the dashboard Button belongs to the surrounding page chrome, not this
// row.
import { CanvasSplit, CanvasSplitBody, CanvasSplitDocument, CanvasSplitHeader, CanvasSplitLine, CanvasSplitMessage, CanvasSplitThread } from "@maipai/ui/src/elements/canvas-split";
import { Alert, AlertDescription, AlertTitle } from "@maipai/ui/src/dashboard/components/ui/alert";
import { ImageEditContext } from "@maipai/ui/src/elements/attachment.aui";
import { ImageEditor } from "@maipai/ui/src/elements/image-editor";
import { useImageEditor } from "@/apps/chat/useImageEditor";
import { Button } from "@maipai/ui/src/ui/button";
import { ChatSearchResults } from "@/shell/chatSearch/ChatSearchResults";
import { ChatFindInSession } from "@/shell/chatSearch/ChatFindInSession";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@maipai/ui/src/ui/sheet";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@maipai/ui/src/ui/dialog";
import { VoiceConversation } from "@maipai/ui/src/elements/voice-conversation";
import { VoiceStage } from "@/shell/VoiceStage";
import { ShareIntake } from "@/shell/ShareIntake";
import { TooltipIconButton } from "@maipai/ui/src/elements/tooltip-icon-button";
import { FilterMenu } from "@maipai/ui/src/elements/filter-menu";
import { useSidebarRows } from "@/shell/sidebar/useSidebarRows";
import { SidebarUsage } from "@/shell/sidebar/SidebarUsage";
import { SidebarComputers } from "@/shell/sidebar/SidebarComputers";
import { changeFilter, filterGroups, visibleThreadIds, type RowFilter } from "@/shell/sidebar/sidebarRows";
import { AsyncState } from "@maipai/ui/src/primitives/AsyncState";
import { useBreakpoint } from "@maipai/ui/src/hooks/useBreakpoint";
import { getIcon } from "@maipai/ui/src/icons";
import { cn } from "@maipai/ui/src/utils";
import { api, isOwnerOrAdminRole, canHaveTemporaryChatRole, readBareCompareStream, type BareCompareTrace, type ChatModelsResponse, type ChatSearchMessage, type EnginesOverview, type InstalledPackage, type Roster } from "@/lib/api";
import { useHubMutation } from "@/lib/useHubMutation";
import { NEW_SESSION_LIKE_EVENT, type NewSessionLike } from "@/lib/newSessionLike";
import { CHAT_CAPABILITIES_QUERY_KEY, chatCapabilitiesFrom, modelThinks, NO_CHAT_PICTURES } from "@/apps/chat/visionCapability";
import type { Conversation } from "@maipai/spec/gen/ts/conversation.js";
import { createChatModelAdapter } from "@/apps/chat/chatModelAdapter";
import { consumeSupersedes, setPendingSupersedes } from "@/apps/chat/chatEditSupersedes";
import { useKeyboardInset } from "@/shell/composer/useKeyboardInset";
import { consumeComposerHint } from "@/apps/chat/chatComposerHint";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@maipai/ui/src/ui/collapsible";
import { useChatListPaging } from "@/apps/chat/useChatListPaging";
import { CHAT_DELETE_RESTORED_EVENT, createChatThreadListAdapter, needsTitleCatchUp, resumeClosedConversation, setPendingChatFolder } from "@/apps/chat/chatThreadListAdapter";
import { clearSubmittedFeedback, createChatFeedbackAdapter } from "@/apps/chat/chatActionBar";
import { ChatActorContext } from "@/apps/chat/chatMemoryActions";
import { useMemoryStatusPoll } from "@/apps/chat/chatMemoryState";
import { createChatSpeechAdapter } from "@/apps/chat/chatSpeechAdapter";
import { createChatSuggestionAdapter } from "@/apps/chat/chatSuggestionAdapter";
import { consumeSkillPick, setSkillPick } from "@/apps/chat/skillPick";
import { AudioUploadsContext, PackageScopeContext, PhotoUploadsContext } from "@/apps/chat/composerAddMenu";
import "@/shell/pages/chatTouchTargets.css";
import "@/shell/pages/chatReplyMarkdown.css";
import { useWakeWordListening } from "@/apps/chat/useWakeWordListening";
import { LauncherBubble } from "@maipai/ui/src/elements/launcher-bubble";
import { recentSwitcherItems, type SwitcherData } from "@/shell/TitleSwitcher";
import { useSetChatHeaderData } from "@/apps/chat/chatHeaderData";
import { setChatCompanionSwitch } from "@/shell/chatCompanionSwitch";
import { ChatHeaderBar } from "@/apps/chat/chatHeaderBar";
import { useHeaderExtra } from "@maipai/ui/src/dashboard/layouts/full/vertical/header/HeaderExtraContext";
import { useIsPhoneLayout } from "@maipai/ui/src/dashboard/layouts/full/FullLayout";
import { useCompanionShells } from "@/lib/companionShells";
import { useVoiceCallReady } from "@/apps/chat/composerVoiceControls";
import { micHelp, useMicGate } from "@/lib/media/micGate";
import { copyMicDetails, lastMicFailure, micFailureLine } from "@/lib/voice/micDiagnostics";
import { VoiceSessionProvider } from "@/apps/chat/voiceSessionContext";
import { DictationLevelMeterProvider } from "@/apps/chat/composerDictationWaveform";
import { ChatAvailabilityContext, useChatAvailability, useChatComposerNotice, useVoiceAvailable } from "@/apps/chat/useChatAvailability";
import { useAmbientCompanion } from "@/shell/useAmbientCompanion";
import { chatAmbientRing, useSetAmbientRing, useSetAmbientWake } from "@/shell/ambientRing";
import { assistantText, isListening, isSpeaking as speakingSignal, isThinking, type SignalMessage } from "@/apps/chat/useCompanionSignals";
import { useLiveVoiceSession, WAKE_SESSION_IDLE_CLOSE_MS } from "@/apps/chat/liveVoiceSession";
import type { SttSocket } from "@/lib/voice/sttSocket";
import type { SttTimingExtras } from "@/lib/voice/sttContract";
import { voiceTraceUtterancesFromSearch } from "@/lib/voice/voiceTrace";
import { createLocalImageAttachmentAdapter } from "@/apps/chat/localImageAttachmentAdapter";
import { photoUploadsEnabledForBand } from "@/apps/chat/photoUploadAccess";
import { createSttDictationAdapter } from "@/lib/voice/sttDictationAdapter";
import { createSttSocket } from "@/lib/voice/sttSocket";
import type { LevelMeter } from "@/lib/voice/audioLevelMeter";
import { CompositeAttachmentAdapter, SimpleTextAttachmentAdapter } from "@assistant-ui/core";
import { useTabItem } from "@/shell/tabIdentity";
import { useChatVoiceTurnState } from "@/apps/chat/useChatVoiceTurnState";
import { ChatColumnControlContext } from "@/apps/chat/chatColumnControl";
import { useDrawerSections } from "@/shell/drawerSections";
import { CHAT_COLUMN_ID, CHAT_SETTINGS_PATH, chatColumnSheetFor, chatDrawerGroups, chatColumnShortcutLabel, searchableThreadsFor, useChatColumn, useChatThreadListState } from "@/shell/pages/ChatColumn";
import { INCOGNITO_DISCARDED_EVENT, useIncognitoContext } from "@/shell/incognitoContext";
import { useNotificationsQuery } from "@/shell/NotificationBell";
import { companionPaneLayout } from "@/shell/companionPaneLayout";
import { useSheetCoordinator } from "@/shell/sheetCoordinator";
import { AskHandoff } from "@/apps/chat/AskHandoff";
import { ChatShortcutReference, ChatShortcutRegistration } from "@/shell/pages/ChatShortcutReference";
import { drawnChatOrder, registerStepShortcut, stepThrough } from "@/shell/pages/chatShortcuts";
import { selectedSpeakerFromCache } from "@/apps/chat/selectedSpeaker";
import { incognitoHeaderCompanion } from "@/apps/chat/incognitoCompanion";
import { phoneSubline } from "@/apps/chat/chatPhoneHeader";
import { whereWords } from "@/apps/code/SessionRow";
import { workerWords } from "@/apps/code/codeThreadParts";
import { chatShellHeaderMode } from "@/apps/chat/chatShellHeaderMode";
import { useCompanionHeader } from "@/apps/chat/useCompanionHeader";
import { ArtifactOpenContext, AdminContext, ChatAgeBandContext, type CompareTarget, CompareOpenContext, SourcesOpenContext, DetailsOpenContext, ThinkingModeContext, ThinkingModeCapabilityContext, BareModeContext, TemporaryChatContext, DraftConversationContext, WakeWordPersonContext, ConnectionStateContext, ChatComposerNoticeContext, CompanionSpeechContext, type ConnectionState } from "@/apps/chat/chatThreadContexts";
import { ConfirmAskAnswerProvider, ReloadMainThreadProvider } from "@/apps/chat/chatToolUis";
import { CompareIcon, toolCallPartFromMessage, WelcomeGreetingContext } from "@/apps/chat/chatThreadSlots";
import { discardDraft } from "@/apps/chat/draftStore";
import { chatFoldersQueryKey, useChatProjects } from "@/apps/chat/chatProjects";
import { projectConversationRows, projectSourcesVisible } from "@/shell/pages/chatProjectPageModel";
import { useControlledConversationId } from "./useControlledConversationId";
import { errorLine } from "@/lib/hubReachability";
const CodeIcon = getIcon("code");

const VoiceSettingsIcon = getIcon("settings");
const LazyProjectHomeHeader = lazy(() => import("@maipai/ui/src/elements/project-home-page").then((module) => ({ default: module.ProjectHomeHeader })));
const LazyProjectHomeTabs = lazy(() => import("@maipai/ui/src/elements/project-home-page").then((module) => ({ default: module.ProjectHomeTabs })));

function useArtifactCanvas(artifactId: string | null) {
  return useQuery({
    queryKey: ["artifact-current", artifactId],
    queryFn: () => api.artifactCurrent(artifactId!),
    enabled: artifactId !== null,
  });
}

function useBareCompareCanvas(target: CompareTarget | null) {
  const [trace, setTrace] = useState<BareCompareTrace | null>(null);
  const [bareText, setBareText] = useState("");
  const [refused, setRefused] = useState(false);
  const [status, setStatus] = useState<"loading" | "streaming" | "done" | "error">("loading");
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const conversationId = target?.conversationId;
  const turnId = target?.turnId;
  const ourText = target?.ourText;

  useEffect(() => {
    if (conversationId === undefined || turnId === undefined || ourText === undefined) {
      setTrace(null);
      setBareText("");
      setRefused(false);
      setStatus("loading");
      setErrorMessage(null);
      return;
    }
    const controller = new AbortController();
    setTrace(null);
    setBareText("");
    setRefused(false);
    setStatus("loading");
    setErrorMessage(null);
    (async () => {
      try {
        const response = await api.compareTurnBare(conversationId, turnId, controller.signal);
        for await (const event of readBareCompareStream(response)) {
          if (event.type === "trace") {
            setTrace(event.trace);
            setStatus("streaming");
          } else if (event.type === "delta") {
            setBareText((text) => text + event.text);
            setStatus("streaming");
          } else if (event.type === "refused") {
            setRefused(true);
          } else if (event.type === "done") {
            setStatus("done");
          }
        }
      } catch (err) {
        if (controller.signal.aborted) return;
        setStatus("error");
        setErrorMessage(errorLine(err, "Could not compare with the bare model."));
      }
    })();
    return () => controller.abort();
  }, [conversationId, turnId, ourText, target]);

  return { trace, bareText, refused, status, errorMessage };
}

/** /chat: SHELL-02's slice 2 (docs/plans/shell-on-shadcndashboard-
 * 2026-09-21.md's own wiring table) - the Elements thread LIST
 * (ui/src/elements/thread-list.aui.tsx, self-contained: New Thread,
 * search, grouped items, rename, delete) joins slice 1's thread on
 * Home's existing thread-list adapter (chatThreadListAdapter.ts,
 * already proven by ChatPage.tsx): open a past conversation, continue
 * it, start a new one, delete one. `getConversationId` is real now
 * (`useRemoteThreadListRuntime`'s own `runtimeHook`, ChatPage.tsx's
 * exact pattern) - slice 1's "no thread list, so no id to resolve"
 * comment no longer applies.
 *
 * Pinning uses the kit's opt-in `pinnable` Element prop and the adapter's
 * existing `custom.pinned` persistence. Incognito passes it as false so
 * temporary threads never offer Pin.
 *
 * Slice 3 (tools and generative UI): weather's and almanac-date's own
 * structured result renders through the shipped `SpecSheet` Element
 * (`StructuredResultTools` above), keyed on the producing package's
 * real name - a package with a plain-text result is unaffected, and
 * every other tool call still renders through Thread's own built-in
 * `ToolFallback` (running/complete/fallback states, already shipped,
 * no wiring needed). Known gap, found in review, not this slice's own
 * call to fix (getmaipai/home#130): `structured_part` is computed
 * fresh on the live `done` event (chatModelAdapter.ts) but never
 * persisted - `conversation_turns` has no column for it, so
 * chatHistoryAdapter.ts's own reload path has nothing to rebuild a
 * tool-call part from. A spec-sheet card renders for the live turn,
 * then reverts to plain text the moment the page reloads or the
 * thread is reopened.
 *
 * Slice 4 (artifacts): the `write_document` package's own record
 * (`TurnValue.artifact`/the reload row's own `artifact` field, both
 * `{id, version}` only) renders as `ArtifactCard` inline
 * (`ArtifactTool` below), keyed on the one bundled package that
 * writes this record today. Clicking it opens `ArtifactCanvasPanel`
 * beside the thread on desktop, as a bottom Sheet on phone/tablet
 * (mirroring the retired `chatDocumentPane.tsx`'s own split); closing
 * it clears `openArtifactId`, never touches the thread. Unlike
 * `structured_part` (getmaipai/home#130), this survives reload: the
 * artifact record is really stored, so `api.artifactCurrent()`
 * resolves it fresh every time, live turn or history alike.
 *
 * Suggestions and attachments are each their own follow-up slice (the
 * wiring table's remaining rows). `speakReplies: false` still holds -
 * no "stop speaking" control on screen yet. */

function useChatRuntime(person: Roster, closeSheet: () => void, temporaryNext: boolean, voiceOpen: boolean, onArtifactReady: (artifactId: string) => void, setDraftConversationId: (id: string | undefined) => void, retryWithCurrentCompanionRef: { current: boolean }, tryCompanionIdRef: { current: string | undefined }, voiceTimingShared: { sttMs: { current: number | undefined }; finalAt: { current: number | undefined }; turnId: { current: string | undefined }; socket: { current: SttSocket | null }; outcome: { current: SttTimingExtras | undefined } }, folderId?: string, kindRef?: { current: "workspace" | undefined }, codeSubRef?: { current: "needs_you" | "archived" | undefined }, onCodeTotals?: (totals: { needsYou: number; archived: number } | null) => void, onCodeListFailed?: (failed: boolean) => void) {
  const temporaryModeRef = useRef(temporaryNext);
  temporaryModeRef.current = temporaryNext;
  const voiceTurn = useChatVoiceTurnState();
  const { turnSchedulerRef, liveVoiceActiveRef, pendingSpeechRef, pendingSpeculationRef, activeTurnRef, askAnswerRef, isSpeaking, speakingEndedAt, speechFailed } = voiceTurn;
  const voiceSttMsRef = voiceTimingShared.sttMs;
  const voiceFinalAtRef = voiceTimingShared.finalAt;
  const voiceTimingTurnIdRef = voiceTimingShared.turnId;
  const voiceTimingSocketRef = voiceTimingShared.socket;
  // VOICE-LIVE-02: true only while the live voice session (below) is
  // open - the one gate on `speakReplies` above, and `pendingSpeechRef` the
  // one flag `consumeSpoken` reads and clears, the same single-shot
  // shape `temporaryModeRef`/`packageScopeRef` already use.
  // HANDSFREE-01(a): automatic read-aloud is remembered per conversation.
  const [autoReadReplies, setAutoReadReplies] = useState(false);
  const autoReadRepliesRef = useRef(false);
  autoReadRepliesRef.current = autoReadReplies;
  const personIsAdult = isAdultBand(person.age_band);
  const isOwnerOrAdmin = isOwnerOrAdminRole(person.role);
  const enginesQuery = useQuery<EnginesOverview>({ queryKey: ["engines"], queryFn: () => api.engines(), enabled: isOwnerOrAdmin });
  const chatModelsQuery = useQuery<ChatModelsResponse>({ queryKey: ["chatModels"], queryFn: () => api.chatModels(), enabled: personIsAdult && !isOwnerOrAdmin });
  const photoSettingsQuery = useQuery({ queryKey: ["settings-values", `person:${person.id}`], queryFn: () => api.settingsValues(`person:${person.id}`) });
  const photoSettings = Array.isArray(photoSettingsQuery.data) ? photoSettingsQuery.data : [];
  const photoSetting = photoSettings.find((setting) => setting.key === "chat.photo_uploads");
  // Only an explicit, loaded value turns this on: nothing is sent while the setting is still loading.
  const weatherDefaultIsCurrent = photoSettings.find((setting) => setting.key === "weather.default_place")?.value === "current";
  const weatherDefaultIsCurrentRef = useRef(weatherDefaultIsCurrent);
  weatherDefaultIsCurrentRef.current = weatherDefaultIsCurrent;
  const photoUploadsEnabled = photoUploadsEnabledForBand(person.age_band, photoSetting);
  const chatRole = enginesQuery.data?.roles?.find((role) => role.id === "chat");
  // VISION-02d (rule 8): what each chat model can do, from its record
  // through the backend. A model with no thinking mode offers no
  // Instant/Thinking control and its turns never ask for thinking.
  const capabilitiesQuery = useQuery({
    queryKey: CHAT_CAPABILITIES_QUERY_KEY,
    queryFn: async () => chatCapabilitiesFrom(await api.chatCapabilities().catch(() => undefined)),
    // AUDIT-PERF-01: a model change refetches (the effect on currentModelId below); otherwise once a minute is enough.
    staleTime: 60_000,
    refetchInterval: 60_000,
    // Coming back to the tab still asks once, so a picture-reading model that just loaded shows without waiting.
    refetchOnWindowFocus: "always",
  });
  const chatCapabilities = capabilitiesQuery.data ?? NO_CHAT_PICTURES;
  // VISION-ATTACH-01: pictures can be attached when the chat model reads them or the vision model describes them.
  const imagePartsAvailable = chatCapabilities.pictures_attach;
  // ENGINE-DOWN-UI-01: the voice service's own health row (any person), not the
  // admin-only engines overview and never the chat engine.
  const ttsAvailable = useVoiceAvailable();
  const ttsAvailableRef = useRef(ttsAvailable);
  ttsAvailableRef.current = ttsAvailable;
  // APPROVE-CARD-01: armed by ConfirmAskAnswerProvider's own `respond`
  // callback (ConfirmToolRender's Allow once/Deny handlers, via
  // ConfirmAskAnswerContext), the same single-shot shape as
  // `pendingSpeechRef` above - `consumeAskAnswer` below reads and clears it.
  // VOICE-LIVE-02: chatModelAdapter.ts's own onSpeakingChange, relayed as
  // real state so useLiveVoiceSession (a sibling hook, not inside this
  // runtime hook) can react to the live scheduler's own start/end - nothing else
  // in this file reads it today, so no other caller changes.
  // A code review caught this: `isSpeaking` alone misses the case where a
  // reply never spoke at all (empty, or every sentence's TTS failed) -
  // onFirstAudio never fires, so onSpeakingChange(false) arrives with
  // React state ALREADY false, a same-value setState that never
  // re-renders and never re-runs useLiveVoiceSession's own effect, leaving
  // the call stuck on "Thinking" forever. Bumped on every `false` call
  // regardless of the previous value, so useLiveVoiceSession can depend on
  // this instead of `isSpeaking` alone to notice "speaking is over."
  const [connection, setConnection] = useState<ConnectionState>({ phase: "online" });
  const [searchParams, setSearchParams] = useSearchParams();
  const { threadId: controlledConversationId, adopt: adoptConversationId } = useControlledConversationId(searchParams.get("conversation") ?? undefined);
  // Archive first switches an active remote thread to the blank thread
  // before calling the adapter. Keep the identity of that just-deselected
  // conversation so the adapter's synchronous unsupported-action signal
  // can put the URL back if it matches the thread that was showing.
  const visibleConversationIdRef = useRef(searchParams.get("conversation") ?? undefined);
  const deselectedConversationIdRef = useRef<string | undefined>(undefined);
  const previousThreadIdRef = useRef<string | undefined>(undefined);
  // useSearchParams recreates its setter when the search params change.
  // Keep the adapter callback stable so a thread switch doesn't rebuild
  // the thread-list adapter and restart its runtime.
  const setSearchParamsRef = useRef(setSearchParams);
  setSearchParamsRef.current = setSearchParams;
  const onArchiveUnavailable = useCallback((remoteId: string) => {
    if (visibleConversationIdRef.current !== undefined || deselectedConversationIdRef.current !== remoteId) return;
    visibleConversationIdRef.current = remoteId;
    setDraftConversationId(remoteId);
    deselectedConversationIdRef.current = undefined;
    previousThreadIdRef.current = remoteId;
    adoptConversationId(remoteId);
    setSearchParamsRef.current({ conversation: remoteId }, { replace: true });
  }, [setDraftConversationId, adoptConversationId]);
  // PERSIST-CONV-01 / RESP-04: Thinking hydrates from the active
  // conversation settings and saves when changed. The model comes from
  // Stack and is not a chat-facing choice.
  const maxQueryClient = useQueryClient();
  const [thinking, setThinkingState] = useState(false);
  const thinkingRef = useRef(false);
  thinkingRef.current = thinking;
  const thinkingDirtyRef = useRef(false);
  const autoReadRepliesDirtyRef = useRef(false);
  const pendingNewConversationReadAloudRef = useRef<boolean | undefined>(undefined);
  const pendingNewConversationThinkingRef = useRef<boolean | undefined>(undefined);
  const settingsWriteRef = useRef<Promise<void>>(Promise.resolve());
  const queueReadAloudWrite = useCallback((conversationId: string, value: boolean) => {
    settingsWriteRef.current = settingsWriteRef.current
      .catch(() => {})
      .then(async () => {
        try {
          await api.setConversationSettings(conversationId, { read_aloud: value });
        } catch {
          notify.problem(i18n._({ id: "Could not save this chat's settings. Try again.", message: "Could not save this chat's settings. Try again." }));
        }
      });
  }, []);
  // The signed-in payload carries the backend's shared band. Keep model,
  // thinking and temporary-chat controls aligned with the turn gate.
  const thinkingAllowed = !isMinor(person) && canHaveTemporaryChatRole(person.role);
  const applyConversationThinking = useCallback((value: boolean) => {
    thinkingRef.current = value;
    setThinkingState(value);
  }, []);
  const applyAutoReadReplies = useCallback((value: boolean) => {
    autoReadRepliesRef.current = value;
    setAutoReadReplies(value);
  }, []);
  const setConversationAutoReadReplies = useCallback((value: boolean) => {
    autoReadRepliesDirtyRef.current = true;
    applyAutoReadReplies(value);
    const conversationId = visibleConversationIdRef.current;
    if (!conversationId) {
      pendingNewConversationReadAloudRef.current = value;
      return;
    }
    pendingNewConversationReadAloudRef.current = undefined;
    queueReadAloudWrite(conversationId, value);
  }, [applyAutoReadReplies, queueReadAloudWrite]);
  const setThinking = useCallback((value: boolean) => {
    thinkingDirtyRef.current = true;
    applyConversationThinking(value);
    const conversationId = visibleConversationIdRef.current;
    if (!conversationId) {
      pendingNewConversationThinkingRef.current = value;
      return;
    }
    settingsWriteRef.current = settingsWriteRef.current
      .catch(() => {})
      .then(async () => {
        try {
          await api.setConversationSettings(conversationId, { thinking: value });
        } catch {
          notify.problem(i18n._({ id: "Could not save this chat's settings. Try again.", message: "Could not save this chat's settings. Try again." }));
        }
      });
  }, [applyConversationThinking]);
  const onConversationSettingsLoaded = useCallback((conversationId: string, settings: Conversation["settings"]) => {
    if (visibleConversationIdRef.current !== conversationId) {
      if (visibleConversationIdRef.current === undefined) {
        visibleConversationIdRef.current = conversationId;
        previousThreadIdRef.current = conversationId;
      } else return;
    }
    if (!thinkingDirtyRef.current) applyConversationThinking(settings?.thinking ?? false);
    if (!autoReadRepliesDirtyRef.current) applyAutoReadReplies(settings?.read_aloud ?? false);
  }, [applyAutoReadReplies, applyConversationThinking]);
  const hydrateConversationSettings = useCallback(async (conversationId: string) => {
    const conversation = await api.conversation(conversationId);
    onConversationSettingsLoaded(conversationId, conversation.settings);
    return conversation;
  }, [onConversationSettingsLoaded]);
  const currentModelId = isOwnerOrAdmin ? chatRole?.model?.id : chatModelsQuery.data?.selectedModel?.id;
  const activeModelId = currentModelId;
  // AUDIT-PERF-01: the capabilities answer follows the chat model, so a model change refetches it at once.
  const lastCapabilitiesModelRef = useRef(currentModelId);
  useEffect(() => {
    if (lastCapabilitiesModelRef.current === currentModelId) return;
    lastCapabilitiesModelRef.current = currentModelId;
    void maxQueryClient.invalidateQueries({ queryKey: CHAT_CAPABILITIES_QUERY_KEY });
  }, [currentModelId, maxQueryClient]);
  const thinkingModeCapability = activeModelId
    ? chatCapabilities.thinking_modes[activeModelId] ?? chatCapabilities.thinking
    : chatCapabilities.thinking;
  const thinkingModeVisible = personIsAdult && activeModelId !== undefined;
  const currentModelThinksRef = useRef(true);
  currentModelThinksRef.current = modelThinks(chatCapabilities, activeModelId);
  // ADMIN-COMPARE-01 (b): bare mode. Deliberately session-local, never
  // consumed/reset per turn the way `thinking` is - it stays on for
  // every send until the admin turns it off, or the conversation
  // changes (below), whichever comes first. COORDINATOR's own ruling:
  // a mode that silently changes what the assistant IS must not be
  // able to outlive the investigation that turned it on - reloading
  // the page or switching conversations both end that investigation,
  // so neither carries it forward.
  const [bareMode, setBareMode] = useState(false);
  const bareModeRef = useRef(false);
  bareModeRef.current = bareMode;
  // SHELL-02 slice 6: the Apps menu's choice (composerAddMenu.tsx's
  // `PackageScopeContext`), single-shot like `thinkingRef` above.
  const [packageScope, setPackageScope] = useState<InstalledPackage | null>(null);
  const packageScopeRef = useRef<InstalledPackage | null>(null);
  packageScopeRef.current = packageScope;
  // The remote-thread runtime reloads its list when this adapter changes.
  // Incognito is an exclusive data source: its sessions never merge with
  // durable conversation rows.
  const folderIdRef = useRef(folderId);
  folderIdRef.current = folderId;
  // getmaipai/home#206: a saved chat that could not be opened releases the
  // Send hold ChatThread keeps while that chat is opening.
  const [unopenableConversationId, setUnopenableConversationId] = useState<string | undefined>(undefined);
  const forgetUnopenableConversation = useCallback(() => setUnopenableConversationId(undefined), []);
  // PREP-44: only a chat the hub says does not exist replaces the screen; any other failure keeps the message box.
  const [goneConversationId, setGoneConversationId] = useState<string | undefined>(undefined);
  const onOpenFailed = useCallback((id: string, notFound: boolean) => {
    setUnopenableConversationId(id);
    setGoneConversationId(notFound ? id : undefined);
  }, []);
  // A skill picked but not sent never follows another person.
  useEffect(() => () => setSkillPick(null), [person.id]);
  const threadListAdapter = useMemo(() => createChatThreadListAdapter(person.display_name, { personId: person.id, incognito: temporaryNext, folderIdRef, kindRef, codeSubRef, onCodeTotals, onCodeListFailed, onArchiveUnavailable, onSettingsLoaded: onConversationSettingsLoaded, onOpenFailed }), [person.id, person.display_name, temporaryNext, kindRef, codeSubRef, onCodeTotals, onCodeListFailed, onArchiveUnavailable, onConversationSettingsLoaded]);
  // SHELL-02 slice 6: the same real adapters ChatPage.tsx's composer
  // already uses - images plus, new here, text/Markdown files through
  // the shipped `SimpleTextAttachmentAdapter` (client-side only, no
  // route: it reads the file's own text, same as the image adapter
  // reads bytes into a data URL, no backend change needed). PDF and
  // office documents stay unbuilt: `documentExtraction.ts`'s Tika path
  // exists server-side but nothing wires it to a route or the turn
  // (COMPOSER-DOC-ATTACH-01, docs/BACKLOG.md) - a real gap, not this
  // slice's UI-composition scope.
  const imageAttachmentAllowedRef = useRef(photoUploadsEnabled && imagePartsAvailable);
  imageAttachmentAllowedRef.current = photoUploadsEnabled && imagePartsAvailable;
  const imageDisabledMessageRef = useRef("Pictures need a ready vision model.");
  imageDisabledMessageRef.current = !photoUploadsEnabled ? "That one isn't available here. Try something else." : "Pictures need a ready vision model.";
  const imageAttachmentAdapter = useMemo(() => createLocalImageAttachmentAdapter({
    enabled: () => imageAttachmentAllowedRef.current,
    disabledMessage: () => imageDisabledMessageRef.current,
  }), []);
  const textAttachmentAdapter = useMemo(() => new SimpleTextAttachmentAdapter(), []);
  const attachmentsAdapter = useMemo(() => {
    const composite = new CompositeAttachmentAdapter([imageAttachmentAdapter, textAttachmentAdapter]);
    // CompositeAttachmentAdapter snapshots child accept strings in its
    // constructor. Expose the union through a live getter so the shipped
    // file primitive can follow Stack capability changes without replacing
    // the active chat runtime.
    Object.defineProperty(composite, "accept", {
      configurable: true,
      enumerable: true,
      get: () => `${imageAttachmentAdapter.accept},${textAttachmentAdapter.accept}`,
    });
    return composite;
  }, [imageAttachmentAdapter, textAttachmentAdapter]);
  // DICT-01: read fresh (not cached at mount) since an install can finish
  // while this page is already open - `sttInstalled` below reads
  // `sttStatusQuery.data` live on every mic click, not this render's
  // snapshot. Defaults to installed while the query is still loading
  // (a one-time, near-instant fs check) rather than flashing the
  // not-installed message on a page that hasn't heard back yet.
  const sttStatusQuery = useQuery({ queryKey: ["stt-status"], queryFn: api.sttStatus });
  // VOICE-LIVE-04: a live AnalyserNode-backed meter, present only while
  // dictation is actually recording - composerDictationWaveform.tsx's own
  // gate on rendering any bars at all.
  const [dictationLevelMeter, setDictationLevelMeter] = useState<LevelMeter | null>(null);
  const dictationAdapter = useMemo(
    () =>
      createSttDictationAdapter({
        createSocket: createSttSocket,
        turnSchedulerRef,
        sttInstalled: () => sttStatusQuery.data?.installed ?? true,
        // A stable id (a review finding): repeated mic clicks while
        // still uninstalled re-fire this every time, and without an id
        // sonner stacks a new toast per click instead of replacing the
        // one already showing.
        onNotInstalled: () => notify.problem(i18n._({ id: "Voice input needs a one-time download that hasn't finished on this hub yet.", message: "Voice input needs a one-time download that hasn't finished on this hub yet." }), { id: "stt-not-installed" }),
        // Unlike ChatPage.tsx's own dictation, no auto-send here yet -
        // the brief for this slice is "speech into the text box", not
        // the old page's own send-on-final behavior; a household member
        // reviews and sends it themselves. Real either way: the
        // transcript lands in the composer through the adapter's own
        // `onSpeech`, independent of this callback.
        onFinalReady: () => {},
        onLevelMeter: setDictationLevelMeter,
      }),
    [sttStatusQuery.data, turnSchedulerRef],
  );

  // FEEDBACK-CANCEL-01: the feedback adapter un-lights a thumb through the
  // thread it belongs to.
  const runtimeRef = useRef<ReturnType<typeof useLocalRuntime>>(undefined);
  // A named, `use`-prefixed function, not an inline arrow - ChatPage.tsx's
  // own comment on why: `useRemoteThreadListRuntime` calls `runtimeHook`
  // from inside its own render, so react-hooks/rules-of-hooks needs the
  // naming convention to recognize this as a real hook call.
  function useChatRuntimeHook() {
    const aui = useAui();
    const chatModelAdapter = useMemo(
      () =>
        createChatModelAdapter({
          onDraftSent: () => { if (!temporaryModeRef.current) discardDraft(person.id, visibleConversationIdRef.current); },
          workspaceSend: createWorkspaceSend(maxQueryClient),
          onSendCancelled: ({ userId, replyId, text, files, pastes }) => { if (runtimeRef.current) takeBackUnsent(runtimeRef.current, userId, replyId, [text, pastes].filter(Boolean).join("\n\n"), files); },
          getConversationId: async () => {
            const { remoteId } = await aui.threadListItem().initialize();
            await settingsWriteRef.current;
            const conversation = await hydrateConversationSettings(remoteId);
            const pendingThinking = pendingNewConversationThinkingRef.current;
            if (pendingThinking !== undefined) {
              pendingNewConversationThinkingRef.current = undefined;
              // Instant is the default, so an untouched or explicitly
              // returned-to-default new thread needs no settings write.
              if (pendingThinking) {
                try {
                  await api.setConversationSettings(remoteId, { thinking: true });
                } catch {
                  notify.problem(i18n._({ id: "Could not save this chat's settings. Try again.", message: "Could not save this chat's settings. Try again." }));
                }
              }
            } else if (!thinkingDirtyRef.current) {
              applyConversationThinking(conversation.settings?.thinking ?? false);
            }
            const pendingReadAloud = pendingNewConversationReadAloudRef.current;
            if (pendingReadAloud !== undefined) {
              pendingNewConversationReadAloudRef.current = undefined;
              if (pendingReadAloud) queueReadAloudWrite(remoteId, true);
            }
            if (!autoReadRepliesDirtyRef.current) applyAutoReadReplies(conversation.settings?.read_aloud ?? false);
            await settingsWriteRef.current;
            return remoteId;
          },
          resumeConversationIfClosed: resumeClosedConversation,
          // RESP-04's own design: "the choice... is remembered per
          // person with the conversation" - Jesse found this broken
          // live, 2026-09-22 (choosing Thinking reverted to Instant
          // right after sending). This used to reset per turn, copied
          // from ChatPage.tsx's own "Think longer" (a genuinely
          // per-message opt-in there); RESP-04's control is a mode. Its
          // current value is hydrated from the conversation settings,
          // saved by its setter, and used on every send until changed.
          getThinking: () => (thinkingAllowed && currentModelThinksRef.current ? thinkingRef.current : undefined),
          getLevel: () => (isAdultBand(person.age_band) ? chatLevelOfPick(getPick()) : undefined),
          getAgeBand: () => person.age_band,
          getTryCompanionId: () => tryCompanionIdRef.current,
          getSelectedSpeaker: () => selectedSpeakerFromCache(maxQueryClient, person.id, visibleConversationIdRef.current, tryCompanionIdRef.current, temporaryModeRef.current && tryCompanionIdRef.current === undefined),
          consumeRetryWithCurrentCompanion: () => {
            const value = retryWithCurrentCompanionRef.current;
            retryWithCurrentCompanionRef.current = false;
            return value;
          },
          findReplacedSpeaker: ({ parentId, newMessageId }) => {
            const entries = runtimeRef.current?.thread.export().messages ?? [];
            const previous = entries.filter((entry) => entry.parentId === parentId && entry.message.role === "assistant" && entry.message.id !== newMessageId).at(-1);
            const answeredBy = previous?.message.role === "assistant" ? previous.message.metadata.custom.answered_by as { companion_id?: unknown } | null | undefined : undefined;
            return typeof answeredBy?.companion_id === "string" ? answeredBy.companion_id : undefined;
          },
          getCurrentLocation: () => (weatherDefaultIsCurrentRef.current ? currentLocationIfGranted(person.age_band) : Promise.resolve(undefined)),
          consumeSupersedes,
          consumeComposer: consumeComposerHint,
          consumePackageScope: () => {
            const value = packageScopeRef.current?.id;
            packageScopeRef.current = null;
            setPackageScope(null);
            return value;
          },
          consumeSkill: consumeSkillPick,
          consumeTemporary: () => {
            return temporaryModeRef.current || undefined;
          },
          // VOICE-LIVE-02: armed once, right before the live voice
          // session's own aui.composer.send() for its final transcript -
          // the single-shot shape every other per-send choice here
          // already uses.
          consumeSpoken: () => {
            const value = pendingSpeechRef.current || undefined;
            pendingSpeechRef.current = false;
            return value;
          },
          // STT-SMARTTURN-01: armed by the live voice session when the final matched its held run; this send confirms that run.
          consumeSpeculation: () => {
            const value = pendingSpeculationRef.current ?? undefined;
            pendingSpeculationRef.current = null;
            return value;
          },
          consumeVoiceTiming: () => {
            const value = voiceSttMsRef.current;
            voiceSttMsRef.current = undefined;
            // finalAt stays until the first playback is reported (it was cleared here, so the report never fired: 41 live turns had no playback time)
            return value;
          },
          onFirstPlayback: (at) => {
            const finalAt = voiceFinalAtRef.current;
            if (finalAt !== undefined && voiceTimingTurnIdRef.current) { voiceTimingSocketRef.current?.sendTiming?.(voiceTimingTurnIdRef.current, voiceSttMsRef.current ?? 0, Math.max(0, at - finalAt), undefined, voiceTimingShared.outcome.current); voiceFinalAtRef.current = undefined; }
          },
          onFirstSentencePlaybackTiming: (timing) => { const turnId = voiceTimingTurnIdRef.current; if (turnId) voiceTimingSocketRef.current?.sendTiming?.(turnId, voiceSttMsRef.current ?? 0, undefined, undefined, { ...voiceTimingShared.outcome.current, head_ms: timing.head_ms, offer_ms: timing.offer_ms, emit_ms: timing.emit_ms, ctx_enqueue: timing.ctx_enqueue, ctx_emit: timing.ctx_emit }); },
          onTurnId: (turnId) => { voiceTimingTurnIdRef.current = turnId; },
          onFirstSentence: () => { const finalAt = voiceFinalAtRef.current; if (finalAt !== undefined && voiceTimingTurnIdRef.current) voiceTimingSocketRef.current?.sendTiming?.(voiceTimingTurnIdRef.current, voiceSttMsRef.current ?? 0, undefined, Math.max(0, performance.now() - finalAt), voiceTimingShared.outcome.current); },
          onCuePlayback: (at) => { const finalAt = voiceFinalAtRef.current; if (finalAt !== undefined && voiceTimingTurnIdRef.current) voiceTimingSocketRef.current?.sendTiming?.(voiceTimingTurnIdRef.current, voiceSttMsRef.current ?? 0, undefined, undefined, voiceTimingShared.outcome.current, Math.max(0, at - finalAt)); },
          // APPROVE-CARD-01: armed once, right before ConfirmTool's own
          // respondToApproval handler calls aui.composer.send() - the
          // same single-shot shape consumeSpoken() above already uses.
          consumeAskAnswer: () => {
            const value = askAnswerRef.current;
            askAnswerRef.current = undefined;
            return value;
          },
          isBareMode: () => bareModeRef.current,
          onConnection: setConnection,
          // Jesse, live-found 2026-09-27: a synchronous write_document
          // reply's own artifact card used to sit there unopened until
          // clicked - the default now is to open it, the same way a
          // background project's own live completion does (below,
          // ProjectFinishedArtifact).
          onArtifactReady,
          onSpeakingChange: voiceTurn.onSpeakingChange,
          onSpeechError: voiceTurn.onSpeechError,
          turnSchedulerRef,
          activeTurnRef,
          // VOICE-LIVE-02: on only for the one send the live voice
          // session itself makes (liveVoiceActiveRef, set while the
          // session is open) - a typed message never speaks, unchanged
          // unless the conversation's session-local auto-read mode is
          // enabled and the TTS role is ready.
          speakReplies: () => liveVoiceActiveRef.current || (ttsAvailableRef.current && autoReadRepliesRef.current),
        }),
      [aui],
    );
    // slice 5(e): thumbs and read-aloud both ride the shipped
    // capability/adapter mechanism (`s.thread.capabilities.feedback`/
    // `.speech`), the reason the kit's own AssistantActionBar can just
    // render ActionBarPrimitive.FeedbackPositive/Negative and .Speak/
    // .StopSpeaking with no Home-side plumbing beyond these two - the
    // feedback adapter is the old chat's own (chatActionBar.tsx, its
    // real POST /api/conversations/turns/:id/feedback route), unchanged;
    // the speech adapter uses Home's POST /api/tts route through the
    // runtime capability.
    // DICT-01: an empty deps array here used to be harmless only because
    // every adapter was itself already stably memoized forever - true of
    // `attachmentsAdapter`, no longer true of `dictationAdapter` once it
    // started reacting to `sttStatusQuery.data` (a query that has not
    // resolved yet on the render this whole tree first mounts on). A
    // real bug caught building this row's own test: with `[]` here, the
    // runtime keeps the FIRST `dictationAdapter` forever - the one built
    // before the STT status query ever answered - so `sttInstalled()`'s
    // permissive "assume installed while loading" default became
    // permanent for the rest of the page's life, not just the loading
    // window it was meant to cover.
    const adapters = useMemo(
      () => ({
        feedback: createChatFeedbackAdapter({
          clearRating: (messageId) => {
            const thread = runtimeRef.current?.thread;
            // Never re-import the thread under a reply that is still streaming.
            if (thread && !thread.getState().isRunning) clearSubmittedFeedback(thread, messageId);
          },
        }),
        ...(ttsAvailable ? { speech: createChatSpeechAdapter() } : {}),
        suggestion: createChatSuggestionAdapter(() => temporaryModeRef.current),
        attachments: attachmentsAdapter,
        dictation: dictationAdapter,
      }),
      // eslint-disable-next-line react-hooks/exhaustive-deps -- the rule's own static analysis can't see that dictationAdapter's *own* useMemo deps (sttStatusQuery.data) genuinely change across renders, and calls the dependencies "unnecessary" on that mistaken belief; removing them is exactly the bug named above, verified live by ChatPage.test.tsx's DICT-01 describe block. The `ttsAvailable` dependency is also essential: it adds/removes the speech adapter so the shipped Speak action follows real TTS readiness.
      [attachmentsAdapter, dictationAdapter, ttsAvailable],
    );
    const local = useLocalRuntime(chatModelAdapter, {
      adapters,
      // The live voice session sends its transcript directly through the
      // same runtime. Keep its written-message queue off while it is open.
      // ComposerVoiceControls only opens while idle and with no queued
      // messages, so changing this option never drops pending work.
      unstable_enableMessageQueue: !voiceOpen,
      // Stop ends the active reply but leaves submitted messages queued for
      // the next normal send, as CHAT-QUEUE-01 requires.
      unstable_queueClearOnCancel: false,
    });
    runtimeRef.current = local;
    return local;
  }

  // `onThreadIdChange` fires for two different reasons: a deliberate
  // switch (New Thread, picking a past conversation) AND a brand-new
  // conversation's own placeholder id resolving to the real one
  // `getConversationId` mints on its first send - found live fixing
  // RESP-04 (a test sending a first message in a fresh conversation
  // reset Thinking right back to Instant, the exact defect being
  // fixed, because this fired with no deliberate switch at all).
  // Tracked separately from `searchParams` so the very first
  // `undefined -> real id` transition (this conversation's own) never
  // reads as a switch away from it - a real switch AWAY from a real
  // conversation (any id, including New Thread's own `undefined`)
  // still resets right here, at the transition that leaves it, so a
  // later transition INTO the next conversation has nothing left to
  // reset: Thinking is already Instant by the time New Thread's own
  // `onThreadIdChange(undefined)` finishes, whatever gets picked next.
  // A review raised exactly this as a counter-example ("New Thread,
  // then pick a different existing conversation with nothing sent" -
  // both transitions start from `undefined`, so how does the second
  // tell them apart?) - it doesn't need to, since the first transition
  // (leaving the real conversation Thinking was set in) already reset
  // it. Verified by hand against a real sequence, not just reasoned
  // through: a version of this scenario as its own test passed
  // reliably alone but timed out intermittently only under the full
  // suite (a `bun test` process-wide flake this addition surfaced, not
  // a production bug - GATE-SPEED-02(b) territory), so it isn't kept
  // as a permanent test; the one below it (the reported defect itself)
  // is the regression test that stays.
  const runtime = useRemoteThreadListRuntime({
    runtimeHook: useChatRuntimeHook,
    adapter: threadListAdapter,
    threadId: controlledConversationId,
    onThreadIdChange: (id) => {
      adoptConversationId(id);
      if (id === undefined) {
        deselectedConversationIdRef.current = visibleConversationIdRef.current;
        visibleConversationIdRef.current = undefined;
        setDraftConversationId(undefined);
      } else {
        visibleConversationIdRef.current = id;
        setDraftConversationId(id);
        deselectedConversationIdRef.current = undefined;
      }
      const tryId = new URLSearchParams(window.location.search).get("try")?.trim();
      setSearchParams(id ? { conversation: id, ...(tryId ? { try: tryId } : {}) } : tryId ? { try: tryId } : {}, { replace: true });
      closeSheet();
      const isDeliberateSwitch = previousThreadIdRef.current !== undefined && id !== previousThreadIdRef.current;
      previousThreadIdRef.current = id;
      const pendingReadAloud = pendingNewConversationReadAloudRef.current;
      if (id && pendingReadAloud !== undefined && !isDeliberateSwitch) {
        pendingNewConversationReadAloudRef.current = undefined;
        if (pendingReadAloud) {
          queueReadAloudWrite(id, true);
        }
      }
      // A different conversation is a different investigation - bare
      // mode never silently follows the switch. (Left as the
      // unconditional reset it already was - this row's own fix is
      // scoped to the reported Thinking defect below, not a second,
      // unasked-for change to bareMode's own behavior.)
      setBareMode(false);
      // Thinking and model are hydrated from each conversation's
      // persisted settings.
      if (isDeliberateSwitch) {
        thinkingRef.current = false;
        setThinkingState(false);
        thinkingDirtyRef.current = false;
        pendingNewConversationThinkingRef.current = undefined;
        autoReadRepliesDirtyRef.current = false;
        pendingNewConversationReadAloudRef.current = undefined;
        applyAutoReadReplies(false);
      }
      if (id) void hydrateConversationSettings(id).catch(() => {});
    },
  });

  return { runtime, threadListAdapter, photoUploadsEnabled, imagePartsAvailable, goneConversationId, unopenableConversationId, forgetUnopenableConversation, connection, setConnection, thinking, setThinking, thinkingModeVisible, thinkingModeCapability, bareMode, setBareMode, autoReadReplies, setAutoReadReplies: setConversationAutoReadReplies, ttsAvailable, packageScope, setPackageScope, temporaryNext, turnSchedulerRef, liveVoiceActiveRef, pendingSpeechRef, pendingSpeculationRef, visibleConversationIdRef, activeTurnRef, askAnswerRef, isSpeaking, speakingEndedAt, speechFailed, voiceTurnSpeakingChange: voiceTurn.onSpeakingChange, dictationLevelMeter };
}

/** Mounted inside AssistantRuntimeProvider only for its side effect: a
 * later turn's own message lands in the thread, and that is the signal
 * ("a turn just finished") that any open artifact-canvas query should
 * refetch, since a reply may have updated the exact artifact id it's
 * showing. No thread-id bookkeeping needed - `api.artifactCurrent()`
 * resolves through the artifactKey server-side either way. */
function ArtifactCacheInvalidator() {
  const queryClient = useQueryClient();
  const messageCount = useAuiState((s) => s.thread.messages.length);
  useEffect(() => {
    void queryClient.invalidateQueries({ queryKey: ["artifact-current"] });
  }, [messageCount, queryClient]);
  return null;
}

/** c-99f5: the tab's own title for this page - the open conversation's
 * title instead of a flat "Chat", so a tab opened on a past conversation
 * names that conversation. `s.threadListItem` is the threads scope's main
 * (open) item - read globally from the runtime state, no list-item context
 * needed - so this sits beside ArtifactCacheInvalidator's own side-effect
 * mount inside the provider. Falls back to "Chat" while no conversation is
 * open yet, and re-renders on thread switch and rename alike (the rename
 * path re-sets the item's own title through the adapter). */
function ChatDocumentTitle({ person }: { person: Roster }) {
  const title = useAuiState((s) => s.threadListItem.title) ?? undefined;
  const { on: temporary } = useIncognitoContext();
  const privateTitle = temporary ? "Private chat" : isChildBand(person.age_band) ? "Chat" : title;
  useTabItem("Chat", privateTitle);
  return null;
}

/** CHAT-TITLE-01 follow-up: the runtime asks the hub for a title only right after a reply finishes in this
 * mounted page. Leave while the reply streams, or open a chat that has none yet, and nothing asks again, so the
 * row and the header keep saying "New Chat". This asks once per opened chat (and again on a return, because
 * the page remounts) whenever the open chat has messages and no title; the adapter's bounded poll does the
 * waiting and the runtime applies the result to the list row and the header together. */
/** ELEMENTS-ADOPT-02: while a reply in the open chat waits for the memory
 * judge, poll its turns so the reply's memory chips appear when it saves
 * something. Never in Incognito (nothing is remembered there). */
function ChatMemoryPoll({ incognito }: { incognito: boolean }) {
  const remoteId = useAuiState((s) => s.threadListItem.remoteId);
  useMemoryStatusPoll(incognito ? undefined : remoteId);
  return null;
}

/** ADULT-LOCK-07: a reload shows a locked picture or clip as the lock tile (the row carries only a marker). When the person unlocks or locks again,
 * the thread's rows are asked for again, so the tiles open or close without leaving the chat. */
function ChatLockReload() {
  const aui = useAui();
  const { unlocked } = useLockProof();
  // Only a thread that shows a lock tile has anything to open or close.
  const hasLockTile = useAuiState((state) => state.thread.messages.some((message) => message.content.some((part) => part.type === "tool-call" && (part.result as { locked?: unknown } | undefined)?.locked === true)));
  const seen = useRef(unlocked);
  const tile = useRef(hasLockTile);
  tile.current = hasLockTile;
  useEffect(() => {
    if (seen.current === unlocked) return;
    seen.current = unlocked;
    if (tile.current) void Promise.resolve(aui.threads.reloadMainThread()).catch(() => undefined);
  }, [unlocked, aui]);
  return null;
}

function ChatTitleCatchUp({ incognito }: { incognito: boolean }) {
  const aui = useAui();
  const remoteId = useAuiState((s) => s.threadListItem.remoteId);
  const title = useAuiState((s) => s.threadListItem.title);
  const status = useAuiState((s) => s.threadListItem.status);
  const messageCount = useAuiState((s) => s.thread.messages.length);
  const isRunning = useAuiState((s) => s.thread.isRunning);
  const asked = useRef<string | undefined>(undefined);
  const wanted = needsTitleCatchUp({ remoteId, title, status }, messageCount, isRunning, incognito);
  useEffect(() => {
    if (!wanted || asked.current === remoteId) return;
    asked.current = remoteId;
    void Promise.resolve(aui.threadListItem().generateTitle({ automatic: true })).catch(() => undefined);
  }, [wanted, remoteId, aui]);
  return null;
}

/** CHAT-HEADER-01: the bridge chatHeaderData.tsx's own header comment
 * describes - reads the real runtime state ChatHeaderBar (rendered as
 * Header's own child, outside this provider) can't reach directly, and
 * pushes it into the data context. Same side-effect-mount shape as
 * ArtifactCacheInvalidator/ChatDocumentTitle above, just carrying data
 * instead of a DOM/browser-API side effect. */
const NO_SESSION_STATES: readonly { id: string; state: string; parent_session_id?: string | null }[] = [];
const EMPTY_CODING_SESSIONS: Array<{ id: string; title: string }> = [];

function ChatHeaderDataBridge({ autoReadReplies, setAutoReadReplies, ttsAvailable, pinnable, trying, person, conversationId, sheetOpen, onToggleSheet, inShellBar, switcher }: {
  autoReadReplies: boolean;
  setAutoReadReplies: (enabled: boolean) => void;
  ttsAvailable: boolean;
  pinnable: boolean;
  trying: boolean;
  person: Roster;
  conversationId?: string;
  sheetOpen: boolean;
  onToggleSheet: () => void;
  inShellBar: boolean;
  switcher?: SwitcherData;
}) {
  const aui = useAui();
  const queryClient = useQueryClient();
  const { on: incognito } = useIncognitoContext();
  const companionList = useQuery({ queryKey: ["companions"], queryFn: api.companions });
  const personSettings = useQuery({ queryKey: ["settings-values", `person:${person.id}`], queryFn: () => api.settingsValues(`person:${person.id}`) });
  const conversation = useQuery({ queryKey: ["conversation", conversationId], queryFn: () => api.conversation(conversationId!), enabled: Boolean(conversationId) });
  useEffect(() => {
    publishChatWorkspaceForAudience(person.age_band ?? "child", trying || incognito, conversationId ? conversation.data?.coding_session_id ?? null : null, conversationId ?? null);
    return () => setChatWorkspace(null);
  }, [conversation.data?.coding_session_id, conversationId, incognito, person.age_band, trying]);
  // The hub refuses the sessions list (403) when Coding is off for this person, so ask for it only once the shell's own access check says yes.
  const codingAccess = useQuery({ queryKey: ["coding-access", person.id], queryFn: api.codingAccess, enabled: isAdultBand(person.age_band) && !trying, retry: false });
  const codingSessions = useQuery({ queryKey: ["chat-workspace-sessions"], queryFn: codeApi.list, enabled: isAdultBand(person.age_band) && Boolean(conversationId) && !trying && codingAccess.data?.allowed === true });
  const onWorkspaceChange = useCallback(async (sessionId: string | null) => {
    if (!conversationId || !isAdultBand(person.age_band)) return;
    await api.setConversationWorkspace(conversationId, sessionId);
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ["conversation", conversationId] }),
      queryClient.invalidateQueries({ queryKey: ["conversations"] }),
    ]);
  }, [conversationId, person.age_band, queryClient]);
  const onStartWorkspace = useCallback(() => { if (conversationId) window.dispatchEvent(new CustomEvent("maipai:open-code-new-session", { detail: { conversationId } })); }, [conversationId]);
  const companionMutation = useHubMutation({ verb: "change this chat's companion", mutationFn: async (perform: () => Promise<void>) => perform() });
  // Memoized: the header data hook re-sends on a changed reference, and a fresh array per render would loop.
  const companionChoices = useMemo(() => companionList.data?.companions?.map(({ id, name, tagline, portrait }) => ({ id, name, tagline, portrait })) ?? [], [companionList.data]);
  const activeCompanionId = Array.isArray(personSettings.data) ? personSettings.data.find((setting) => setting.key === "persona.active_id")?.value : undefined;
  const defaultCompanionId = (typeof activeCompanionId === "string" && companionList.data?.companions?.some(({ id }) => id === activeCompanionId) ? activeCompanionId : undefined)
    ?? companionList.data?.default_id
    ?? null;
  const assistantName = useAssistantName(person.id);
  const openCompanionPane = useCallback(() => window.dispatchEvent(new Event("maipai:open-companion-pane")), []);
  const threadTitle = useAuiState((s) => s.threadListItem.title) ?? "";
  // The conversation record carries the title too and loads with the coding state; use it while the thread list has not delivered the row yet.
  const title = threadTitle || conversation.data?.title || "";
  const titlePending = Boolean(conversationId) && !title && conversation.isPending;
  const pinned = useAuiState((s) => isThreadPinned(s.threadListItem.custom));
  const assistantReplySignal = useAuiState((s) => {
    const message = [...s.thread.messages].reverse().find((entry) => entry.role === "assistant" && entry.status.type === "running");
    return message?.id;
  });
  const switchNotice = useRef("");
  const switchNoticeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const switchReplySignal = useRef<string | number | undefined>(undefined);
  const waitingForSwitchReply = useRef(false);
  const [visibleSwitchNotice, setVisibleSwitchNotice] = useState("");
  useEffect(() => {
    if (waitingForSwitchReply.current && assistantReplySignal !== undefined && assistantReplySignal !== switchReplySignal.current) {
      switchNotice.current = "";
      setVisibleSwitchNotice("");
      waitingForSwitchReply.current = false;
      if (switchNoticeTimer.current) clearTimeout(switchNoticeTimer.current);
    }
  }, [assistantReplySignal]);
  useEffect(() => () => { if (switchNoticeTimer.current) clearTimeout(switchNoticeTimer.current); }, []);
  const companionChangeRef = useRef<(nextId: string | null) => Promise<void>>(async () => {});
  const onCompanionChange = useCallback(async (nextId: string | null) => companionChangeRef.current(nextId), []);
  companionChangeRef.current = async (nextId: string | null) => {
    if (trying || !pinnable) return;
    if (!conversationId && nextId === null) return;
    await companionMutation.run(async () => {
      if (!conversationId) {
        await api.setSetting(`person:${person.id}`, "persona.active_id", nextId!);
        await Promise.all([queryClient.invalidateQueries({ queryKey: ["settings-values", `person:${person.id}`] }), queryClient.invalidateQueries({ queryKey: ["companion-avatar"] })]);
        return;
      }
      const updated = await api.setConversationCompanion(conversationId, nextId);
      queryClient.setQueryData(["conversation", conversationId], updated);
      await Promise.all([queryClient.invalidateQueries({ queryKey: ["conversation", conversationId] }), queryClient.invalidateQueries({ queryKey: ["companion-avatar"] })]);
    });
    const name = nextId === null ? "MaiPai" : companionChoices.find(({ id }) => id === nextId)?.name ?? "MaiPai";
    const notice = `${name} will answer next.`;
    switchNotice.current = notice;
    switchReplySignal.current = assistantReplySignal;
    waitingForSwitchReply.current = true;
    setVisibleSwitchNotice(notice);
    if (switchNoticeTimer.current) clearTimeout(switchNoticeTimer.current);
    switchNoticeTimer.current = setTimeout(() => { switchNotice.current = ""; setVisibleSwitchNotice(""); waitingForSwitchReply.current = false; }, 8000);
  };
  useEffect(() => {
    const allowed = !incognito && !trying && pinnable;
    setChatCompanionSwitch(allowed ? { choices: companionChoices, activeId: conversation.data?.companion_id ?? (conversationId ? null : defaultCompanionId), onChange: onCompanionChange, notice: visibleSwitchNotice, temporary: incognito || trying } : null);
    return () => setChatCompanionSwitch(null);
  }, [companionChoices, conversation.data?.companion_id, conversationId, defaultCompanionId, incognito, onCompanionChange, pinnable, trying, visibleSwitchNotice]);
  const companionSpeaking = useAuiState((s) => [...s.thread.messages].reverse().some((entry) => entry.role === "assistant" && entry.status.type === "running"));
  // PRESENCE-01: the header reads this chat only: its own coding session (coding-on people) or thinking; never the companion's other chats.
  const companionHeader = useCompanionHeader({ sessions: Array.isArray(codingSessions.data) ? codingSessions.data : NO_SESSION_STATES, codingSessionId: conversation.data?.coding_session_id, thinking: companionSpeaking && !incognito });
  // PH1: the phone header's muted line for a coding chat: worker, project, state. A plain chat shows the companion's name instead (the header decides).
  const phoneHeaderLine = (() => {
    const session = Array.isArray(codingSessions.data) ? codingSessions.data.find((entry) => entry.id === conversation.data?.coding_session_id) : undefined;
    return session ? phoneSubline({ worker: workerWords(session.agent_kind), project: whereWords(session.repo), state: companionHeader.word }) : undefined;
  })();
  const answeredByName = useAuiState((s) => [...s.thread.messages].reverse().map((entry) => entry.metadata?.custom?.answered_by as { companion_id?: string; name?: string } | undefined).find((speaker) => speaker?.name && speaker.companion_id === conversation.data?.companion_id)?.name);
  useEffect(() => {
    const reloadThreads = () => void aui.threads.reload();
    window.addEventListener(INCOGNITO_DISCARDED_EVENT, reloadThreads);
    window.addEventListener(CHAT_DELETE_RESTORED_EVENT, reloadThreads);
    return () => { window.removeEventListener(INCOGNITO_DISCARDED_EVENT, reloadThreads); window.removeEventListener(CHAT_DELETE_RESTORED_EVENT, reloadThreads); };
  }, [aui]);
  // Incognito shows a generic companion in the header: no selected id, no picker list, no remembered name.
  useSetChatHeaderData(incognitoHeaderCompanion(incognito && !trying, {
    sheetOpen,
    onToggleSheet,
    inShellBar,
    ...(switcher ? { switcher } : {}),
    title,
    titlePending,
    ttsAvailable,
    autoReadReplies,
    pinnable: pinnable && !trying,
    pinned,
    companionId: conversation.data?.companion_id ?? null,
    conversationExists: Boolean(conversationId) && !conversation.isError,
    person,
    conversationId,
    codingSessionId: conversation.data?.coding_session_id ?? null,
    codingAllowed: codingAccess.data?.allowed === true,
    codingSessions: Array.isArray(codingSessions.data) ? codingSessions.data : EMPTY_CODING_SESSIONS,
    onWorkspaceChange,
    onStartWorkspace,
    // ASSIST-NAME-01: the person's own name for their assistant stands for their default companion only.
    companionName: assistantName && (!conversation.data?.companion_id || conversation.data.companion_id === defaultCompanionId) ? assistantName : answeredByName,
    assistantReplySignal,
    companionSpeaking,
    companionActivityLine: companionHeader.word,
    phoneSubline: phoneHeaderLine,
    companionRing: companionHeader.ring,
    onOpenCompanion: openCompanionPane,
    defaultCompanionId,
    companions: companionChoices,
    ...(trying ? { defaultCompanionId: null } : {}),
    onCompanionChange,
    // Same call the row menu makes: updateCustom replaces the whole
    // object, so keep the other keys.
    onPinChange: async (next: boolean) => {
      try {
        const custom = aui.threadListItem().getState().custom;
        await aui.threadListItem().updateCustom({ ...custom, pinned: next });
      } catch {
        notify.problem(next ? "Could not pin this chat. Try again." : "Could not unpin this chat. Try again.");
      }
    },
    onArchive: async () => {
      try {
        await aui.threadListItem.archive();
      } catch {
        // The adapter's archive() already toasts and restores the row.
        return;
      }
      await aui.threads.switchToNewThread();
    },
    onAutoReadRepliesChange: setAutoReadReplies,
    // A code review caught this: the vendored thread-list.aui.tsx's own
    // rename/delete already notify on failure (`notify.problem("Could not
    // rename/delete this chat. Try again.")`) - this header's own
    // actions are the same operations on the same runtime and need the
    // same feedback, not a silent no-op the person has no way to notice.
    onRename: async (next: string) => {
      try {
        await aui.threadListItem.rename(next);
      } catch (error) {
        notify.problem(i18n._({ id: "Could not rename this chat. Try again.", message: "Could not rename this chat. Try again." }));
        throw error;
      }
    },
    onDelete: async () => {
      try {
        await aui.threadListItem.delete();
      } catch (error) {
        if (!(error instanceof DeleteCancelled)) notify.problem(i18n._({ id: "Could not delete this chat. Try again.", message: "Could not delete this chat. Try again." }));
        return;
      }
      // The deleted conversation was the one open in this very header -
      // the thread list's own row delete never needs this (a person
      // deletes a DIFFERENT row than the one they're reading), but here
      // the active conversation just stopped existing, so this moves
      // off it deliberately rather than leaving whatever the runtime
      // happens to fall back to.
      await aui.threads.switchToNewThread();
    },
  }));
  return null;
}

/** getmaipai/home#181: a finished background project's document attaches
 * to the SAME turn row that already produced its "Starting…" reply
 * (backend/src/lib/projects/post.ts's postProjectResult()) - no new
 * message, no new turn row, so nothing already loaded ever refetches to
 * show it without a hard refresh. NotificationBell.tsx already polls
 * `project.done`/`project.failed` deliveries every 15s
 * (NOTIFICATIONS_QUERY_KEY); this is the one place that turns "a
 * delivery arrived" into "the open thread refetches," reusing that same
 * query (React Query dedupes the identical queryKey to one fetch/poll,
 * that file's own header comment) rather than standing up a second poll.
 * Matched by turn id against the messages already on screen
 * (`metadata.custom.turnId`, the same field chatActionBar.tsx already
 * reads off a message) rather than by conversation id - a notification
 * carries a `subjectTurnId`, never a conversationId, and every turn in
 * the currently open thread is already loaded right here, so a
 * notification whose turn isn't among them belongs to some OTHER
 * conversation and is left alone. Mounted beside ArtifactCacheInvalidator/
 * ChatDocumentTitle above - same provider scope, same "no thread-id
 * bookkeeping needed" posture. `reloadMainThread()` (@assistant-ui/core's
 * own "refetch the open thread's remote state for state that changed out
 * of band" method) reruns chatHistoryAdapter.ts's load() for the one
 * thread on screen - the incognito-discard listener below calls
 * `threads.reload()` instead, which refreshes the thread LIST, not this
 * thread's own messages, so it doesn't do the job here. */
function ProjectResultReload() {
  const aui = useAui();
  const messages = useAuiState((s) => s.thread.messages);
  const openArtifact = useContext(ArtifactOpenContext);
  // The open conversation's own id - a switch away and back re-scopes
  // `seen` below (a code review, 2026-09-27: a bare module-lifetime set
  // would leave a notification marked "seen" while a DIFFERENT thread
  // was open, permanently masking it if its own thread later became the
  // one on screen; in practice `switchToThread()` already does a full
  // fresh history load on its own, so this is defense in depth, not the
  // only thing standing between a switch and a stale card).
  const remoteId = useAuiState((s) => s.threadListItem.remoteId);
  const { data: notifications } = useNotificationsQuery();
  // Everything already pending the first time this runs for a given
  // thread predates that (a page opened, or switched to this thread,
  // after the project already finished) - not a fresh arrival worth
  // reloading for, the same "no flood on first load" guard
  // NotificationBell.tsx's own NotificationToaster uses for its seenIds.
  const seen = useRef<{ remoteId: string | undefined; ids: Set<string> } | null>(null);
  // A code review caught this (2026-09-27): ProjectFinishedArtifact's
  // own auto-open (its useEffect, above) only ever fires through the
  // LIVE in-thread poll (ProjectToolRender still mounted, actively
  // watching) - exactly the case this component's own reload does NOT
  // exist for. The whole reason a background project needs this
  // notification-driven reload at all is the case where nobody was
  // watching (the poll gave up at PROJECT_SETTLED_ARTIFACT_POLL_LIMIT,
  // or the thread wasn't even open) - reload turns that project's row
  // into a plain `write_document` part (chatHistoryAdapter.ts's #182
  // rule), which `ArtifactCardToolRender` renders with no auto-open of
  // its own (unlike a synchronous write, that one's "was this genuinely
  // just created" signal isn't available at render time - see
  // chatModelAdapter.ts's own `onArtifactReady` comment). So the turn id
  // a genuinely fresh notification just confirmed is the ONE case
  // where "this artifact is new, not historical" is trustworthy here
  // too - remembered until its own artifact shows up in the reloaded
  // `messages`, then opened the same way. A Set, not a single id (a
  // code review's own finding): two projects finishing inside the same
  // notification poll tick each add their own turn here, and each is
  // opened (and removed) independently as its own artifact shows up -
  // a single overwritable ref would have silently dropped every match
  // but the last one iterated. `project.failed` lands here too, on
  // purpose: postProjectResult() posts a real artifact (a failure
  // summary) for a failed project exactly the same way it does for a
  // finished one, never leaving a failed turn's own id stuck pending.
  const pendingOpenTurnIds = useRef<Set<string>>(new Set());

  useEffect(() => {
    // Every pending turn from an earlier pass, now present in the
    // reloaded messages with a real artifact - open it and stop
    // waiting on it. Checked on every `messages` change (including the
    // one the reload below itself causes), not a second effect: this
    // is the only signal that the reload has actually landed.
    for (const turnId of pendingOpenTurnIds.current) {
      // `role === "assistant"`, not just a turnId match: a row's own
      // USER half carries the identical `metadata.custom.turnId`
      // (rowsToBranchableMessages's own construction gives both halves
      // of one row the same turnId), and `messages` lists the user
      // message before its own reply - a bare turnId match found that
      // one first, every single time, and it never carries an artifact.
      const message = messages.find((m) => m.role === "assistant" && (m.metadata?.custom?.turnId as string | undefined) === turnId);
      const artifactPart = toolCallPartFromMessage(message, "write_document");
      const result = artifactPart?.result as { id: string } | undefined;
      if (result) {
        openArtifact(result.id);
        pendingOpenTurnIds.current.delete(turnId);
      }
    }
    // Array.isArray, not just a truthiness check: a test (or a real
    // deploy) whose fetch stub/proxy never anticipated this query can
    // hand back something else entirely (`{}`, an error body) before a
    // real GET /api/notifications response replaces it - this component
    // is now mounted on every chat page, most of which never stub that
    // endpoint at all, so treating anything non-array as "nothing to
    // process yet" (an unguarded `.map` here crashed every ChatPage
    // test that never stubbed /api/notifications, not just this file's
    // own new ones, once this component started mounting everywhere).
    if (!Array.isArray(notifications)) return;
    if (seen.current === null || seen.current.remoteId !== remoteId) {
      seen.current = { remoteId, ids: new Set(notifications.map((n) => n.id)) };
      return;
    }
    // Every unseen notification is marked seen in this same pass,
    // matching or not - a code review, 2026-09-27, caught an earlier
    // version that `break`d out the moment one matched, which left every
    // notification AFTER it in the array still unmarked and so
    // re-examined (and, if it also matched, re-triggering its own
    // reload) on every later effect run until it happened to come first.
    // One reload already refetches every turn in this thread, so at most
    // one call goes out per pass regardless of how many notifications
    // matched. A code review's own finding (2026-09-27): when the thread
    // is open live, ProjectFinishedArtifact's own mount effect already
    // fired a reload for this exact project the moment its own poll saw
    // it finish (its own comment on why); this notification, arriving
    // later for the identical event, can trigger a second one here with
    // no way for either side to know the other already ran. Left as is
    // on purpose - both calls are individually idempotent and
    // error-swallowed, so the cost is one redundant refetch, never a
    // wrong result, and the alternative (some shared "already reloaded
    // this project" state between two otherwise-unrelated component
    // instances) is real complexity for a network call that was already
    // going to happen eventually for the "nobody was watching" case this
    // component exists for.
    let shouldReload = false;
    for (const n of notifications) {
      if (seen.current.ids.has(n.id)) continue;
      seen.current.ids.add(n.id);
      if (n.typeId !== "project.done" && n.typeId !== "project.failed") continue;
      if (!n.subjectTurnId) continue;
      const subjectTurnId = n.subjectTurnId;
      if (messages.some((m) => (m.metadata?.custom?.turnId as string | undefined) === subjectTurnId)) {
        shouldReload = true;
        pendingOpenTurnIds.current.add(subjectTurnId);
      }
    }
    if (shouldReload) void aui.threads.reloadMainThread();
  }, [notifications, messages, remoteId, aui, openArtifact]);

  return null;
}

function ChatAmbientRing({ isSpeaking, voiceListening, wakeListening, person, conversationId }: { isSpeaking: boolean; voiceListening: boolean; wakeListening: boolean; person: Roster; conversationId?: string }) {
  const messages = useAuiState((state) => state.thread.messages);
  const companionList = useQuery({ queryKey: ["companions"], queryFn: api.companions });
  const personSettings = useQuery({ queryKey: ["settings-values", `person:${person.id}`], queryFn: () => api.settingsValues(`person:${person.id}`) });
  const conversation = useQuery({ queryKey: ["conversation", conversationId], queryFn: () => api.conversation(conversationId!), enabled: Boolean(conversationId) });
  const pickedId = Array.isArray(personSettings.data) ? personSettings.data.find((setting) => setting.key === "persona.active_id")?.value : undefined;
  const ambientId = (typeof pickedId === "string" && companionList.data?.companions?.some(({ id }) => id === pickedId) ? pickedId : undefined) ?? companionList.data?.default_id ?? null;
  const forAmbientCompanion = (conversation.data?.companion_id ?? ambientId) === ambientId;
  const running = useAuiState((state) => state.thread.isRunning);
  const dictating = useAuiState((state) => state.composer.dictation != null);
  const last = [...messages].reverse().find((message) => message.role === "assistant") as SignalMessage | undefined;
  const ring = chatAmbientRing({
    listening: isListening(dictating || voiceListening || wakeListening),
    speaking: speakingSignal(isSpeaking),
    thinking: isThinking(running, last) && assistantText(last).length === 0,
    responding: running && assistantText(last).length > 0,
    forAmbientCompanion,
  });
  useSetAmbientRing(ring);
  return null;
}

export function ChatPage({ person }: { person: Roster }) {
  // A phone keyboard lifts the composer in a populated thread too (tokens.css sizes the workspace by --keyboard-inset).
  useKeyboardInset();
  // Chat is a work surface: the kit's pro skin (13px body text, hairlines) applies while it is open, so the sidebar rows read the skin tokens.
  useEffect(() => {
    const root = document.documentElement;
    const had = root.dataset.skin;
    root.dataset.skin = "pro";
    return () => { if (had === undefined) delete root.dataset.skin; else root.dataset.skin = had; };
  }, []);
  const voiceTimingShared = {
    sttMs: useRef<number | undefined>(undefined),
    finalAt: useRef<number | undefined>(undefined),
    turnId: useRef<string | undefined>(undefined),
    socket: useRef<SttSocket | null>(null),
    // STT-SMARTTURN-01: the speculative start outcome sent with the turn timing report.
    outcome: useRef<SttTimingExtras | undefined>(undefined),
  };
  const ambient = useAmbientCompanion(person);
  const retryWithCurrentCompanionRef = useRef(false);
  const companionShells = useCompanionShells() === true;
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [draftConversationId, setDraftConversationId] = useState<string | undefined>(() => new URLSearchParams(window.location.search).get("conversation") ?? undefined);
  const chatAvailability = useChatAvailability();
  const baseComposerNotice = useChatComposerNotice(person);

  // RAIL-01 (owner's layout, 2026-10-06): the chat draws its own slim
  // header at the top of the conversation pane, beside the history column,
  // instead of filling the shell header's slot (which spanned the history
  // column too).
  const { on: incognitoOn, setOn: setIncognitoOn } = useIncognitoContext();
  const [trySearchParams] = useSearchParams();
  const tryParam = trySearchParams.get("try")?.trim() || undefined;
  const tryCompanionIdRef = useRef<string | undefined>(undefined);
  tryCompanionIdRef.current = tryParam;
  const previousIncognitoRef = useRef<boolean | undefined>(undefined);
  const [tryCompanionName, setTryCompanionName] = useState<string>();
  const tryActive = Boolean(tryParam);
  const temporaryNext = tryActive || incognitoOn;
  // The setter is not stable across renders: keep the latest in a ref so these effects run only when Try starts or stops.
  const setIncognitoRef = useRef(setIncognitoOn);
  setIncognitoRef.current = setIncognitoOn;
  useEffect(() => {
    if (!tryParam) { setTryCompanionName(undefined); return; }
    let cancelled = false;
    void api.editCompanion(tryParam).then((record) => { if (!cancelled) setTryCompanionName(record.name); }).catch(() => { if (!cancelled) setTryCompanionName(undefined); });
    return () => { cancelled = true; };
  }, [tryParam]);
  useEffect(() => {
    if (tryActive) {
      if (previousIncognitoRef.current === undefined) previousIncognitoRef.current = incognitoOn;
      if (!incognitoOn) setIncognitoRef.current(true);
    } else if (previousIncognitoRef.current !== undefined) {
      setIncognitoRef.current(previousIncognitoRef.current);
      previousIncognitoRef.current = undefined;
    }
  }, [tryActive, incognitoOn]);
  useEffect(() => () => {
    if (previousIncognitoRef.current !== undefined) setIncognitoRef.current(previousIncognitoRef.current);
  }, []);
  const composerNotice = tryActive
    ? { text: tryCompanionName ? `Trying ${tryCompanionName}, a draft. Nothing is saved.` : "Trying a draft. Nothing is saved.", repairsLink: null, actionLabel: "Stop trying", onAction: () => navigate("/chat") }
    : baseComposerNotice;
  const routeLocation = useLocation();
  const projectRoute = useMatch("/chat/projects/:id");
  const projectFolderId = projectRoute?.params.id ? decodeURIComponent(projectRoute.params.id) : undefined;
  const projectDetailQuery = useQuery({ queryKey: ["chat-folders", person.id, "one", projectFolderId ?? ""], queryFn: () => api.chatFolder(projectFolderId!), enabled: projectFolderId !== undefined && !temporaryNext });
  const projectChatsQuery = useQuery({
    queryKey: ["project-page-chats", person.id, projectFolderId ?? ""],
    queryFn: () => api.conversationList(undefined, undefined, "include"),
    enabled: projectFolderId !== undefined && !temporaryNext,
  });
  const projectRows = projectConversationRows(projectChatsQuery.data ?? [], projectFolderId ?? "");
  const projectPageRows = useMemo(() => Object.fromEntries(projectRows.map((row) => [row.id, {
    preview: row.preview,
    date: row.last_turn_at ?? row.created_at,
    projectIcon: { icon: projectDetailQuery.data?.icon, color: projectDetailQuery.data?.color },
  }])), [projectRows, projectDetailQuery.data?.icon, projectDetailQuery.data?.color]);
  const projectList: ThreadListProjects = useMemo(() => ({ folders: [], canMove: false, rowVariant: "page", pageRows: projectPageRows }), [projectPageRows]);
  const projectFolder = projectDetailQuery.data;
  const projectSettingsValue: ProjectSettingsValue | undefined = projectFolder ? {
    name: projectFolder.name,
    icon: projectFolder.icon,
    color: projectFolder.color,
    description: projectFolder.description ?? "",
    instructions: projectFolder.instructions,
    memory_mode: projectFolder.memory_mode,
  } : undefined;
  const projectCanManage = projectFolder?.access === "manage" && !isChildRole(person.role);
  const projectCanEdit = projectFolder?.access === "manage" || projectFolder?.access === "edit";
  const refreshProject = () => queryClient.invalidateQueries({ queryKey: chatFoldersQueryKey(person.id) });
  const projectPage = projectFolderId && !temporaryNext && projectFolder && projectSettingsValue ? {
    folderId: projectFolderId,
    context: { person, folderId: projectFolderId, folderName: projectFolder.name },
    slots: {
      WelcomeContent: <Suspense fallback={<RouteFallback variant="strip" />}><LazyProjectHomeHeader
        project={projectSettingsValue}
        canEdit={projectCanEdit}
        canManage={projectCanManage}
        onSave={async (patch) => {
          try {
            await api.updateChatFolder(projectFolder.id, patch);
            await refreshProject();
          } catch (error) {
            notify.problem(i18n._({ id: "Could not update that project. Try again.", message: "Could not update that project. Try again." }));
            throw error;
          }
        }}
        onArchive={async () => {
          try {
            await api.updateChatFolder(projectFolder.id, { archived: true });
            await refreshProject();
            navigate("/chat/projects");
          } catch {
            notify.problem(i18n._({ id: "Could not update that project. Try again.", message: "Could not update that project. Try again." }));
          }
        }}
        onDelete={async () => {
          try {
            await api.deleteChatFolder(projectFolder.id);
            await refreshProject();
            navigate("/chat/projects");
          } catch {
            notify.problem(i18n._({ id: "Could not delete that project. Try again.", message: "Could not delete that project. Try again." }));
          }
        }}
      /></Suspense>,
      BelowComposerContent: <Suspense fallback={<RouteFallback variant="strip" />}><LazyProjectHomeTabs
        projects={projectList}
        showSources={projectSourcesVisible(person.role)}
        chatsLoading={projectChatsQuery.isPending}
        hasChats={projectRows.length > 0}
      /></Suspense>,
      emptyLayout: "top" as const,
      composerDensity: "compact" as const,
      composerPlaceholder: `New chat in ${projectFolder.name}`,
    },
  } : undefined;
  useEffect(() => {
    if (temporaryNext && projectRoute) navigate("/chat", { replace: true });
  }, [temporaryNext, projectRoute, navigate]);
  // VOICE-LIVE-02: owned here (not inside useChatRuntime) since both
  // the composer's own waveform button (via VoiceSessionProvider,
  // composerVoiceControls.tsx's zero-prop slot needs a context to reach
  // it) and useLiveVoiceSession read the identical state.
  const [voiceOpen, setVoiceOpen] = useState(false);
  const [voiceOpenedByWake, setVoiceOpenedByWake] = useState(false);
  const micGate = useMicGate(() => setVoiceOpen(true));
  const deleteMedia = useDeleteMediaAsk();
  const remix = useRemixAsk();
  const handoffDialog = useAgentHandoffConfirm();
  const micGateRequest = micGate.request;
  const closeAwareSetVoiceOpen = useCallback((open: boolean) => {
    if (!open) setVoiceOpenedByWake(false);
    // VOICE-LIVE-02b: a tap asks the browser for the mic once, before the
    // call overlay opens; a block shows the help dialog instead.
    if (open) { void micGateRequest(); return; }
    setVoiceOpen(open);
  }, [micGateRequest]);
  const openVoiceFromWake = useCallback(() => {
    setVoiceOpenedByWake(true);
    setVoiceOpen(true);
  }, []);
  // WAKEUX-02: the word heard on another page opens Chat as /chat?wake=1; read once, then the flag leaves the URL so a reload or Back does not start a call.
  const [wakeParams, setWakeParams] = useSearchParams();
  const wakeFlag = wakeParams.get("wake") === "1";
  useEffect(() => {
    if (!wakeFlag) return;
    openVoiceFromWake();
    const next = new URLSearchParams(wakeParams);
    next.delete("wake");
    setWakeParams(next, { replace: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [wakeFlag]);
  const chatWake = useWakeWordListening({ person, onWake: openVoiceFromWake, voiceOpen });
  useSetAmbientWake(chatWake.indicator ?? null);
  const [askParams, setAskParams] = useSearchParams();
  const askText = askParams.get("ask")?.trim();
  const handledAsk = useRef<string | undefined>(undefined);
  // COLUMN-01: the history column's open/hidden state (remembered per
  // browser), its thread search, and the phone sheet. lg (960px) is where
  // the column stops being a sheet.
  const chatColumnBreakpoint = useBreakpoint();
  const coordinatedSheets = useSheetCoordinator();
  const column = useChatColumn({ isDesktop: chatColumnBreakpoint.atLeast(960) });
  const { sheetOpen, setSheetOpen } = column;
  // On a phone the conversation's title and actions sit in the shell's top bar, not in a second row under it.
  const phone = useIsPhoneLayout();
  const barOnPhone = phone && !companionShells;
  // COMPACT-01: beyond a phone the shell draws no "Chat" title bar; the conversation's own header below is the only top bar.
  const onPhoneTier = chatColumnBreakpoint.tier === "phone";
  const shellHeader = chatShellHeaderMode({ phoneLayout: phone, phoneTier: onPhoneTier, companionShells });
  useHeaderExtra(shellHeader === "conversation" ? ChatHeaderBar : undefined);
  const callReady = useVoiceCallReady(false, chatAvailability === "ready" ? undefined : "Chat is unavailable");
  const openVoiceFromHeader = useCallback(() => closeAwareSetVoiceOpen(true), [closeAwareSetVoiceOpen]);
  const [openArtifactId, setOpenArtifactId] = useState<string | null>(null);
  // Jesse's own standing rule (2026-09-27): every expand/collapse
  // surface animates open and closed, never snaps - the desktop canvas
  // div below used to be a bare `{condition ? <div/> : null}` mount with
  // no transition at all. `lastCanvasArtifactId` keeps the most recently
  // opened id around through the CLOSING transition (React would
  // otherwise unmount `ArtifactCanvasPanel` the instant `openArtifactId`
  // clears, before the width transition below ever gets to play) - it
  // only ever updates to a real id, never back to null, so the panel's
  // own content stays exactly what it was showing while it slides shut.
  const [lastCanvasArtifactId, setLastCanvasArtifactId] = useState<string | null>(null);
  useEffect(() => {
    if (openArtifactId !== null) setLastCanvasArtifactId(openArtifactId);
  }, [openArtifactId]);
  // A code review caught the real gap this backstop closes: the
  // wrapper's own `onTransitionEnd` (below) is the normal way
  // `lastCanvasArtifactId` gets cleared back to null once the closing
  // width transition genuinely finishes, but a transition that never
  // fires - `motion-reduce:transition-none` drops it entirely, and this
  // session's own tab-backgrounding discovery tonight (`document.hidden`
  // suspends animation/transition timelines, the same class of bug the
  // rail's own `RAIL_WIDTH_ANIMATION_BACKSTOP_MS` was hardened against
  // above) - would leave it stuck at a real id forever, keeping
  // `ArtifactCanvasPanel` and its own `useQuery` mounted for the rest of
  // the session after the first artifact ever closed. A plain
  // `setTimeout`, padded past the real ~300ms transition so it never
  // wins that race in the normal foregrounded case; the effect's own
  // cleanup (re-run whenever `openArtifactId` changes) is what cancels a
  // stale timer if a NEW artifact opens again before the old one's timer
  // fires - React re-running this effect on that dependency change is
  // the ordinary mechanism, not a manual check needed at fire time.
  // Named, not inlined, matching the rail's own `RAIL_WIDTH_ANIMATION_
  // BACKSTOP_MS` this comment cites as its precedent - a code review
  // caught the first cut using a bare `500` instead. Bumped to 750
  // alongside the rail's own backstop when the underlying transition
  // slowed from 200ms to 300ms (2026-09-27), keeping the same margin.
  const CANVAS_CLOSE_BACKSTOP_MS = 750;
  useEffect(() => {
    if (openArtifactId !== null) return;
    const timeout = setTimeout(() => setLastCanvasArtifactId(null), CANVAS_CLOSE_BACKSTOP_MS);
    return () => clearTimeout(timeout);
  }, [openArtifactId]);
  // CANVAS-SHEET-DESKTOP-01 (fixes #183): the desktop canvas div below
  // (`hidden lg:block`) and the phone/tablet artifact Sheet used to both
  // bind their render to the same `openArtifactId !== null` state
  // unconditionally - only the Sheet's own CONTENT was `lg:hidden`, so
  // on desktop the Sheet still mounted and opened with invisible content
  // but a full, real overlay (`SheetOverlay` has no responsive class of
  // its own), which dimmed the page; worse, Radix computes "outside
  // click" against that same zero-footprint content, so any click on
  // the real desktop canvas next to it read as "outside the Sheet" and
  // closed everything. Gating on the same `lg` (1024px) boundary the
  // classNames already use, via the kit's own `useBreakpoint` (already
  // used the same way by `chatDocumentPane.tsx`), keeps the two
  // surfaces mutually exclusive: the Sheet is never actually open at
  // desktop width, so there is no overlay and no outside-click handler
  // to misfire.
  const companionLayout = companionPaneLayout(typeof window === "undefined" ? 0 : window.innerWidth);
  const isDesktopCanvas = companionLayout.artifacts === "column";
  useEffect(() => {
    if (openArtifactId !== null && !isDesktopCanvas) coordinatedSheets.show("artifact");
    else if (openArtifactId === null) coordinatedSheets.close("artifact");
  }, [openArtifactId, isDesktopCanvas, coordinatedSheets]);
  // ADMIN-COMPARE-01: the identical desktop-pane/mobile-sheet split
  // openArtifactId already has, one state slot instead of a whole second
  // "which panel is open" enum - only ever one of the two is non-null in
  // practice (comparing a message closes the artifact view and vice
  // versa would be reasonable too, but nothing forces it; both panels
  // rendering at once on a wide enough screen is a fine, harmless state).
  const [compareTarget, setCompareTarget] = useState<CompareTarget | null>(null);
  // IMGTOOLS-05: a picture opened for editing shares the canvas pane with the
  // document view; the kit's ImageEditor draws it and the hook feeds it.
  const openFilesForShare = useCallback((versionId: string) => navigate(`/files?file=${encodeURIComponent(versionId)}`), [navigate]);
  const onImageEditorOpen = useCallback(() => { setOpenArtifactId(null); setCompareTarget(null); }, []);
  const imageEditor = useImageEditor({ canShare: !temporaryNext, onShare: openFilesForShare, onOpen: onImageEditorOpen });
  const closeImageEditor = imageEditor.close;
  const [lastImageEditorProps, setLastImageEditorProps] = useState<typeof imageEditor.props>(null);
  useEffect(() => {
    if (imageEditor.props) setLastImageEditorProps(imageEditor.props);
  }, [imageEditor.props]);
  useEffect(() => {
    if (imageEditor.props !== null) return;
    const timeout = setTimeout(() => setLastImageEditorProps(null), 750);
    return () => clearTimeout(timeout);
  }, [imageEditor.props]);
  // Opening a document closes the picture editor: the pane shows one thing.
  useEffect(() => {
    if (openArtifactId !== null) closeImageEditor();
  }, [openArtifactId, closeImageEditor]);
  // Sources trigger-in-bar (2026-09-22, Jesse's own screenshots): the
  // trigger lives in the assistant message's own action bar
  // (`AssistantActionBarExtra`), the compact list it opens renders below
  // the whole footer row (`AssistantMessageFooterExtra`) - two separate
  // slots the kit renders at two different points in the same message's
  // tree, so the open/closed state can't just be a `useState` local to
  // either one; it's lifted here and keyed by `turnId`, the same id
  // `CompareWithBareModelMenuItem` already reads off message metadata.
  const [openSourceIds, setOpenSourceIds] = useState<ReadonlySet<string>>(new Set());
  // `useCallback` with no deps (not inline closures in the `useMemo`
  // below): `SourcesActionBarTrigger`'s own unmount-cleanup effect keys
  // its dependency array on `close`, and `setOpenSourceIds` itself is
  // already React-stable, so these never need to change identity when
  // `openSourceIds` does. Found live: without this, EVERY toggle gave
  // `close` a fresh identity, which re-armed the effect and ran the
  // OLD closure's cleanup immediately - closing the panel the same
  // click had just opened.
  const toggleSourceOpen = useCallback((turnId: string) => {
    setOpenSourceIds((prev) => {
      const next = new Set(prev);
      if (next.has(turnId)) next.delete(turnId);
      else next.add(turnId);
      return next;
    });
  }, []);
  const closeSourceOpen = useCallback((turnId: string) => {
    setOpenSourceIds((prev) => {
      if (!prev.has(turnId)) return prev;
      const next = new Set(prev);
      next.delete(turnId);
      return next;
    });
  }, []);
  const sourcesOpenValue = useMemo(
    () => ({
      isOpen: (turnId: string) => openSourceIds.has(turnId),
      toggle: toggleSourceOpen,
      close: closeSourceOpen,
    }),
    [openSourceIds, toggleSourceOpen, closeSourceOpen],
  );
  // Slice 5(d): the same lifted-by-turnId shape as sources above, no
  // `close` needed - the Details trigger lives inside the "More" menu
  // itself (`MessageDetailsMenuItem`), not the bar's own row, so it's
  // never exposed to `AssistantActionBar`'s own autohide unmount.
  // Rule 12 step 11: the Code filter of the chat column. While on, the list holds coding-workspace chats only.
  // CODE-08 step 7: the old Code link opens /chat?kind=workspace, which starts with the Code filter chosen.
  const [codeLinkParams] = useSearchParams();
  const [codeOnly, setCodeOnly] = useState(() => codeLinkParams.get("kind") === "workspace");
  const kindRef = useRef<"workspace" | undefined>(undefined);
  kindRef.current = codeOnly ? "workspace" : undefined;
  // CODE-09 slice 3: inside the Code filter, Needs you and Archived chips; the counts and the rows are the one server answer.
  const [codeSub, setCodeSub] = useState<"needs_you" | "archived" | undefined>(undefined);
  const codeSubRef = useRef<"needs_you" | "archived" | undefined>(undefined);
  codeSubRef.current = codeOnly ? codeSub : undefined;
  const [codeTotals, setCodeTotals] = useState<{ needsYou: number; archived: number } | null>(null);
  const [codeListFailed, setCodeListFailed] = useState(false);
  const [openDetailsIds, setOpenDetailsIds] = useState<ReadonlySet<string>>(new Set());
  const toggleDetailsOpen = useCallback((turnId: string) => {
    setOpenDetailsIds((prev) => {
      const next = new Set(prev);
      if (next.has(turnId)) next.delete(turnId);
      else next.add(turnId);
      return next;
    });
  }, []);
  const detailsOpenValue = useMemo(
    () => ({
      isOpen: (turnId: string) => openDetailsIds.has(turnId),
      toggle: toggleDetailsOpen,
    }),
    [openDetailsIds, toggleDetailsOpen],
  );
  // A code review caught this: switching threads (onThreadIdChange,
  // inside useChatRuntime) left a previous thread's artifact
  // canvas open over the newly-loaded one - the panel has to close on
  // the same signal the phone/tablet Sheet already does.
  const { runtime, threadListAdapter, photoUploadsEnabled, imagePartsAvailable, goneConversationId, unopenableConversationId, forgetUnopenableConversation, connection, setConnection, thinking, setThinking, thinkingModeVisible, thinkingModeCapability, bareMode, setBareMode, autoReadReplies, setAutoReadReplies, ttsAvailable, packageScope, setPackageScope, turnSchedulerRef, liveVoiceActiveRef, pendingSpeechRef, pendingSpeculationRef, visibleConversationIdRef, activeTurnRef, askAnswerRef, isSpeaking, speakingEndedAt, speechFailed, voiceTurnSpeakingChange, dictationLevelMeter } = useChatRuntime(person, () => {
    setSheetOpen(false);
    setOpenArtifactId(null);
    setCompareTarget(null);
    imageEditor.close();
  }, temporaryNext, voiceOpen, setOpenArtifactId, setDraftConversationId, retryWithCurrentCompanionRef, tryCompanionIdRef, voiceTimingShared, projectPage?.folderId, kindRef, codeSubRef, setCodeTotals, setCodeListFailed);
  useEffect(() => {
    const askKey = askText ? `${routeLocation.key}:${askText}` : undefined;
    if (!askText || handledAsk.current === askKey) return;
    handledAsk.current = askKey;
    const next = new URLSearchParams(askParams);
    next.delete("ask");
    setAskParams(next, { replace: true });
    runtime.thread.composer.setText(askText);
    runtime.thread.composer.send();
    // Unlike a typed send, this one leaves the words in the box once the new chat takes over, so they would send twice.
    setTimeout(() => { if (runtime.thread.composer.getState().text === askText) runtime.thread.composer.setText(""); }, 0);
  }, [askText, askParams, setAskParams, runtime, routeLocation.key]);
  const threadListState = useChatThreadListState(runtime);
  // CODE-09: a new coding session starts from the chat list itself (folder choice with import, mode choice), and lands in its own chat. Adults the hub allows only.
  // The hub's own readiness answer is also the admission check: it refuses (403) anyone who may not start a coding session.
  // Same cached answer the page asks for: with Coding off the readiness route would refuse with a 403 the console logs.
  const startAccess = useQuery({ queryKey: ["coding-access", person.id], queryFn: api.codingAccess, enabled: isAdultBand(person.age_band) && !temporaryNext, retry: false });
  const startReadiness = useQuery({ queryKey: CODE_READINESS_KEY, queryFn: codeApi.readiness, enabled: isAdultBand(person.age_band) && !temporaryNext && startAccess.data?.allowed === true, retry: false, staleTime: 5_000 });
  const canStartSession = isAdultBand(person.age_band) && !temporaryNext && startReadiness.data?.ready === true;
  // CODE-09 readiness: Coding is allowed for this adult but cannot start now: the Code filter says which piece is missing and what to do, in place of a silent missing button.
  // Shown where the person already has Code (a coding chat or the Code filter open), so a chat list that never used Code gains nothing.
  const notReady = isAdultBand(person.age_band) && !temporaryNext && startAccess.data?.allowed === true && startReadiness.data?.ready === false ? startReadiness.data : null;
  const [newSessionOpen, setNewSessionOpen] = useState(false);
  // Phase 3 port P3: "New session like this one" opens this dialog with the other session's folder, mode and place already filled.
  const [newSessionLike, setNewSessionLike] = useState<NewSessionLike | undefined>(undefined);
  useEffect(() => {
    const onLike = (event: Event) => { setNewSessionLike((event as CustomEvent<NewSessionLike>).detail); setNewSessionOpen(true); };
    window.addEventListener(NEW_SESSION_LIKE_EVENT, onLike);
    return () => window.removeEventListener(NEW_SESSION_LIKE_EVENT, onLike);
  }, []);
  const openStartedSession = useCallback(async (sessionId: string) => {
    setNewSessionOpen(false);
    setNewSessionLike(undefined);
    setCodeOnly(true);
    setCodeSub(undefined);
    try {
      const { conversation_id } = await codeApi.conversation(sessionId);
      await runtime.threads.reload();
      await runtime.threads.switchToThread(conversation_id);
    } catch { void runtime.threads.reload(); }
  }, [runtime]);
  const showCodeFilter = !temporaryNext && (codeOnly || canStartSession || threadListState.threadIds.some((id) => Boolean((threadListState.threadItems[id]?.custom as { coding_session_id?: string | null } | undefined)?.coding_session_id)));
  const archivedChats = useMemo(() => temporaryNext ? [] : threadListState.archivedThreadIds.map((id) => ({ id, title: threadListState.threadItems[id]?.title ?? "" })), [threadListState, temporaryNext]);
  const hasThreads = threadListState.threadIds.length > 0;
  const isLoadingThreads = threadListState.isLoading;
  const [newChatTick, setNewChatTick] = useState(0);
  useEffect(() => { if (newChatTick > 0) startNewChatPick(); }, [newChatTick]);
  const onNewChatStarted = useCallback(() => { setSheetOpen(false); setNewChatTick((tick) => tick + 1); }, [setSheetOpen]);
  const { projects, settingsDialog } = useChatProjects({ person, temporary: temporaryNext, onNewChatStarted, runtime });
  // One plain list (decisions 19, 23 to 25): row details, the Needs you count and the filter icon's narrowing, for people with coding on.
  const codingOn = !temporaryNext && startAccess.data?.allowed === true;
  const [rowFilter, setRowFilter] = useState<RowFilter>({});
  // I12: the newest coding chats are fetched ahead, so a first opening is not blank.
  usePrefetchCodingChats(codingOn ? threadListState.threadIds.flatMap((id) => (threadListState.threadItems[id]?.custom as { coding_session_id?: string | null } | undefined)?.coding_session_id ?? []) : []);
  const { rows: sidebarRows, facets: sidebarFacets } = useSidebarRows({ state: threadListState, codingOn, folders: projects?.folders ?? [] });
  const switcher = useMemo<SwitcherData>(() => ({ items: recentSwitcherItems(threadListState, sidebarRows), onSelect: (id) => { void runtime.threads.switchToThread(id); } }), [threadListState, sidebarRows, runtime]);
  const visibleIds = useMemo(() => (codingOn && (rowFilter.kind || rowFilter.project || rowFilter.state || rowFilter.computer) ? visibleThreadIds(sidebarFacets, rowFilter) : null), [codingOn, rowFilter, sidebarFacets]);
  // CHAT-18: the list shows 30 chats and loads the next 30 near the bottom; a typed search reads them all.
  const reloadThreadList = useCallback(() => runtime.threads.reload(), [runtime]);
  useChatListPaging(threadListAdapter, reloadThreadList, column.search.trim() !== "");
  // The Code filter asks the hub for a different list, so a change reloads it (the first render already loaded the unfiltered one).
  const codeFilterSeen = useRef(false);
  useEffect(() => {
    if (!codeFilterSeen.current) { codeFilterSeen.current = true; return; }
    void reloadThreadList();
  }, [codeOnly, codeSub, reloadThreadList]);
  // CHAT-19: a message found by the search box opens its chat, then scrolls to the message.
  const [searchOrigin, setSearchOrigin] = useState<{ conversationId: string; turnId: string; role: "user" | "assistant"; nonce: number } | null>(null);
  // CHAT-19: the hit's turn goes to the thread as its origin, the same path a link to a turn takes: it reads back older pages until
  // the message is on screen, then scrolls to it and highlights it.
  const openSearchHit = (conversationId: string, _messageId: string, hit: ChatSearchMessage) => {
    setSearchOrigin({ conversationId, turnId: hit.turn_id, role: hit.speaker === "user" ? "user" : "assistant", nonce: Date.now() });
    void runtime.threads.switchToThread(conversationId);
    setSheetOpen(false);
  };
  const threadSidebarBody = (
    <ThreadListRoot density="compact" tourId="chat.history">
      {notReady && showCodeFilter ? <CodeNotReadyNote readiness={notReady} /> : null}
      {showCodeFilter && codeOnly && codeTotals ? (
        <div data-slot="chat-code-chips" role="group" aria-label={i18n._({ id: "Filter coding chats", message: "Filter coding chats" })} className="flex items-center gap-1 px-2.5 pb-1">
          <Button type="button" size="sm" variant={codeSub === "needs_you" ? "secondary" : "ghost"} aria-pressed={codeSub === "needs_you"} onClick={() => setCodeSub(codeSub === "needs_you" ? undefined : "needs_you")}>{i18n._({ id: "Needs you ({count})", message: "Needs you ({count})", values: { count: codeTotals.needsYou } })}</Button>
          <Button type="button" size="sm" variant={codeSub === "archived" ? "secondary" : "ghost"} aria-pressed={codeSub === "archived"} onClick={() => setCodeSub(codeSub === "archived" ? undefined : "archived")}>{i18n._({ id: "Archived ({count})", message: "Archived ({count})", values: { count: codeTotals.archived } })}</Button>
        </div>
      ) : null}
      <Dialog open={newSessionOpen} onOpenChange={(open) => { setNewSessionOpen(open); if (!open) setNewSessionLike(undefined); }}><DialogContent size="lg"><DialogHeader><DialogTitle>{i18n._({ id: "New session", message: "New session" })}</DialogTitle></DialogHeader><NewSession {...(newSessionLike ? { like: newSessionLike } : {})} onStarted={(id) => void openStartedSession(id)} /></DialogContent></Dialog>
      <ThreadListItems density="compact" searchQuery={hasThreads ? column.search : ""} pinnable={!temporaryNext} projects={projects} groupLimit={5} rows={sidebarRows} visibleIds={visibleIds} labels={{ needsYou: i18n._({ id: "Needs you", message: "Needs you" }) }} />
      {hasThreads ? <ChatSearchResults query={column.search} onOpen={openSearchHit} /> : null}
      {archivedChats.length > 0 ? (
        <Collapsible key={codeOnly && codeSub === "archived" ? "open" : "closed"} defaultOpen={codeOnly && codeSub === "archived"} data-slot="chat-archived">
          {codeOnly && codeSub === "archived" ? null : <CollapsibleTrigger asChild><Button type="button" variant="ghost" size="sm">{i18n._({ id: "Archived ({count})", message: "Archived ({count})", values: { count: archivedChats.length } })}</Button></CollapsibleTrigger>}
          <CollapsibleContent>
            {/* CHAT-16: rows are drawn at the normal list's compact size (36px, small text, same untitled name), not the kit List's 48px rows. */}
            <ul aria-label={i18n._({ id: "Archived chats", message: "Archived chats" })} className="flex list-none flex-col p-0">
              {archivedChats.map((item) => {
                const name = item.title || i18n._({ id: "ui.New Chat", message: "New Chat" });
                return (
                  <li key={item.id} data-slot="chat-archived-row" className="group relative flex min-h-9 items-center rounded-lg hover:bg-muted has-focus-visible:bg-muted">
                    <button type="button" className="flex h-full min-w-0 flex-1 items-center rounded-lg px-2.5 text-start outline-none focus-visible:ring-1 focus-visible:ring-ring/50" onClick={() => { void runtime.threads.switchToThread(item.id); setSheetOpen(false); }}>
                      <span data-slot="chat-archived-row-title" className="min-w-0 flex-1 truncate">{name}</span>
                    </button>
                    <Button type="button" variant="ghost" size="sm" aria-label={i18n._({ id: "Restore {name}", message: "Restore {name}", values: { name } })} onClick={() => void runtime.threads.getItemById(item.id).unarchive()}>{i18n._({ id: "Restore", message: "Restore" })}</Button>
                  </li>
                );
              })}
            </ul>
          </CollapsibleContent>
        </Collapsible>
      ) : null}
      {!isLoadingThreads && !hasThreads && archivedChats.length === 0 ? <p data-slot="chat-column-empty" role={codeOnly && codeListFailed ? "alert" : undefined} className="px-2.5 py-2 text-sm text-muted-foreground">{codeOnly && codeListFailed ? i18n._({ id: "The coding chats did not load. Try again in a moment.", message: "The coding chats did not load. Try again in a moment." }) : codeOnly && codeSub === "needs_you" ? i18n._({ id: "Nothing is waiting for you.", message: "Nothing is waiting for you." }) : codeOnly && codeSub === "archived" ? i18n._({ id: "No archived coding chats.", message: "No archived coding chats." }) : codeOnly ? i18n._({ id: "No coding chats yet.", message: "No coding chats yet." }) : i18n._({ id: "Your chats will show up here.", message: "Your chats will show up here." })}</p> : null}
    </ThreadListRoot>
  );
  // Enter in the column's search opens the first match, pinned conversations first, the same order the list draws.
  const openFirstSearchResult = () => {
    const query = column.search.trim().toLowerCase();
    if (!query) return;
    const threads = searchableThreadsFor(threadListState, temporaryNext);
    const ordered = [...threads.filter((thread) => thread.pinned), ...threads.filter((thread) => !thread.pinned)];
    const first = ordered.find((thread) => thread.title.toLowerCase().includes(query));
    if (!first) return;
    void runtime.threads.switchToThread(first.id);
    column.setSearch("");
    setSheetOpen(false);
  };
  // Option/Alt+Up and Down: the previous or next chat, in the order the column draws them.
  const stepRef = useRef<(delta: -1 | 1) => void>(() => {});
  stepRef.current = (delta) => {
    const threads = searchableThreadsFor(threadListState, temporaryNext).map((thread) => ({ id: thread.id, pinned: thread.pinned, at: threadListState.threadItems[thread.id]?.lastMessageAt }));
    const ids = drawnChatOrder(threads, sidebarRows, visibleIds);
    const next = stepThrough(ids, threadListState.mainThreadId, delta);
    if (next) void runtime.threads.switchToThread(next);
  };
  useEffect(() => registerStepShortcut((delta) => stepRef.current(delta)), []);
  const newChatAction = { label: i18n._({ id: "New chat", message: "New chat" }), disabled: chatAvailability === "unavailable", onClick: () => { void runtime.threads.switchToNewThread(); setPendingChatFolder(null); setSheetOpen(false); setNewChatTick((tick) => tick + 1); if (projectRoute) navigate("/chat"); } };
  // CHAT-PHONE-SHEET-01: the phone's menu drawer lists New chat and the recent chats, the same rows Code and Files hand it.
  const drawerGroups = useMemo(() => chatDrawerGroups(threadListState, {
    temporary: temporaryNext,
    newChatLabel: i18n._({ id: "New chat", message: "New chat" }),
    untitledLabel: i18n._({ id: "ui.New Chat", message: "New Chat" }),
    recentLabel: i18n._({ id: "Recent chats", message: "Recent chats" }),
    newChatDisabled: chatAvailability === "unavailable",
    onNewChat: () => newChatActionRef.current.onClick(),
    onOpen: (id) => { void runtime.threads.switchToThread(id); },
  }), [threadListState, temporaryNext, chatAvailability, runtime]);
  const drawerNode = useMemo(() => <SectionSidebarDrawerSections groups={drawerGroups} />, [drawerGroups]);
  useDrawerSections(drawerNode);
  const newChatActionRef = useRef(newChatAction);
  newChatActionRef.current = newChatAction;
  const threadSidebar = (id: string, mobile = false) => (
    <SectionSidebar
      {...(mobile ? {} : { standalone: true })}
      density="compact"
      collapsed={mobile ? false : column.collapsed}
      onCollapsedChange={(collapsed) => { if (mobile) setSheetOpen(!collapsed); else column.setCollapsedPreference(collapsed); }}
      collapseLabels={{ hide: "Hide conversations", show: "Show conversations", pin: "Keep conversations open" }}
      collapsedStyle="hidden"
      headerActions={mobile ? <>{mobile ? <TooltipIconButton tooltip={i18n._({ id: "Chat settings", message: "Chat settings" })} data-slot="chat-column-icon" asChild><Link to={CHAT_SETTINGS_PATH} aria-label={i18n._({ id: "Chat settings", message: "Chat settings" })}><VoiceSettingsIcon className="size-4.5" /></Link></TooltipIconButton> : null}</> : undefined}
      searchActions={codingOn ? <>{showCodeFilter && canStartSession ? <TooltipIconButton tooltip={i18n._({ id: "New session", message: "New session" })} data-slot="new-session" onClick={() => setNewSessionOpen(true)}><CodeIcon aria-hidden className="size-4.5" /></TooltipIconButton> : null}{codingOn ? <FilterMenu label={i18n._({ id: "Filter conversations", message: "Filter conversations" })} groups={filterGroups(sidebarFacets, rowFilter)} onChange={(group, value) => setRowFilter((current) => changeFilter(current, group, value))} /> : null}</> : undefined}
      search={hasThreads ? { value: column.search, onChange: column.setSearch, onSubmit: openFirstSearchResult, label: i18n._({ id: "Search chats", message: "Search chats" }) } : undefined}
      primaryAction={newChatAction}
      footerSlot={codingOn ? <><SidebarComputers codingOn compact={mobile} /><SidebarUsage codingOn personId={person.id} /></> : undefined}
      collapseShortcut={{ label: chatColumnShortcutLabel(), keys: "Meta+B Control+B" }}
      sidebarProps={{ id, "data-slot": "chat-rail", "aria-label": i18n._({ id: "Conversations", message: "Conversations" }), role: "region", "data-touch-target-exempt": "", ...(mobile ? { "data-chat-column-mobile": "", className: "w-full pe-10" } : {}) }}
      body={threadSidebarBody}
    />
  );
  const previousImagePartsAvailable = useRef(imagePartsAvailable);
  useEffect(() => {
    if (previousImagePartsAvailable.current === imagePartsAvailable) return;
    previousImagePartsAvailable.current = imagePartsAvailable;
    // assistant-ui snapshots attachmentAccept and does not notify its
    // composer when only an existing adapter's accept list changes. Its
    // public run-config setter emits that notification; a shallow copy keeps
    // the request config's value exactly the same while refreshing the file
    // picker's accepted types.
    const currentRunConfig = runtime.thread.composer.getState().runConfig;
    runtime.thread.composer.setRunConfig({ ...currentRunConfig });
  }, [imagePartsAvailable, runtime]);
  const voiceSession = useLiveVoiceSession({
    composer: runtime.thread.composer,
    open: voiceOpen,
    onOpenChange: closeAwareSetVoiceOpen,
    installationNotice: chatAvailability === "unavailable" && composerNotice?.text.startsWith("The AI is still installing.") === true,
    onProblem: (kind: VoiceFailureKind) => {
      const minor = !isAdultBand(person.age_band);
      // Adults also see which step failed and the browser's own error, with a button that copies the details.
      const failure = lastMicFailure();
      const detail = !minor && kind.startsWith("microphone_") && failure
        ? { description: micFailureLine(failure), duration: 20_000, action: { label: "Copy details", onClick: () => void copyMicDetails(failure).then((ok) => notify.info(ok ? i18n._({ id: "Details copied.", message: "Details copied." }) : i18n._({ id: "Could not copy. Select the text instead.", message: "Could not copy. Select the text instead." }))) } }
        : {};
      const line = () => notify.problem(translateDescriptor(voiceFailureMessage(kind, { minor, canOpenRepairs: isOwnerOrAdminRole(person.role) })), { id: "voice-problem", ...detail });
      if (kind !== "microphone_blocked") return line();
      // Diagnose only: the browser allows the mic here, so the failure is something else; say so once, never reopen.
      void micGate.diagnose().then((ok) => { if (ok) notify.problem(translateDescriptor(voiceFailureMessage("microphone_setup", { minor, canOpenRepairs: false })), { id: "voice-problem", ...detail }); });
    },
    idleCloseMs: voiceOpenedByWake ? WAKE_SESSION_IDLE_CLOSE_MS : null,
    turnSchedulerRef,
    liveVoiceActiveRef,
    pendingSpeechRef,
    activeTurnRef,
    // STT-SMARTTURN-01: only a conversation that already exists is speculated on (a new chat's first turn has no window to gain from, and a held run must create nothing).
    speculation: { getConversationId: () => visibleConversationIdRef.current ?? undefined, pendingRef: pendingSpeculationRef },
    cancelRun: runtime.thread.cancelRun,
    voiceBargeIn: true,
    onSpeakingChange: voiceTurnSpeakingChange,
    isSpeaking,
    speakingEndedAt,
    speechFailed,
    voiceTimingSocketRef: voiceTimingShared.socket,
    // VOICE-TRACE-01: `?voicetrace=10` on the chat page, owner or admin only: the next 10 utterances' timelines (names and numbers) go to the hub's record folder.
    traceUtterances: isOwnerOrAdminRole(person.role) ? voiceTraceUtterancesFromSearch(window.location.search) : 0,
    onVoiceTiming: ({ sttMs, phase, speculative, edgePartials, echoDrops, bargePauseMs, bargeGateBlockedMs, bargeSinceReplyMs, bargePaused, bargeOutcome }) => { voiceTimingShared.sttMs.current = sttMs; if (phase === "final") { voiceTimingShared.finalAt.current = performance.now(); voiceTimingShared.turnId.current = undefined; voiceTimingShared.outcome.current = { ...(speculative ? { speculative } : {}), ...(edgePartials !== undefined ? { edge_partials: edgePartials } : {}), ...(echoDrops ? { echo_drops: echoDrops } : {}), ...(bargePauseMs !== undefined ? { barge_pause_ms: bargePauseMs } : {}), ...(bargeGateBlockedMs !== undefined ? { barge_gate_blocked_ms: bargeGateBlockedMs } : {}), ...(bargeSinceReplyMs !== undefined ? { barge_since_reply_ms: bargeSinceReplyMs } : {}), ...(bargePaused !== undefined ? { barge_paused: bargePaused } : {}), ...(bargeOutcome ? { barge_outcome: bargeOutcome } : {}) }; } },
  });
  const [pageSearchParams] = useSearchParams();
  const requestedConversationId = pageSearchParams.get("conversation") ?? undefined;
  const requestedTurnId = pageSearchParams.get("turn") ?? undefined;
  const originMessageRole = pageSearchParams.get("message") === "user" ? "user" : "assistant";
  const openingConversationId = requestedConversationId !== unopenableConversationId ? requestedConversationId : undefined;
  // Every new, empty chat starts on Local, however it was reached: New chat, /new, the chat rail, a project, or deleting the open chat. The tick
  // above covers New chat pressed while already on a new one, whose thread does not change.
  const newThreadId = threadListState.threadItems[threadListState.mainThreadId]?.status === "new" && !requestedConversationId ? threadListState.mainThreadId : undefined;
  useEffect(() => { if (newThreadId) startNewChatPick(); }, [newThreadId]);
  // PREP-44: a chat that will not open shows that one line and nothing of a new chat or of the chat itself (no welcome, composer or header).
  const openFailed = Boolean(requestedConversationId) && requestedConversationId === unopenableConversationId;
  const chatMissing = openFailed && requestedConversationId === goneConversationId;
  // A greeting by name on an empty chat, the same line until another chat is opened. The lines are English only, so other languages keep the stock question.
  const greetingKey = `${routeLocation.key}:${openingConversationId ?? ""}:${newChatTick}`;
  const greetingPick = useMemo(() => Math.random(), [greetingKey]);
  const greeting = i18n.locale.startsWith("en") ? starterGreeting(person.display_name, new Date().getHours(), greetingPick) : undefined;
  // Decision 19: a conversation linked to a coding session draws that session's thread (the chat turns before the hand-off first, then the work), in place of the plain thread.
  const embeddedAccess = useQuery({ queryKey: ["coding-access", person.id], queryFn: api.codingAccess, enabled: isAdultBand(person.age_band), retry: false });
  // I12: the runtime switches threads before the address catches up, and the chat list already knows which chats have a workspace. Reading
  // the runtime's own thread first means a coding chat never paints as an empty plain thread while the address and the conversation load.
  const mainItem = threadListState.threadItems[threadListState.mainThreadId];
  const shownConversationId = mainItem?.remoteId ?? openingConversationId;
  const listedSessionId = (mainItem?.custom as { coding_session_id?: string | null } | undefined)?.coding_session_id;
  const embeddedConversation = useQuery({ queryKey: ["conversation", shownConversationId], queryFn: () => api.conversation(shownConversationId!), enabled: Boolean(shownConversationId) });
  const shownSessionId = embeddedConversation.data ? embeddedConversation.data.coding_session_id ?? null : listedSessionId ?? null;
  const attaching = useAttachingConversation();
  const embeddedSessionId = isAdultBand(person.age_band) && embeddedAccess.data?.allowed === true && shownConversationId && attaching !== shownConversationId ? shownSessionId : null;
  useChatSeenMark(embeddedSessionId);
  const leadTurns = useQuery({ queryKey: ["chat-lead-turns", shownConversationId], queryFn: () => api.conversationTurns(shownConversationId!), enabled: embeddedSessionId !== null, retry: false });
  const lead = useMemo(() => leadingMessages(leadTurns.data ?? [], "companion"), [leadTurns.data]);
  // A failed open only counts for that visit: going anywhere else forgets
  // it, so the same chat reached again later is held while it opens.
  useEffect(() => {
    if (unopenableConversationId !== undefined && requestedConversationId !== unopenableConversationId) forgetUnopenableConversation();
  }, [requestedConversationId, unopenableConversationId, forgetUnopenableConversation]);
  const thinkingModeValue = useMemo(
    () => ({
      mode: (thinking ? "thinking" : "instant") as "instant" | "thinking",
      setMode: (mode: "instant" | "thinking") => setThinking(mode === "thinking"),
    }),
    [thinking, setThinking],
  );
  const bareModeValue = useMemo(() => ({ on: bareMode, toggle: () => setBareMode((value) => !value) }), [bareMode, setBareMode]);
  const packageScopeValue = useMemo(() => ({ scope: packageScope, setScope: setPackageScope }), [packageScope, setPackageScope]);
  const temporaryChatValue = useMemo(() => ({ on: temporaryNext }), [temporaryNext]);
  const closeArtifact = () => { setOpenArtifactId(null); coordinatedSheets.close("artifact"); };
  const closeCompare = () => setCompareTarget(null);
  const artifactCanvasId = isDesktopCanvas ? lastCanvasArtifactId : openArtifactId;
  const artifactQuery = useArtifactCanvas(artifactCanvasId);
  const compareCanvas = useBareCompareCanvas(compareTarget);
  const artifactCanvas = artifactCanvasId === null ? null : (
    <CanvasSplit variant="pane">
      <CanvasSplitThread>
        <CanvasSplitMessage speaker="assistant">{artifactQuery.data ? `Wrote "${artifactQuery.data.title}."` : "Wrote the document."}</CanvasSplitMessage>
      </CanvasSplitThread>
      <CanvasSplitDocument>
        <AsyncState
          data={artifactQuery.data}
          error={artifactQuery.isError}
          isFetching={artifactQuery.isFetching}
          onRetry={() => void artifactQuery.refetch()}
          errorMessage={errorLine(artifactQuery.error, "Could not load this document.")}
          loadingLabel="Loading document"
        >
          {(artifact) => (
            <>
              <CanvasSplitHeader title={artifact.title} version={artifact.version} saved onCopy={() => void navigator.clipboard.writeText(artifact.body)} onClose={closeArtifact} />
              <CanvasSplitBody>
                <MarkdownDocument text={artifact.body} />
              </CanvasSplitBody>
            </>
          )}
        </AsyncState>
      </CanvasSplitDocument>
    </CanvasSplit>
  );
  const compareCanvasElement = compareTarget === null ? null : (
    <CanvasSplit>
      <CanvasSplitDocument>
        <CanvasSplitHeader title={i18n._({ id: "Ours", message: "Ours" })} version={1} saved onCopy={() => void navigator.clipboard.writeText(compareTarget.ourText)} onClose={closeCompare} />
        <CanvasSplitBody>
          <CanvasSplitLine>{compareTarget.ourText}</CanvasSplitLine>
          {compareCanvas.trace ? (
            <>
              <CanvasSplitLine heading>{i18n._({ id: "Trace", message: "Trace" })}</CanvasSplitLine>
              <CanvasSplitLine>{i18n._({ id: "Rung:", message: "Rung:" })}{" "}{compareCanvas.trace.rung ?? "none"}</CanvasSplitLine>
              <CanvasSplitLine>
                {i18n._({ id: "Route:", message: "Route:" })}{" "}{compareCanvas.trace.routing_tier ?? "model"}
                {compareCanvas.trace.routing_score !== null ? ` (${compareCanvas.trace.routing_score.toFixed(2)})` : ""}
              </CanvasSplitLine>
              <CanvasSplitLine>{i18n._({ id: "Rules fired:", message: "Rules fired:" })}{" "}{compareCanvas.trace.rules.length > 0 ? compareCanvas.trace.rules.join(", ") : "none"}</CanvasSplitLine>
              <CanvasSplitLine>{i18n._({ id: "Guard:", message: "Guard:" })}{" "}{compareCanvas.trace.guard_reason ?? "none"}</CanvasSplitLine>
              <CanvasSplitLine>{i18n._({ id: "Thinking:", message: "Thinking:" })}{" "}{compareCanvas.trace.stats?.thinking ? "on" : "off"}</CanvasSplitLine>
              <CanvasSplitLine>{i18n._({ id: "Model:", message: "Model:" })}{" "}{compareCanvas.trace.stats?.engine ?? "unknown"}</CanvasSplitLine>
              <CanvasSplitLine>{i18n._({ id: "Persona in effect:", message: "Persona in effect:" })}{" "}{compareCanvas.trace.persona_fragments || "none"}</CanvasSplitLine>
            </>
          ) : null}
        </CanvasSplitBody>
      </CanvasSplitDocument>
      <CanvasSplitDocument>
        <CanvasSplitHeader title={i18n._({ id: "Bare model", message: "Bare model" })} version={1} saved onCopy={() => void navigator.clipboard.writeText(compareCanvas.bareText)} onClose={closeCompare} />
        <CanvasSplitBody writing={compareCanvas.status === "streaming"}>
          {compareCanvas.status === "loading" ? <CanvasSplitLine>{i18n._({ id: "Asking the bare model…", message: "Asking the bare model…" })}</CanvasSplitLine> : null}
          {compareCanvas.status === "error" ? <CanvasSplitLine>{compareCanvas.errorMessage}</CanvasSplitLine> : null}
          {compareCanvas.bareText ? <CanvasSplitLine>{compareCanvas.bareText}</CanvasSplitLine> : null}
          {compareCanvas.refused ? <CanvasSplitLine>{i18n._({ id: "The bare reply was refused by the same safety pass a real turn uses.", message: "The bare reply was refused by the same safety pass a real turn uses." })}</CanvasSplitLine> : null}
        </CanvasSplitBody>
      </CanvasSplitDocument>
    </CanvasSplit>
  );

  const showColumnButton = column.collapsed ? <SectionSidebarShowButton label={i18n._({ id: "Show conversations", message: "Show conversations" })} controls={CHAT_COLUMN_ID} onClick={() => column.setCollapsedPreference(false)} /> : null;
  return (
    <AssistantRuntimeProvider runtime={runtime}>
      {handoffDialog}
      <ChatAmbientRing isSpeaking={isSpeaking} voiceListening={voiceSession.mode === "listening"} wakeListening={chatWake.indicator?.listening.startsWith("Listening for") === true} person={person} conversationId={temporaryNext ? undefined : draftConversationId} />
      <ChatAvailabilityContext.Provider value={chatAvailability}>
      <ChatComposerNoticeContext.Provider value={composerNotice}>
      <ArtifactOpenContext.Provider value={(id) => { if (id !== null && !isDesktopCanvas) coordinatedSheets.show("artifact"); else if (id === null) coordinatedSheets.close("artifact"); setOpenArtifactId(id); }}>
      <ReloadMainThreadProvider>
      <ConfirmAskAnswerProvider askAnswerRef={askAnswerRef}>
      <AdminContext.Provider value={isOwnerOrAdminRole(person.role)}>
      <ChatAgeBandContext.Provider value={person.age_band ?? "child"}>
      <ChatActorContext.Provider value={person.id}>
      <CompareOpenContext.Provider value={setCompareTarget}>
      <SourcesOpenContext.Provider value={sourcesOpenValue}>
      <DetailsOpenContext.Provider value={detailsOpenValue}>
      <ThinkingModeContext.Provider value={thinkingModeValue}>
      <ThinkingModeCapabilityContext.Provider value={thinkingModeCapability}>
      <BareModeContext.Provider value={bareModeValue}>
      <TemporaryChatContext.Provider value={temporaryChatValue}>
      <RetryWithCurrentCompanionSetterContext.Provider value={{ arm: () => { retryWithCurrentCompanionRef.current = true; }, consume: () => { const value = retryWithCurrentCompanionRef.current; retryWithCurrentCompanionRef.current = false; return value; } }}>
      <DraftConversationContext.Provider value={draftConversationId}>
      <PackageScopeContext.Provider value={packageScopeValue}>
      <ImageEditContext.Provider value={imageEditor.editContext}>
      <AudioUploadsContext.Provider value={isAdultBand(person.age_band)}>
      <PhotoUploadsContext.Provider value={{ settingAllowed: photoUploadsEnabled, modelCanReadPictures: imagePartsAvailable }}>
      <VoiceSessionProvider value={{ open: voiceOpen, setOpen: closeAwareSetVoiceOpen, openFromWake: openVoiceFromWake }}>
      <WakeWordPersonContext.Provider value={person}>
      <DictationLevelMeterProvider value={dictationLevelMeter}>
      <ChatColumnControlContext.Provider value={column.control}>
        <ChatShortcutRegistration {...(newSessionOpen ? { onNew: () => {} } : {})} />
        <ChatShortcutReference scope="page" />
        <AskHandoff />
        {/* Keep the docked wake control when ambient mode is off; moving it to the top right is a later slice. */}
        {chatWake.indicator && !ambient ? <LauncherBubble docked open={false} unread={0} greeting="" prompts={[]} {...chatWake.indicator} /> : null}
        <ArtifactCacheInvalidator />
              <ChatDocumentTitle person={person} />
              {deleteMedia.ask ? (
                <AlertDialog open onOpenChange={(open) => { if (!open) deleteMedia.answer("cancel"); }}>
                  <AlertDialogContent data-testid="chat-delete-media">
                    <AlertDialogHeader>
                      <AlertDialogTitle>{i18n._({ id: "Delete this chat?", message: "Delete this chat?" })}</AlertDialogTitle>
                      <AlertDialogDescription>{i18n._({ id: "This chat made {media}. Delete them too, or keep them in your Library? Deleted files wait in Trash for 30 days.", message: "This chat made {media}. Delete them too, or keep them in your Library? Deleted files wait in Trash for 30 days.", values: { media: describeMedia(deleteMedia.ask.count) } })}</AlertDialogDescription>
                    </AlertDialogHeader>
                    <AlertDialogFooter>
                      <AlertDialogCancel onClick={() => deleteMedia.answer("cancel")}>{i18n._({ id: "Cancel", message: "Cancel" })}</AlertDialogCancel>
                      <AlertDialogCancel onClick={() => deleteMedia.answer("keep")}>{i18n._({ id: "Keep {media}", message: "Keep {media}", values: { media: describeMedia(deleteMedia.ask.count) } })}</AlertDialogCancel>
                      <AlertDialogAction variant="destructive" onClick={() => deleteMedia.answer("delete")}>{i18n._({ id: "Delete chat and {media}", message: "Delete chat and {media}", values: { media: describeMedia(deleteMedia.ask.count) } })}</AlertDialogAction>
                    </AlertDialogFooter>
                  </AlertDialogContent>
                </AlertDialog>
              ) : null}
              {remix.ask ? (
                <AlertDialog open onOpenChange={(open) => { if (!open) remix.answer(null); }}>
                  <AlertDialogContent data-testid="remix-dialog">
                    <AlertDialogHeader>
                      <AlertDialogTitle>{i18n._({ id: "Remix this {kind}", message: "Remix this {kind}", values: { kind: remix.ask.kind } })}</AlertDialogTitle>
                      <AlertDialogDescription>{i18n._({ id: "Describe what you want changed. The original stays.", message: "Describe what you want changed. The original stays." })}</AlertDialogDescription>
                    </AlertDialogHeader>
                    <Textarea aria-label={i18n._({ id: "Describe the changes to this {kind}", message: "Describe the changes to this {kind}", values: { kind: remix.ask.kind } })} placeholder={i18n._({ id: "For example: make it night time, add a red hat", message: "For example: make it night time, add a red hat" })} value={remix.words} maxLength={2000} rows={5} onChange={(event) => remix.setWords(event.target.value)} />
                    <AlertDialogFooter>
                      <AlertDialogCancel onClick={() => remix.answer(null)}>{i18n._({ id: "Cancel", message: "Cancel" })}</AlertDialogCancel>
                      <AlertDialogAction disabled={remix.words.trim() === ""} onClick={() => remix.answer(remix.words.trim())}>{i18n._({ id: "Make it", message: "Make it" })}</AlertDialogAction>
                    </AlertDialogFooter>
                  </AlertDialogContent>
                </AlertDialog>
              ) : null}
        <ChatTitleCatchUp incognito={temporaryNext} />
        <ChatLockReload />
        <ShareIntake personId={person.id} ready={imagePartsAvailable} />
        <ChatMemoryPoll incognito={temporaryNext} />
        <ChatHeaderDataBridge autoReadReplies={autoReadReplies} setAutoReadReplies={setAutoReadReplies} ttsAvailable={ttsAvailable} pinnable={!temporaryNext} trying={tryActive} person={person} conversationId={temporaryNext ? undefined : draftConversationId} sheetOpen={sheetOpen} onToggleSheet={() => setSheetOpen((open) => !open)} inShellBar={barOnPhone} switcher={switcher} />
        <ProjectResultReload />
        {settingsDialog}
        <Dialog open={micGate.problem !== null} onOpenChange={(open) => { if (!open) micGate.dismiss(); }}>
          <DialogContent aria-label={i18n._({ id: "Microphone help", message: "Microphone help" })}>
            {micGate.problem ? (() => {
              const help = micHelp(micGate.problem);
              return (
                <>
                  <DialogHeader>
                    <DialogTitle>{help.title}</DialogTitle>
                    <DialogDescription>{help.cause}</DialogDescription>
                  </DialogHeader>
                  {help.steps.length ? <ol className="list-decimal space-y-1 pl-5 text-sm">{help.steps.map((step) => <li key={step}>{step}</li>)}</ol> : null}
                  {micGate.problem !== "insecure" && micGate.problem !== "safari_ask" && lastMicFailure() ? <p className="break-words text-xs text-muted-foreground">{micFailureLine(lastMicFailure()!)}</p> : null}
                  <DialogFooter>
                    {micGate.problem !== "insecure" && micGate.problem !== "safari_ask" && lastMicFailure() ? <Button variant="ghost" onClick={() => void copyMicDetails().then((ok) => notify.info(ok ? "Details copied." : "Could not copy. Select the text instead."))}>{i18n._({ id: "Copy details", message: "Copy details" })}</Button> : null}
                    <Button variant="outline" onClick={micGate.dismiss}>{i18n._({ id: "Close", message: "Close" })}</Button>
                    <Button onClick={() => void micGate.request()}>{micGate.problem === "safari_ask" ? "Continue" : "Try again"}</Button>
                  </DialogFooter>
                </>
              );
            })() : null}
          </DialogContent>
        </Dialog>
        <Dialog open={voiceOpen} onOpenChange={closeAwareSetVoiceOpen}>
          <DialogContent variant="call" showCloseButton={false} aria-label={i18n._({ id: "Voice conversation", message: "Voice conversation" })}>
            <VoiceConversation
              stage={<CompanionSpeechContext.Provider value={{ isSpeaking, liveVoiceListening: voiceSession.mode === "listening" }}><VoiceStage conversationId={temporaryNext ? null : draftConversationId ?? null} mode={voiceSession.mode} /></CompanionSpeechContext.Provider>}
              mode={voiceSession.mode}
              amplitude={voiceSession.amplitude}
              muted={voiceSession.muted}
              onToggleMute={voiceSession.onToggleMute}
              onEnd={voiceSession.onEnd}
              onInterrupt={voiceSession.onInterrupt}
              extra={(
                <>
                  <TooltipIconButton asChild tooltip={voiceOpenedByWake ? "Hands-free settings" : "Voice settings"}>
                    <Link to="/settings/ai-media/voices" aria-label={voiceOpenedByWake ? "Hands-free settings" : "Voice settings"}>
                      <VoiceSettingsIcon />
                    </Link>
                  </TooltipIconButton>
                </>
              )}
            />
          </DialogContent>
        </Dialog>
        <h1 className="sr-only">{i18n._({ id: "Chat", message: "Chat" })}</h1>
        {/* CHAT-UI-01 finding 3: `overflow-hidden` keeps this box's own
            height a hard ceiling, not a floor a growing composer or a
            streaming reply could push past - FullLayout.tsx's own
            wrapper around Outlet used to be `min-h-*`, not `h-*`, so any
            overflow here became real extra page height, and the page
            gaining and losing scroll range as content settled read as
            the composer bouncing. The thread viewport (Thread's own
            child) stays the only real scroller on this page.
            `h-full`, not a guessed `h-[calc(100vh-Npx)]`: tokens.css's
            own full-height rule block (keyed on this element's own
            `data-slot`) turns FullLayout.tsx's entire chain above this
            div into a real flex conduit down to the true available
            height, so this just reads it off that chain instead of
            re-deriving the same number a second, guessable way. */}
        <div data-slot="chat-shell" className="flex h-full flex-col overflow-hidden">
          {/* Below lg the column is a sheet, opened from this row. */}
          {chatMissing ? null : companionShells ? (chatColumnBreakpoint.atLeast(960) ? null : <ChatHeaderBar shells onHistory={() => setSheetOpen(true)} onCall={callReady ? openVoiceFromHeader : undefined} />) : barOnPhone ? null : <div className="flex items-center gap-1 border-b border-border pb-2 lg:hidden">
            <Button variant="ghost" size="icon" aria-label={sheetOpen ? "Hide threads" : "Show threads"} aria-expanded={sheetOpen} aria-controls="next-chat-threads" onClick={() => setSheetOpen((open) => !open)}>
              <span aria-hidden>☰</span>
            </Button>
            <ChatHeaderBar phoneRow />
          </div>}
          <div className="relative flex min-h-0 flex-1" data-slot="chat-column-stage">
            {threadSidebar(CHAT_COLUMN_ID)}
            <div
              data-slot="chat-pane"
              className="min-w-0 flex-1"
            >
              {/* RAIL-01: the conversation's own header, spanning the
                  workspace only (never the history column): title and
                  conversation actions on the left and right, and a slot
                  on the right for the agent/task activity toggle. The
                  phone row above carries the same bar below lg. It is
                  the conversation's own surface with no divider, the
                  way Claude's is (owner, 2026-10-06): the controls just
                  sit at the top. While the history column is hidden, its
                  show control sits at this header's left edge, in flow. */}
              {chatMissing ? null : companionShells ? (chatColumnBreakpoint.atLeast(960) ? <ChatHeaderBar shells leading={showColumnButton} onCall={callReady ? openVoiceFromHeader : undefined} /> : null) : <header data-slot="chat-header" className="hidden min-h-13 shrink-0 items-center gap-1 ps-5 pe-40 has-[header]:pe-5 lg:flex">
                {showColumnButton}
                <ChatHeaderBar chatSettings />
              </header>}
          <ChatFindInSession onOpen={(hit) => setSearchOrigin({ conversationId: hit.conversation_id, turnId: hit.turn_id, role: hit.speaker === "user" ? "user" : "assistant", nonce: Date.now() })} />
          {bareMode ? (
            // COORDINATOR, 2026-09-22: "while it is on, it is obvious...
            // a persistent visible marker on the conversation for as
            // long as bare mode is active, not a toast." No dismiss
            // control - the switch itself is the only way off, the same
            // way the wake-word invariants treat a mode that changes
            // behavior.
            <Alert variant="destructive" className="mx-auto mt-3 mb-1 w-full max-w-200" role="status">
              <CompareIcon className="size-4" />
              <AlertTitle>{i18n._({ id: "Bare mode is on", message: "Bare mode is on" })}</AlertTitle>
              <AlertDescription>{i18n._({ id: "Every reply in this conversation is the bare model - no persona, routing, packages, or quality guards.", message: "Every reply in this conversation is the bare model - no persona, routing, packages, or quality guards." })}</AlertDescription>
            </Alert>
          ) : null}
          {/* CHAT-CALM-ERRORS-01d: no engine-state banner. While chat cannot
              answer, the one quiet line under the composer says so
              (ChatComposerNotice), and an owner's or admin's line carries the
              Repairs link this banner used to. */}
          {/* SAFETY-NOTICE-01: crisis resources are no page banner either;
              they sit beside the reply that carried them (the message footer
              and the error slot draw the kit GuardrailNotice). */}
              <ConnectionStateContext.Provider value={{ ...connection, setConnection }}>
                <PageContext.Provider value={projectPage?.context ?? null}>
                <CompanionSpeechContext.Provider value={{ isSpeaking, liveVoiceListening: voiceSession.mode === "listening" }}>
                {openFailed ? (
                  <div data-slot="chat-missing-conversation" role="status" className="flex h-full flex-col">
                    <EmptyState icon="message-circle" text={i18n._({ id: "This chat could not be found.", message: "This chat could not be found." })} actionLabel={i18n._({ id: "Start a new chat", message: "Start a new chat" })} onAction={() => navigate("/chat")} />
                  </div>
                ) : null}
                {chatMissing ? null : embeddedSessionId ? <SessionView key={embeddedSessionId} id={embeddedSessionId} embedded lead={lead} /> : (
                  <WelcomeGreetingContext.Provider value={greeting}>
                  <ChatThread
                    personId={person.id}
                    temporary={temporaryNext}
                    onEditSend={(_messageId, turnId) => setPendingSupersedes(turnId ?? null)}
                    thinkingModeVisible={thinkingModeVisible}
                    canUseIncognito={!isMinor(person) && canHaveTemporaryChatRole(person.role)}
                    onOpenSettings={() => navigate("/settings/assistant/chat")}
                    openingConversationId={openingConversationId}
                    originConversationId={requestedTurnId ? requestedConversationId : searchOrigin?.conversationId}
                    originTurnId={requestedTurnId ?? searchOrigin?.turnId}
                    originMessageRole={requestedTurnId ? originMessageRole : searchOrigin?.role}
                    originNonce={requestedTurnId ? 0 : searchOrigin?.nonce}
                    pageSlots={projectPage?.slots}
                    projectFolderId={projectPage?.folderId}
                    focusKey={`${routeLocation.key}:${openingConversationId ?? ""}:${newChatTick}`}
                  />
                  </WelcomeGreetingContext.Provider>
                )}
                </CompanionSpeechContext.Provider>
                </PageContext.Provider>
              </ConnectionStateContext.Provider>
            </div>
            {isDesktopCanvas ? (
              // Desktop only - the phone/tablet Sheet below covers the
              // same panel under `lg:hidden`, mirroring
              // chatDocumentPane.tsx's own split. Gated on
              // `isDesktopCanvas` too (CANVAS-SHEET-DESKTOP-01, fixes
              // #183), not just the CSS, so the Sheet below never
              // mounts open at the same time this does - and the
              // wrapper's own `hidden lg:block` (below) is the matching
              // CSS-level backstop #183 established for exactly this
              // pairing, kept here too: a code review caught the first
              // cut of this animation dropping it, leaving nothing to
              // hide the panel below `lg` if `isDesktopCanvas` (a JS
              // `matchMedia` read) were ever momentarily stale relative
              // to the real viewport during a resize.
              //
              // Jesse's own standing rule (2026-09-27): this used to be
              // a bare `{openArtifactId !== null ? <div/> : null}` mount
              // - no transition at all, an instant snap open and closed.
              // Always mounted here instead (while on desktop), width
              // animated between `w-0` and its open width the same way
              // this file's own rail already animates its collapse
              // (`transition-[width] duration-300 ease-out
              // motion-reduce:transition-none` - bumped from the
              // original 200ms/linear together with the rail, Jesse
              // found both too fast to read as a real slide,
              // 2026-09-27) - `overflow-hidden` clips the sliding
              // content on the way in and out.
              // `lastCanvasArtifactId` (declared above, next to
              // `openArtifactId`) keeps rendering the panel's own last
              // real content through the CLOSING transition, since
              // React would otherwise unmount `ArtifactCanvasPanel` the
              // instant `openArtifactId` clears, before the width
              // transition ever gets to play. A code review caught the
              // first cut never clearing it back to null once that
              // transition actually finishes - `ArtifactCanvasPanel`
              // (and its own `useQuery` for the artifact) would have
              // stayed mounted for the rest of the session after the
              // FIRST artifact ever opened, not just through one closing
              // animation. `onTransitionEnd` (the rail's own collapse
              // animation above uses the identical pattern) is the real
              // "the animation is actually done now" signal - only
              // clearing when it fires for THIS element's own `width`
              // property while closed (not `openArtifactId !== null`,
              // which would also fire and immediately unmount on OPEN).
              <div
                data-slot="desktop-canvas-wrapper"
                className={cn(
                  // eslint-disable-next-line shadcn/no-arbitrary-values -- transition-[width] is the only way to animate this panel's own dynamic width, the same rule the rail's own collapse animation above is already exempted for
                  "hidden shrink-0 overflow-hidden transition-[width] duration-(--motion-slide-in) ease-(--motion-ease-slide) motion-reduce:transition-none lg:block",
                  openArtifactId !== null ? "w-full max-w-xl" : imageEditor.props !== null ? "w-full max-w-3xl" : "w-0",
                )}
                onTransitionEnd={(e) => {
                  if (e.target === e.currentTarget && e.propertyName === "width" && openArtifactId === null && imageEditor.props === null) { setLastCanvasArtifactId(null); setLastImageEditorProps(null); }
                }}
              >
                {lastImageEditorProps !== null ? <ImageEditor {...lastImageEditorProps} variant="pane" /> : lastCanvasArtifactId !== null ? artifactCanvas : null}
              </div>
            ) : null}
            {compareTarget !== null ? (
              <div className="ms-4 hidden w-full max-w-3xl shrink-0 overflow-y-auto lg:block">
                {compareCanvasElement}
              </div>
            ) : null}
          </div>
        </div>
        <Sheet open={sheetOpen} onOpenChange={setSheetOpen}>
          <SheetContent {...chatColumnSheetFor(chatColumnBreakpoint.width)}>
            {/* eslint-disable-next-line shadcn/no-restyle -- sr-only hides the header visually while keeping it accessible */}
            <SheetHeader className="sr-only">
              <SheetTitle>{i18n._({ id: "Conversations", message: "Conversations" })}</SheetTitle>
              <SheetDescription>{i18n._({ id: "Past conversations", message: "Past conversations" })}</SheetDescription>
            </SheetHeader>
            {/* CHAT-16: not `standalone`: that column is hidden below lg, which left this phone drawer blank. The drawer brings its own provider. */}
            <SidebarProvider contained keyboardShortcut={false}>{threadSidebar("next-chat-threads", true)}</SidebarProvider>
          </SheetContent>
        </Sheet>
        {/* CANVAS-SHEET-DESKTOP-01 (fixes #183): `open` is gated on
            `!isDesktopCanvas` too, not just `openArtifactId !== null` -
            otherwise this Sheet mounts and opens at desktop width as
            well as the plain div above, and its always-on-when-open
            `SheetOverlay` dims the page while Radix's outside-click
            check (computed against this Sheet's own CSS-hidden,
            zero-footprint content) fires on every click, including one
            inside the real desktop canvas next to it. */}
        <Sheet open={!isDesktopCanvas && openArtifactId !== null && coordinatedSheets.open !== "companion"} onOpenChange={(next) => { if (next && !isDesktopCanvas) coordinatedSheets.show("artifact"); else if (!next) closeArtifact(); }}>
          {/* eslint-disable-next-line shadcn/no-restyle, shadcn/no-arbitrary-values -- max-height and scroll are intentional for the mobile artifact sheet; max-h-[85vh] has no scale-token equivalent since Sheet has no max-height prop of its own (commons/ui/docs/dashboard-upstream.md) */}
          <SheetContent side="bottom" className="max-h-[85vh] overflow-y-auto lg:hidden">
            {/* eslint-disable-next-line shadcn/no-restyle -- sr-only hides the header visually while keeping it accessible */}
            <SheetHeader className="sr-only">
              <SheetTitle>{i18n._({ id: "Document", message: "Document" })}</SheetTitle>
              <SheetDescription>{i18n._({ id: "The document from this reply", message: "The document from this reply" })}</SheetDescription>
            </SheetHeader>
            {!isDesktopCanvas && openArtifactId !== null ? artifactCanvas : null}
          </SheetContent>
        </Sheet>
        {!isDesktopCanvas && imageEditor.props !== null ? <ImageEditor {...imageEditor.props} variant="screen" /> : null}
        <Sheet open={compareTarget !== null} onOpenChange={(next) => { if (!next) closeCompare(); }}>
          {/* eslint-disable-next-line shadcn/no-restyle, shadcn/no-arbitrary-values -- max-height and scroll are intentional for the mobile compare sheet; max-h-[85vh] has no scale-token equivalent since Sheet has no max-height prop of its own (commons/ui/docs/dashboard-upstream.md) */}
          <SheetContent side="bottom" className="max-h-[85vh] overflow-y-auto lg:hidden">
            {/* eslint-disable-next-line shadcn/no-restyle -- sr-only hides the header visually while keeping it accessible */}
            <SheetHeader className="sr-only">
              <SheetTitle>{i18n._({ id: "Compare with the bare model", message: "Compare with the bare model" })}</SheetTitle>
              <SheetDescription>{i18n._({ id: "Our reply beside the same model with no routing, packages, persona or guards", message: "Our reply beside the same model with no routing, packages, persona or guards" })}</SheetDescription>
            </SheetHeader>
            {compareCanvasElement}
          </SheetContent>
        </Sheet>
      </ChatColumnControlContext.Provider>
      </DictationLevelMeterProvider>
      </WakeWordPersonContext.Provider>
      </VoiceSessionProvider>
      </PhotoUploadsContext.Provider>
      </AudioUploadsContext.Provider>
      </ImageEditContext.Provider>
      </PackageScopeContext.Provider>
      </DraftConversationContext.Provider>
      </RetryWithCurrentCompanionSetterContext.Provider>
      </TemporaryChatContext.Provider>
      </BareModeContext.Provider>
      </ThinkingModeCapabilityContext.Provider>
      </ThinkingModeContext.Provider>
      </DetailsOpenContext.Provider>
      </SourcesOpenContext.Provider>
      </CompareOpenContext.Provider>
      </ChatActorContext.Provider>
      </ChatAgeBandContext.Provider>
      </AdminContext.Provider>
      </ConfirmAskAnswerProvider>
      </ReloadMainThreadProvider>
      </ArtifactOpenContext.Provider>
      </ChatComposerNoticeContext.Provider>
      </ChatAvailabilityContext.Provider>
    </AssistantRuntimeProvider>
  );
}
