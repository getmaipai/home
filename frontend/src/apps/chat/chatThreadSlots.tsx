import { BackgroundInbox } from "@maipai/ui/src/elements/background-inbox";
import { OutHoldContext } from "@/shell/composer/useOutHold";
import { useJumpBand } from "@/apps/chat/threadJumpBand";
import { i18n } from "@lingui/core";
// The chat thread's slot components (more-menu items, composer extras,
// thinking indicator, welcome, reasoning group, sources and message footer),
// moved verbatim out of ChatPage.tsx (SHARED-THREAD-01). ChatThread.tsx
// hands them to the kit Thread.
import { ChatWorkspaceQueue } from "@/shell/ChatWorkspaceQueue";
import { GuidedSessionChip } from "@/apps/chat/guidedSessionChip";
import { useMakingAvailability } from "@/apps/chat/useMakingAvailability";
import { useReplyFeedbackForm } from "@/apps/chat/chatFeedbackDialog";
import { NewProjects } from "@/apps/code/newStart";
import { FeedbackDialog } from "@maipai/ui/src/elements/feedback-dialog";
import { MemoryChips } from "@maipai/ui/src/elements/memory-chips";
import { memoryChipsAllowed, useReplyMemoryChips } from "@/apps/chat/chatMemoryChips";
import { usedMemorySources, useReplyMemoryUsed } from "@/apps/chat/chatMemoryUsed";
import { ChatActorContext, rememberMessage } from "@/apps/chat/chatMemoryActions";
import { RetryWithCurrentCompanionSetterContext } from "@/apps/chat/chatThreadContexts";
import { createContext, useContext, useEffect, useRef, useState, useSyncExternalStore, type PropsWithChildren } from "react";
import { ASK_MODE, pickedComposerMode, subscribeComposerMode } from "@/apps/chat/chatComposerHint";
import { GuardrailNotice } from "@maipai/ui/src/elements/guardrail-notice";
import type { CrisisSupport } from "@maipai/home-backend/src/wire";
import { ActionBarMorePrimitive, ComposerPrimitive, useAui, useAuiState, type ThreadAssistantMessagePart, type ThreadMessage } from "@assistant-ui/react";
import { type ThreadGroupPart } from "@maipai/ui/src/elements/thread.aui";
// APPROVE-CARD-02: confirmation is rendered by the named approval-card
// binding; the lifted context below lets it send an answer as a new turn.
import { useReasoningOpen } from "@/apps/chat/useReasoningOpen";
import { ReasoningRoot, ReasoningTrigger, ReasoningContent, ReasoningText } from "@maipai/ui/src/elements/reasoning.aui";
import { useThinkingWord } from "@/apps/chat/useThinkingWord";
import { DONE_THINKING_ANNOUNCEMENT, STATIC_THINKING_WORD } from "@/apps/chat/thinkingWords";
import { Sources as SourcesCard } from "@maipai/ui/src/elements/sources";
import { TypingIndicator } from "@maipai/ui/src/elements/typing-indicator";
import { RunningLine } from "@maipai/ui/src/elements/running-line";
import { thoughtProcessLabel } from "@maipai/ui/src/elements/reasoning";
import { pickThinkingIcon } from "@/apps/chat/thinkingTopic";
import { EmptyState, EmptyStateGreeting, EmptyStateSuggestion, EmptyStateSuggestions } from "@maipai/ui/src/elements/empty-state";
import { QuickConfirm } from "@maipai/ui/src/elements/quick-confirm";
import { quickReplyQuestion } from "@/apps/chat/chatQuickReply";
import { suggestionsFor } from "@/shell/composer/modeSuggestions";
import { GenerationLoader } from "@maipai/ui/src/elements/loading-state";
import { MessageTiming, type TimingStat } from "@maipai/ui/src/elements/message-timing";
import { QueuedChips } from "@/shell/QueuedChips";
import { historyLoaded, noteQueueExtras, stopRunningReply, syncStoredQueue, takeReloadedQueue } from "@/apps/chat/chatQueueStore";
import { StoppedRun } from "@maipai/ui/src/elements/stopped-run";
import { ContextDisplay } from "@maipai/ui/src/elements/context-display";
import { TaskCard } from "@maipai/ui/src/elements/task-card";
// The Elements' own smaller `Button` (not the dashboard `Button` this
// file otherwise uses), because this one renders as a sibling of Copy/
// Reload/etc INSIDE the assistant-ui action bar itself (matching what
// TooltipIconButton, thread.aui.tsx's own action-bar button, wraps) -
// the dashboard Button belongs to the surrounding page chrome, not this
// row.
import { Button as ElementsButton } from "@maipai/ui/src/elements/ui/button";
import { Button as KitButton } from "@maipai/ui/src/ui/button";
import { Badge } from "@maipai/ui/src/dashboard/components/ui/badge";
import { getIcon } from "@maipai/ui/src/icons";
import { useFeedbackFormStore } from "@/apps/chat/chatActionBar";
import { api, type StatusAppsResponse, type TurnErrorDetail, type TurnStats } from "@/lib/api";
import { CONTEXT_SEGMENT_KEYS, type ContextSegmentKey } from "@maipai/home-backend/src/wire";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@maipai/ui/src/ui/tooltip";
import { StatusIndicator } from "@maipai/ui/src/ui/status";
import { useStatusApps } from "@/shell/useStatusApps";
import { appStatusToSidebar } from "@/shell/statusApps";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { picturesApi } from "@/lib/picturesApi";
import { videosApi } from "@/lib/videosApi";
import { ReloadMainThreadContext } from "@/apps/chat/chatThreadContexts";
import { Link } from "react-router-dom";
import { sourcesFromMessage } from "@/apps/chat/chatSources";
import { messageText } from "@/apps/chat/chatMessageText";
import { useStoppedRun } from "@/apps/chat/chatStoppedRun";
import { BranchInNewChatMenuItem } from "@/apps/chat/branchInNewChatMenuItem";
import { TooltipIconButton } from "@maipai/ui/src/elements/tooltip-icon-button";
import { useReplyToMessage } from "@/apps/chat/replyToMessage";
import { shareReplyAudio } from "@/apps/chat/shareReplyAudio";
import { StatusCard } from "@maipai/ui/src/elements/status-card";
import { useChatActivity } from "@/apps/chat/chatActivity";
import { useTurnActivity } from "@/apps/chat/chatTurnActivity";
import { ComposerVoiceControls } from "@/apps/chat/composerVoiceControls";
import { AdminContext, ChatAgeBandContext, ChatViewerOwnershipContext, ChatComposerNoticeContext, CompareOpenContext, SourcesOpenContext, DetailsOpenContext, ThinkingModeContext, ThinkingModeCapabilityContext, BareModeContext, TemporaryChatContext, WakeWordPersonContext } from "@/apps/chat/chatThreadContexts";
import { setSkillPick, useSkillPick } from "@/apps/chat/skillPick";
import { ANSWER_STYLE_LINES, ANSWER_STYLE_WORDS, answerStyleOf } from "@/apps/chat/answerStyleLabel";
import { MODE_CHOICES, type ModeChoiceId } from "@/apps/chat/composerModeLines";
import { AnswerStyleSelect } from "@maipai/ui/src/elements/answer-style-select";
import { ChatAvailabilityContext, useEngineDownReason } from "@/apps/chat/useChatAvailability";
import { TurnErrorDetails, hasErrorFacts } from "@/shell/pages/TurnErrorDetails";
import { formatNumber, formatUnit } from "@/lib/format";
import { isChildBand, isMinor } from "@/lib/audience";
import { ToolGroup, type GroupedTool } from "@maipai/ui/src/elements/tool-group";
import type { TimelineCall } from "@/apps/chat/chatToolUis";

const TOOL_NAMES: Record<string, string> = { websearch: "Search", weather: "Weather", "almanac-date": "Date and calendar", sources: "Sources", browser: "Web page", write_document: "Document", picture: "Picture", picture_progress: "Picture", generate_music: "Music", music: "Music", research_plan: "Research plan", assistant: "Assistant", code: "Code" };
const FAILURE_NEXT_STEP: Record<string, string> = {
  "timed out": "It took too long. Try the request again.", timeout: "It took too long. Try the request again.",
  down: "The tool is unavailable right now. Try again later.", unavailable: "The tool is unavailable right now. Try again later.",
  "found nothing": "No results were found. Try changing the request.",
};
function failureNextStep(kind?: string): string { return kind ? FAILURE_NEXT_STEP[kind.toLowerCase()] ?? "The tool could not complete this request. Try again." : "The tool could not complete this request. Try again."; }
export function toolsUsedLineItems(calls: readonly TimelineCall[]): GroupedTool[] {
  return calls.filter((call) => call.packageId !== "research_plan").map((call) => ({
    id: call.callId,
    name: call.label?.trim() || TOOL_NAMES[call.packageId] || "Assistant tool",
    target: "",
    state: call.state === "error" ? "failed" : call.state === "ok" ? "done" : "running",
    ...(call.state === "error" ? { error: failureNextStep(call.failureKind) } : {}),
  }));
}

// ADMIN-COMPARE-01: no icon in the kit's own registry reads as "compare"
// specifically - grid-2x2 (a two-pane split) is the closest already-
// registered fit, chosen over adding a new one to keep this item to the
// one kit tag it already needed for the action bars themselves.
export const CompareIcon = getIcon("grid-2x2");
export const DetailsIcon = getIcon("gauge");
const QueueSendIcon = getIcon("arrow-up");

export function ComposerExtraControls() {
  const engineDown = useEngineDownReason();
  const outHold = useContext(OutHoldContext);
  const isRunning = useAuiState((s) => s.thread.isRunning && s.thread.voice === undefined && s.thread.capabilities.queue);
  const writtenTurnBusy = useAuiState((s) => s.thread.isRunning || s.composer.queue.length > 0);
  return (
    <>
      <ComposerVoiceControls disabled={writtenTurnBusy} engineDown={engineDown} />
      {isRunning ? (
        <ComposerPrimitive.Send asChild>
          <ElementsButton type="button" size="icon" className="size-7 rounded-full" aria-label={i18n._({ id: "Queue message", message: "Queue message" })} title={i18n._({ id: "Queue message", message: "Queue message" })} disabled={engineDown !== undefined || outHold !== undefined}>
            <QueueSendIcon className="size-4" />
          </ElementsButton>
        </ComposerPrimitive.Send>
      ) : null}
    </>
  );
}

/** The notice's dot colour from the same state the rail's Chat icon reads
 * (the status board's Chat app, via appStatusToSidebar). A notice only shows
 * while chat cannot answer, so no reading yet is amber. */
function chatNoticeLevel(apps: StatusAppsResponse | undefined): "amber" | "red" {
  const chat = Array.isArray(apps) ? apps.find((app) => app.name.toLocaleLowerCase() === "chat") : undefined;
  return (chat ? appStatusToSidebar(chat.state) : null) ?? "amber";
}

/** CHAT-CALM-ERRORS-01d (design sections 2 and 7): the kit Thread's
 * ComposerNotice slot, the one place chat says it cannot answer right now.
 * The kit draws the muted frame; this fills it with the band's line from the
 * health row and, for an owner or admin, the Repairs link. Nothing while chat
 * is ready. */
/** TIER-LEASE-04: calls `onEngage` when the composer's text or attachments change (a key pressed, a file added); the caller throttles. */
export function ComposerEngage({ onEngage }: { onEngage: () => void }) {
  const text = useAuiState((s) => s.composer.text);
  const attachments = useAuiState((s) => s.composer.attachments.length);
  const first = useRef(true);
  useEffect(() => {
    if (first.current) { first.current = false; return; }
    onEngage();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [text, attachments]);
  return null;
}

export function ChatComposerNotice() {
  const notice = useContext(ChatComposerNoticeContext);
  const apps = useStatusApps().data;
  const skillPick = useSkillPick();
  // The skill picked for the next message, with its own way to take it off.
  const picked = skillPick ? <KitButton variant="quiet-link" size="xs" data-slot="picked-skill" aria-label={i18n._({ id: "Remove skill {name}", message: "Remove skill {name}", values: { name: skillPick.name } })} onClick={() => setSkillPick(null)}>{i18n._({ id: "Skill: {name}", message: "Skill: {name}", values: { name: skillPick.name } })} ×</KitButton> : null;
  if (!notice) return picked;
  const level = notice.level ?? chatNoticeLevel(apps);
  return (
    <>
    {/* CHAT-NOTICE-LED-01 (owner, 2026-10-06): ChatGPT's quiet status line, a small
        LED dot then one sentence in the normal foreground. The dot is the
        kit's StatusIndicator (degraded or offline, no ping), the same dot as the
        header status pill, on the kit's attention and destructive tokens,
        chosen by the status-board state the rail's Chat icon reads; every notice, for
        every age band, goes through this one presentation. */}
    <span data-chat-notice data-level={level} role="status" aria-live="polite" title={notice.more ?? notice.text}>
      <StatusIndicator data-slot="chat-notice-dot" status={level === "red" ? "offline" : "degraded"} ping={false} inline />
      {" "}
      <span data-chat-notice-text>{notice.text}</span>
      {notice.repairsLink ? (
        <>
          {" "}
          <KitButton variant="quiet-link" size="xs" asChild>
            <Link to="/repairs">{notice.repairsLink}</Link>
          </KitButton>
        </>
      ) : null}
      {notice.actionLabel && notice.onAction ? <><span> </span><KitButton variant="quiet-link" size="xs" onClick={notice.onAction}>{notice.actionLabel}</KitButton></> : null}
      {notice.onEngage ? <ComposerEngage onEngage={notice.onEngage} /> : null}
      {notice.actions?.map((action) => <span key={action.label}><span> </span><KitButton variant="quiet-link" size="xs" onClick={action.onAction}>{action.label}</KitButton></span>)}
    </span>
    {picked ? <> {picked}</> : null}
    </>
  );
}

/** The one queued-message chips component, at the ComposerQueue footer slot.
 * Removing a queued message places its text back into the kit composer,
 * where the person can edit and resend it. Queue state lives in the
 * assistant-ui runtime; CHAT-QUEUE-02 keeps its words for a reload (chatQueueStore). */
function ChatQueueRow() {
  const aui = useAui();
  const queue = useAuiState((s) => s.composer.queue);
  const isRunning = useAuiState((s) => s.thread.isRunning);
  const conversationId = useQueuePersistence();
  if (queue.length === 0) return null;
  const takeBack = (id: string) => {
    const item = queue.find((candidate) => candidate.id === id);
    if (!item) return;
    aui.composer.queueItem({ id }).remove();
    aui.composer.setText(item.prompt);
  };
  // Send now: the chosen message goes to the front, then the hub stops the running reply (what arrived stays in the thread).
  const sendNow = (id: string) => {
    const front = queue[0];
    if (front && front.id !== id) aui.composer.queueItem({ id }).move({ insertBefore: front.id });
    stopRunningReply(conversationId!);
  };
  return <QueuedChips queued={queue.map((item) => ({ id: item.id, text: item.prompt }))} onCancel={takeBack} onSendNow={isRunning && conversationId ? sendNow : undefined} onEdit={(item) => takeBack(item.id)} />;
}

/** Keeps this chat's waiting messages across a reload and sends the ones a reload left, once the history is on screen. */
function useQueuePersistence(): string | undefined {
  const aui = useAui();
  const person = useContext(WakeWordPersonContext)?.id;
  const temporary = useContext(TemporaryChatContext).on;
  const conversationId = useAuiState((s) => s.threadListItem.remoteId);
  const queue = useAuiState((s) => s.composer.queue);
  const ready = useAuiState((s) => !s.thread.isLoading && s.thread.capabilities.queue && s.thread.voice === undefined);
  const attached = useAuiState((s) => s.composer.attachments.length > 0 || s.composer.quote !== undefined);
  const lastMessageId = useAuiState((s) => s.thread.messages.at(-1)?.id);
  const skipped = useRef(new Set<string>());
  useEffect(() => { if (attached) noteQueueExtras(); }, [attached]);
  useEffect(() => {
    if (!person || temporary || !conversationId || !ready || !historyLoaded(conversationId)) return;
    for (const text of takeReloadedQueue(conversationId, person)) aui.thread().append({ role: "user", content: [{ type: "text", text }] });
  }, [aui, person, temporary, conversationId, ready, lastMessageId]);
  useEffect(() => {
    if (person && !temporary && conversationId) syncStoredQueue(conversationId, person, queue, skipped.current);
  }, [person, temporary, conversationId, queue]);
  // A message that went straight out consumed the file or quote itself, so the next queued one is plain again.
  useEffect(() => { noteQueueExtras(false); }, [lastMessageId]);
  return conversationId;
}

/** The ComposerQueue footer slot holds activity Elements and queued messages. */
export function ChatMessageQueue() {
  const jumpBand = useJumpBand();
  const { pick: found, backgroundRuns: allRuns, busy, act, dismiss, problem } = useChatActivity();
  const backgroundRuns = allRuns.filter((run) => !run.id.startsWith("code:"));
  // Decision 19 and 23: a coding session's state lives in the sidebar row and its own thread, and its approvals are answered in the thread; no card for it here.
  const pick = found?.row.id.startsWith("code:") ? undefined : found;
  const row = pick?.row;
  const labelOf = (key: string) => key === "stop" ? "Stop" : key === "approve" ? "Approve" : key === "deny" ? "Deny" : "Open";
  const actions = row ? [
    ...row.actions.map((key) => (
      <KitButton
        key={key}
        type="button"
        variant={key === "approve" ? "default" : "outline"}
        disabled={busy && key !== "open"}
        aria-label={`${labelOf(key)} ${row.title}`}
        onClick={() => act(key)}
      >
        {labelOf(key)}
      </KitButton>
    )),
    ...(pick.kind === "done" || pick.kind === "failed"
      ? [<KitButton key="dismiss" type="button" variant="ghost" onClick={dismiss}>{i18n._({ id: "Dismiss", message: "Dismiss" })}</KitButton>]
      : []),
  ] : [];
  const result = pick && row
    ? [row.detail, pick.more > 0 ? `and ${pick.more} more` : undefined].filter(Boolean).join(" · ")
    : undefined;
  const state = pick?.kind === "waiting"
    ? "waiting"
    : pick?.kind === "running"
      ? "working"
      : pick?.kind === "failed"
        ? "failed"
        : pick?.kind === "done" && row?.status === "Stopped"
          ? "cancelled"
          : pick?.kind === "done"
            ? "done"
            : undefined;
  return (
    <>
      {jumpBand}
      {problem ? <StatusCard kind="problem" title={i18n._({ id: "That did not work", message: "That did not work" })} line={problem} /> : null}
      {pick && row && state ? (
        <TaskCard
          role="status"
          aria-live="polite"
          label={row.title}
          state={state}
          meta={row.status || undefined}
          calm
          size="comfortable"
          actions={actions.length > 0 ? actions : undefined}
          result={result || undefined}
        />
      ) : null}
      {backgroundRuns.length > 0 ? <BackgroundInbox runs={backgroundRuns} calm size="comfortable" /> : null}
      <GuidedSessionChip />
      <ChatWorkspaceQueue />
      {/* A model download is shown once, by the shell install strip at the bottom of the page, never here. */}
      <ChatQueueRow />
    </>
  );
}

const ALWAYS_THINKS_REASON = "This model thinks before every reply, so there is no Instant switch.";

/** The composer's one answer-style control (owner design, 2026-11-01): icon-only when closed, icon + word + one plain line per choice when open.
 * Instant and Thinking are the conversation's mode (Thinking stays for the rest of the chat); Max is one message only and asks first. */
export function ComposerTrailingWithThinkingMode({ extras = true }: { extras?: boolean } = {}) {
  const { mode, setMode } = useContext(ThinkingModeContext);
  const capability = useContext(ThinkingModeCapabilityContext);
  const adult = useContext(ChatAgeBandContext) === "adult";
  const pickedMode = useSyncExternalStore(subscribeComposerMode, pickedComposerMode);
  const icons = { instant: getIcon("zap"), thinking: getIcon("brain") } as const;
  const choices = (!adult ? [] : MODE_CHOICES.filter((choice) => (choice.id === "instant" ? capability === "switchable" : capability !== "none"))).map((choice) => ({
    id: choice.id, label: choice.word, description: choice.line, icon: icons[choice.id], on: choice.id !== "instant",
  }));
  const current: ModeChoiceId = mode;
  // INSTANT-01: a model that reasons on every turn has no Instant, so with nothing else to choose the control is a plain "Thinking" chip.
  const onlyThinking = adult && capability === "always";
  // ONE-COMPOSER-2026-11-13: the answer style is the Quality chip of plain chat. In Picture, Video or Song the Quality chip is that mode's own tiers (the kit draws it).
  if (pickedMode !== ASK_MODE) return extras ? <ComposerExtraControls /> : null;
  return (
    <>
      {onlyThinking ? (
        <TooltipProvider>
          <Tooltip>
            <TooltipTrigger asChild>
              <Badge variant="outline" aria-description={ALWAYS_THINKS_REASON}>{i18n._({ id: "Thinking", message: "Thinking" })}</Badge>
            </TooltipTrigger>
            <TooltipContent side="top">{ALWAYS_THINKS_REASON}</TooltipContent>
          </Tooltip>
        </TooltipProvider>
      ) : null}
      {!onlyThinking && choices.length > 0 ? (
        <AnswerStyleSelect align="end"
          choices={choices}
          value={current}
          onValueChange={(value) => {
            setMode(value === "thinking" ? "thinking" : "instant");
          }}
        />
      ) : null}
      {extras ? <ComposerExtraControls /> : null}
    </>
  );
}
/** slice 5(e): the "..." menu's second entry (Details, the stats reveal -
 * slice 5(d), landed 2026-09-22) - COORDINATOR named both for this same
 * menu so it's touched once. Admin-only on both sides: hidden here for
 * anyone else, and POST /api/turn/bare itself 403s regardless, so this
 * is convenience, not the real gate. */
export function CompareWithBareModelMenuItem() {
  const isAdmin = useContext(AdminContext);
  const engineDown = useEngineDownReason();
  const openCompare = useContext(CompareOpenContext);
  const turnId = useAuiState((s) => s.message.metadata?.custom?.turnId as string | undefined);
  const conversationId = useAuiState((s) => s.message.metadata?.custom?.conversationId as string | undefined);
  const text = useAuiState((s) => messageText(s.message));
  if (!isAdmin) return null;
  return (
    <ActionBarMorePrimitive.Item
      // eslint-disable-next-line shadcn/no-unknown-classes -- aui-action-bar-more-item is a kit ActionBarMorePrimitive class, not a Tailwind utility
      className="aui-action-bar-more-item hover:bg-accent hover:text-accent-foreground focus:bg-accent focus:text-accent-foreground flex cursor-pointer items-center gap-2 rounded-lg px-2.5 py-1.5 text-sm outline-none select-none disabled:pointer-events-none disabled:opacity-50"
      disabled={!turnId || !conversationId || engineDown !== undefined}
      onSelect={(e) => {
        e.preventDefault();
        if (!turnId || !conversationId) return;
        openCompare({ turnId, conversationId, ourText: text });
      }}
    >
      <CompareIcon className="size-4" />
      {!turnId || !conversationId ? "Compare (available once saved)" : engineDown !== undefined ? `Compare with the bare model. ${engineDown}` : "Compare with the bare model"}
    </ActionBarMorePrimitive.Item>
  );
}

/** Slice 5(d): the "..." menu's own Details entry - no admin gate on
 * this ONE (unlike Compare above): `TurnStats` (timing, token counts)
 * isn't sensitive the way "compare against the bare model" is, and
 * every household member already sees the reply itself. The reveal's
 * context display uses the window saved on this turn's own stats. */
export function MessageDetailsMenuItem() {
  const { toggle } = useContext(DetailsOpenContext);
  const turnId = useAuiState((s) => s.message.metadata?.custom?.turnId as string | undefined);
  const stats = useAuiState((s) => s.message.metadata?.custom?.stats as TurnStats | undefined);
  if (!stats) return null;
  return (
    <ActionBarMorePrimitive.Item
      // eslint-disable-next-line shadcn/no-unknown-classes -- aui-action-bar-more-item is a kit ActionBarMorePrimitive class, not a Tailwind utility
      className="aui-action-bar-more-item hover:bg-accent hover:text-accent-foreground focus:bg-accent focus:text-accent-foreground flex cursor-pointer items-center gap-2 rounded-lg px-2.5 py-1.5 text-sm outline-none select-none disabled:pointer-events-none disabled:opacity-50"
      disabled={!turnId}
      onSelect={(e) => {
        e.preventDefault();
        if (!turnId) return;
        toggle(turnId);
      }}
    >
      <DetailsIcon className="size-4" />
      {i18n._({ id: "Details", message: "Details" })}</ActionBarMorePrimitive.Item>
  );
}

/** ADMIN-COMPARE-01 (b): the conversation-wide sibling to
 * CompareWithBareModelMenuItem above, same menu, same concept family
 * (COORDINATOR, 2026-09-22). Admin-only for the identical reason - the
 * backend 403s a non-admin's `bare: true` request regardless, this is
 * convenience. Unlike Compare above, this one doesn't need a
 * per-message turnId: it toggles a conversation-wide switch, so it
 * renders (and reads the same on-state) on every assistant message's
 * own menu. */
export function BareModeSwitchMenuItem() {
  const isAdmin = useContext(AdminContext);
  const { on, toggle } = useContext(BareModeContext);
  if (!isAdmin) return null;
  return (
    <ActionBarMorePrimitive.Item
      // eslint-disable-next-line shadcn/no-unknown-classes -- aui-action-bar-more-item is a kit ActionBarMorePrimitive class, not a Tailwind utility
      className="aui-action-bar-more-item hover:bg-accent hover:text-accent-foreground focus:bg-accent focus:text-accent-foreground flex cursor-pointer items-center gap-2 rounded-lg px-2.5 py-1.5 text-sm outline-none select-none"
      onSelect={(e) => {
        e.preventDefault();
        toggle();
      }}
    >
      <CompareIcon className="size-4" />
      {on ? "Turn off bare mode for this conversation" : "Turn on bare mode for this conversation"}
    </ActionBarMorePrimitive.Item>
  );
}

const RememberIcon = getIcon("brain");
const TraceIcon = getIcon("activity");

/** DOCS-GAP-07: "Turn trace" in a reply's More menu opens `/trace/:turnId`,
 * the step-by-step timing page. Owners and admins only (AdminContext), and
 * never in Incognito, which keeps no trace. The page is a plain link, so it
 * also opens in a new tab. */
export function TurnTraceMenuItem() {
  const isAdmin = useContext(AdminContext);
  const temporary = useContext(TemporaryChatContext).on;
  const turnId = useAuiState((s) => s.message.metadata?.custom?.turnId as string | undefined);
  if (!isAdmin || temporary || !turnId) return null;
  return (
    <ActionBarMorePrimitive.Item
      asChild
      // eslint-disable-next-line shadcn/no-unknown-classes -- aui-action-bar-more-item is a kit ActionBarMorePrimitive class, not a Tailwind utility
      className="aui-action-bar-more-item hover:bg-accent hover:text-accent-foreground focus:bg-accent focus:text-accent-foreground flex cursor-pointer items-center gap-2 rounded-lg px-2.5 py-1.5 text-sm outline-none select-none"
    >
      <Link to={`/trace/${encodeURIComponent(turnId)}`}>
        <TraceIcon className="size-4" />
        {i18n._({ id: "Turn trace", message: "Turn trace" })}</Link>
    </ActionBarMorePrimitive.Item>
  );
}

/** ELEMENTS-ADOPT-02: "Remember this" in a reply's More menu saves the
 * reply as one of the person's own memories, filed under this turn so the
 * reply's memory chips show it. Adults and teens only; never in
 * Incognito (it never remembers), never before the reply is saved. */
export function RememberThisMenuItem() {
  const band = useContext(ChatAgeBandContext);
  const temporary = useContext(TemporaryChatContext).on;
  const actorId = useContext(ChatActorContext);
  const turnId = useAuiState((s) => s.message.metadata?.custom?.turnId as string | undefined);
  const conversationId = useAuiState((s) => s.message.metadata?.custom?.conversationId as string | undefined);
  const text = useAuiState((s) => messageText(s.message));
  // "Remembered" only after this item saved the reply: a fact the judge took
  // from the same reply does not stop the person saving the reply itself.
  const [state, setState] = useState<"idle" | "saving" | "saved" | "error">("idle");
  const saved = state === "saved";
  if (!memoryChipsAllowed(band, temporary) || !actorId || !turnId || !conversationId || !text.trim()) return null;
  return (
    <ActionBarMorePrimitive.Item
      // eslint-disable-next-line shadcn/no-unknown-classes -- aui-action-bar-more-item is a kit ActionBarMorePrimitive class, not a Tailwind utility
      className="aui-action-bar-more-item hover:bg-accent hover:text-accent-foreground focus:bg-accent focus:text-accent-foreground flex cursor-pointer items-center gap-2 rounded-lg px-2.5 py-1.5 text-sm outline-none select-none disabled:pointer-events-none disabled:opacity-50"
      disabled={saved || state === "saving"}
      onSelect={(e) => {
        e.preventDefault();
        if (saved) return;
        setState("saving");
        rememberMessage({ text, turnId, conversationId, actorId })
          .then(() => setState("saved"))
          .catch(() => setState("error"));
      }}
    >
      <RememberIcon className="size-4" />
      {saved ? "Remembered" : state === "error" ? "Couldn't remember - try again" : "Remember this"}
    </ActionBarMorePrimitive.Item>
  );
}

/** IMGGEN-UI-01: "Make a variation" in the More menu of a reply that started a picture: another picture from the same
 * words with a new seed, added to the same card. Shown only once nothing is being made on that card. */
const VariationIcon = getIcon("refresh-cw");
export function MakeVariationMenuItem() {
  const queryClient = useQueryClient();
  const pictureId = useAuiState((s) => {
    const part = s.message.content.find((p) => p.type === "tool-call" && p.toolName === "picture");
    return part && part.type === "tool-call" ? (part.result as { id?: string } | undefined)?.id : undefined;
  });
  const card = useQuery({ queryKey: ["picture", pictureId], queryFn: () => picturesApi.card(pictureId!), enabled: pictureId !== undefined, staleTime: 5_000 });
  const [busy, setBusy] = useState(false);
  // ENGINE-STATUS-MEDIA-01: greyed out with the reason while the picture engine cannot take work.
  const making = useMakingAvailability("image");
  if (!pictureId || !card.data || "locked" in card.data || !card.data.can_vary) return null;
  return (
    <ActionBarMorePrimitive.Item
      // eslint-disable-next-line shadcn/no-unknown-classes -- aui-action-bar-more-item is a kit ActionBarMorePrimitive class, not a Tailwind utility
      className="aui-action-bar-more-item hover:bg-accent hover:text-accent-foreground focus:bg-accent focus:text-accent-foreground flex cursor-pointer items-center gap-2 rounded-lg px-2.5 py-1.5 text-sm outline-none select-none disabled:pointer-events-none disabled:opacity-50"
      disabled={busy || making.disabled}
      title={making.reason ?? undefined}
      onSelect={(e) => {
        e.preventDefault();
        setBusy(true);
        void picturesApi.again(pictureId).then(() => queryClient.invalidateQueries({ queryKey: ["picture", pictureId] })).catch(() => undefined).finally(() => setBusy(false));
      }}
    >
      <VariationIcon className="size-4" />
      {i18n._({ id: "Make a variation", message: "Make a variation" })}</ActionBarMorePrimitive.Item>
  );
}

/** VIDEO-GEN-06: "Animate this picture" in the More menu of a reply that made a picture: a 5 second clip that starts
 * from the newest finished picture of that card. Shown only to a person who may make videos here, once the picture is
 * done. The Stack accepts only a picture it made itself, so this is never offered on a picture the person uploaded. */
const AnimateIcon = getIcon("sparkles");
export function AnimatePictureMenuItem() {
  const reload = useContext(ReloadMainThreadContext);
  const queryClient = useQueryClient();
  const pictureId = useAuiState((s) => {
    const part = s.message.content.find((p) => p.type === "tool-call" && p.toolName === "picture");
    return part && part.type === "tool-call" ? (part.result as { id?: string } | undefined)?.id : undefined;
  });
  const turnId = useAuiState((s) => (s.message.metadata?.custom as { turnId?: string } | undefined)?.turnId);
  const hasVideo = useAuiState((s) => s.message.content.some((p) => p.type === "tool-call" && p.toolName === "video"));
  const card = useQuery({ queryKey: ["picture", pictureId], queryFn: () => picturesApi.card(pictureId!), enabled: pictureId !== undefined, staleTime: 5_000 });
  const status = useQuery({ queryKey: ["video-status"], queryFn: () => videosApi.status(), enabled: pictureId !== undefined, staleTime: 30_000 });
  const [busy, setBusy] = useState(false);
  const making = useMakingAvailability("video");
  const openCard = card.data && !("locked" in card.data) ? card.data : undefined;
  const latest = openCard?.files[openCard.files.length - 1];
  if (!pictureId || !turnId || hasVideo || !latest || !openCard?.conversation_id || !status.data?.can_make) return null;
  const conversationId = openCard.conversation_id;
  return (
    <ActionBarMorePrimitive.Item
      // eslint-disable-next-line shadcn/no-unknown-classes -- aui-action-bar-more-item is a kit ActionBarMorePrimitive class, not a Tailwind utility
      className="aui-action-bar-more-item hover:bg-accent hover:text-accent-foreground focus:bg-accent focus:text-accent-foreground flex cursor-pointer items-center gap-2 rounded-lg px-2.5 py-1.5 text-sm outline-none select-none disabled:pointer-events-none disabled:opacity-50"
      disabled={busy || making.disabled}
      title={making.reason ?? undefined}
      onSelect={(e) => {
        e.preventDefault();
        setBusy(true);
        void videosApi.animate({ conversation_id: conversationId, turn_id: turnId, file_id: latest.id })
          .then(() => { void queryClient.invalidateQueries({ queryKey: ["video-status"] }); reload(); })
          .catch(() => undefined)
          .finally(() => setBusy(false));
      }}
    >
      <AnimateIcon className="size-4" />
      {i18n._({ id: "Animate this picture", message: "Animate this picture" })}</ActionBarMorePrimitive.Item>
  );
}

const MORE_ITEM_CLASS = "aui-action-bar-more-item hover:bg-accent hover:text-accent-foreground focus:bg-accent focus:text-accent-foreground flex cursor-pointer items-center gap-2 rounded-lg px-2.5 py-1.5 text-sm outline-none select-none";

const ShareAudioIcon = getIcon("share-2");

/** SHARE-AUDIO-01: shown only where replies can be read aloud, and only for a reply with words. */
export function ShareAudioMenuItem() {
  const speech = useAuiState((s) => s.thread.capabilities.speech);
  const text = useAuiState((s) => messageText(s.message));
  if (!speech || !text.trim()) return null;
  return (
    <ActionBarMorePrimitive.Item
      // eslint-disable-next-line shadcn/no-unknown-classes -- aui-action-bar-more-item is a kit ActionBarMorePrimitive class, not a Tailwind utility
      className={MORE_ITEM_CLASS}
      onSelect={() => { void shareReplyAudio(text); }}
    >
      <ShareAudioIcon className="size-4" />{i18n._({ id: "Share audio", message: "Share audio" })}
    </ActionBarMorePrimitive.Item>
  );
}

export function AssistantMoreItems() {
  const temporary = useContext(TemporaryChatContext).on;
  return (
    <>
      <ShareAudioMenuItem />
      <RememberThisMenuItem />
      <MakeVariationMenuItem />
      <AnimatePictureMenuItem />
      <RetryWithCurrentCompanionMenuItem />
      {temporary ? null : <BranchInNewChatMenuItem />}
      <CompareWithBareModelMenuItem />
      <BareModeSwitchMenuItem />
      <MessageDetailsMenuItem />
      <TurnTraceMenuItem />
      <ReportProblemMenuItem />
    </>
  );
}

const ReportIcon = getIcon("alert-triangle");

/** CHAT-22: "Report a problem" in every reply's More menu. It is the same form as the thumbs-down:
 * it lights the thumbs-down (stored as a down rating) and opens "What went wrong?" for that reply,
 * where the kinds (wrong, refused, unsafe, hurtful, other) and a note are picked. Not for a child,
 * whose rating stays one tap (FEED-01). */
export function ReportProblemMenuItem() {
  const band = useContext(ChatAgeBandContext);
  const aui = useAui();
  const turnId = useAuiState((s) => s.message.metadata?.custom?.turnId as string | undefined);
  const negative = useAuiState((s) => s.message.metadata?.submittedFeedback?.type === "negative");
  if (isChildBand(band) || !turnId) return null;
  return (
    <ActionBarMorePrimitive.Item
      // eslint-disable-next-line shadcn/no-unknown-classes -- aui-action-bar-more-item is a kit ActionBarMorePrimitive class, not a Tailwind utility
      className="aui-action-bar-more-item hover:bg-accent hover:text-accent-foreground focus:bg-accent focus:text-accent-foreground flex cursor-pointer items-center gap-2 rounded-lg px-2.5 py-1.5 text-body outline-none select-none"
      onSelect={() => {
        // The menu closes on its own so the form is what is left on screen.
        // A reply already marked "Not helpful" keeps its rating: only the form opens again.
        if (negative) useFeedbackFormStore.getState().openFor(turnId);
        else aui.message().submitFeedback({ type: "negative" });
      }}
    >
      <ReportIcon className="size-4" />
      {i18n._({ id: "Report a problem", message: "Report a problem" })}
    </ActionBarMorePrimitive.Item>
  );
}

const RetryCurrentIcon = getIcon("rotate-ccw");

export function RetryWithCurrentCompanionMenuItem() {
  const temporary = useContext(TemporaryChatContext).on;
  const original = useAuiState((s) => s.message.metadata?.custom?.answered_by as { companion_id?: string } | null | undefined);
  const conversationId = useAuiState((s) => s.message.metadata?.custom?.conversationId as string | undefined);
  const conversation = useQuery({ queryKey: ["conversation", conversationId], queryFn: () => api.conversation(conversationId!), enabled: Boolean(conversationId) });
  const currentId = conversation.data?.companion_id ?? null;
  const retryChoice = useContext(RetryWithCurrentCompanionSetterContext);
  const aui = useAui();
  if (!original?.companion_id || !currentId || original.companion_id === currentId || temporary) return null;
  return <ActionBarMorePrimitive.Item
    // eslint-disable-next-line shadcn/no-unknown-classes -- aui-action-bar-more-item is a kit ActionBarMorePrimitive class, not a Tailwind utility
    className={MORE_ITEM_CLASS}
      onSelect={(event) => { event.preventDefault(); retryChoice.arm(); void Promise.resolve(aui.message().reload()).catch(() => { retryChoice.consume(); }); }}
  ><RetryCurrentIcon className="size-4" />{i18n._({ id: "Retry with current companion", message: "Retry with current companion" })}</ActionBarMorePrimitive.Item>;
}


// Slice 5(c), "thinking before the reply" (2026-09-22): `/chat`'s own
// hand-rolled thread.aui.tsx already has this exact behavior (its own
// "indicator" case, `useTurnActivity()` plus a 45s "still working"
// timer) - `status` IS a real wire event (CHAT-16, `backend/src/wire.ts`,
// BACKLOG.md's own "Engine emits `status` events at lookup start" item,
// done 2026-09-15), unlike TOOL-EVENTS-01's tool events. `/chat`
// just never got this port. The kit's own `ThinkingIndicator` Element
// (thinking-indicator.tsx) replaces its bare pulsing dot via the new
// `Indicator` slot (ui-v0.5.29) - ported, not reinvented: same signal,
// same 45s threshold, and the Element's elapsed slot reads only the live
// message's own creation time. Minors do not receive the indicator or its
// elapsed value.
export function ChatThinkingIndicator() {
  const band = useContext(ChatAgeBandContext);
  const adultBand = !isMinor({ age_band: band, role: "child" });
  const viewerIsOwner = useContext(ChatViewerOwnershipContext);
  const running = useAuiState((s) => s.message.status?.type === "running");
  const parts = useAuiState((s) => s.message.content);
  const messages = useAuiState((s) => s.thread.messages);
  const turnId = useAuiState((s) => s.message.metadata?.custom?.turnId as string | undefined);
  const createdAt = useAuiState((s) => s.message.createdAt);
  const activity = useTurnActivity();
  const word = useThinkingWord(running && adultBand);
  const [slow, setSlow] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    setSlow(false);
    if (!running) return;
    const timer = setTimeout(() => setSlow(true), 45_000);
    return () => clearTimeout(timer);
  }, [running]);
  useEffect(() => {
    if (!running || !adultBand || !createdAt) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1_000);
    return () => clearInterval(timer);
  }, [adultBand, createdAt, running]);
  const lastTextIndex = parts.reduce((index, part, current) => part.type === "text" && part.text.trim() ? current : index, -1);
  const pending = running && (lastTextIndex < 0 || parts.slice(lastTextIndex + 1).some((part) => part.type === "tool-call" && part.result === undefined));
  if (!pending) return null;
  const lastUserTexts = messages.filter((message) => message.role === "user").slice(-4).map((message) => message.content.filter((part) => part.type === "text").map((part) => part.text).join(" "));
  const runningTool = [...parts].reverse().find((part) => part.type === "tool-call" && part.result === undefined);
  const safetyFlagged = Boolean((turnId && messages.find((message) => message.role === "assistant" && message.metadata?.custom?.turnId === turnId)?.metadata?.custom?.safetyFlagged));
  const icon = pickThinkingIcon({ tool: runningTool?.type === "tool-call" ? runningTool.toolName : undefined, turns: lastUserTexts, safetyFlagged, band, viewerIsOwner }) ?? undefined;
  const elapsedSeconds = createdAt ? Math.max(0, Math.floor((now - createdAt.getTime()) / 1_000)) : undefined;
  return <>
    {adultBand ? <RunningLine tone="accent" glyph="ring" icon={icon} word={slow ? "Still working. This is taking longer than usual." : `${word}…`} announce={slow ? undefined : "Thinking…"} action={slow ? undefined : activity} {...(elapsedSeconds === undefined ? {} : { elapsedSeconds })} /> : <TypingIndicator icon={icon} label={i18n._({ id: "Assistant is typing", message: "Assistant is typing" })} />}
  </>;
}

// Startup belongs in the empty thread's Welcome slot. The timer exists only
// while the engine is starting, so ready/unavailable states and unmounts
// clear it immediately.
export function EngineStartingLoader({ Loader = GenerationLoader }: {
  Loader?: typeof GenerationLoader;
} = {}) {
  const availability = useContext(ChatAvailabilityContext);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (availability !== "starting") {
      setTick(0);
      return;
    }
    const timer = setInterval(() => setTick((value) => value + 1), 1_000);
    return () => clearInterval(timer);
  }, [availability]);
  if (availability !== "starting") return null;
  return <Loader label={i18n._({ id: "Starting your AI…", message: "Starting your AI…" })} tick={tick} role="status" aria-live="polite" className="py-8" />;
}

/** The line that greets this person by name; with none (another language, or no provider) the welcome asks its stock question. */
export const WelcomeGreetingContext = createContext<string | undefined>(undefined);

// Incognito is controlled from the global shell header; this welcome
// slot only reflects the shared state and does not add a second toggle.
export function ChatWelcome() {
  const { on } = useContext(TemporaryChatContext);
  const greeting = useContext(WelcomeGreetingContext);
  return (
    <>
      <EngineStartingLoader />
      <EmptyState>
        <EmptyStateGreeting size="lg" className="text-title text-foreground">{on ? "Temporary chat" : greeting ?? i18n._({ id: "What are we doing?", message: "What are we doing?" })}</EmptyStateGreeting>
        {on ? <p className="text-muted-foreground text-center text-supporting">{i18n._({ id: "This chat won't be saved to your history.", message: "This chat won't be saved to your history." })}</p> : null}
      </EmptyState>
      {/* Room between the greeting and the composer now that the chips no longer sit there. */}
      <div aria-hidden className="h-8" />
    </>
  );
}

/** The kit's below-composer slot takes a component, so this connects the kit's chips to the composer: data (the generic list, the same for
 * everyone, never drawn from memory, history or a profile: see chatStarterSuggestions), the engine-down state and the send handler. It
 * adds no box or style of its own. */
export function ChatStarterPills() {
  const aui = useAui();
  const engineDown = useEngineDownReason();
  // The chips follow the chosen mode, as on Home (composer/modeSuggestions). Plain chat sends on a click; another mode only fills the words.
  const mode = useSyncExternalStore(subscribeComposerMode, pickedComposerMode);
  // Track F: New has no suggestion chips in plain chat; a person with coding on sees their recent projects instead. Another mode keeps its own chips.
  if (mode === ASK_MODE) return <NewProjects />;
  const list = suggestionsFor(mode);
  return (
    <>
    <EmptyStateSuggestions>
      {list.map((suggestion, index) => (
        <EmptyStateSuggestion
          key={suggestion.title}
          index={index}
          className="text-supporting"
          disabled={engineDown !== undefined}
          aria-label={engineDown === undefined ? undefined : `${suggestion.title} ${suggestion.label}. ${engineDown}`}
          onClick={() => {
            if (engineDown !== undefined) return;
            aui.composer().setText(suggestion.prompt);
            if (mode === ASK_MODE) aui.composer().send();
          }}
        >
          {suggestion.title} {suggestion.label}
        </EmptyStateSuggestion>
      ))}
    </EmptyStateSuggestions>
    </>
  );
}

// Live finding, 2026-09-22 (Jesse): the shipped `Thread`'s own default
// reasoning-group rendering (no `variant` passed to `ReasoningRoot`)
// renders the "outline" variant - a bordered, padded card whose left
// edge and width don't match the reply text beside it. The shipped
// Element's own `ghost` variant is the flush, borderless look (its own
// `mb-4 w-full` base only) - the same look `Thread`'s default already
// gives `ToolGroupRoot` two cases over in its own switch. Composed
// through the documented `components.ReasoningGroup` slot (never a
// fork of the vendored file): the shipped Root/Trigger/Content/Text
// primitives, unstyled beyond the variant choice.
//
// 2026-10-31 (Jesse): while the model reasons the group starts closed, and
// a click opens it live without changing the saved preference. After the
// answer, that message stays open if it was opened while running; otherwise
// it follows the saved preference. A finished-state click updates the saved
// preference as usual. While reasoning, the Element keeps its own shimmer on its
// label (one calm status line, no stream); when it ends the label gains the
// measured time through the trigger's own `duration` prop. Open/closed is
// the Element's controlled `open` prop, remembered per person in
// `ui.reasoning_open` (default collapsed). While it runs the label is one
// rotating plain word (`useThinkingWord`, list in `thinkingWords.ts`) with a
// cross-fade; a screen reader hears "Thinking" once and "Done thinking" at the
// end, never each word. Finished, the kit's `thoughtProcessLabel` gives
// "Thought process, Ns". Words reveal nothing, so every age band gets them.
/** The steps of the run of thinking and tool parts that holds `index`, named once: only that run's first thought gets a number. */
export function stepCount(parts: readonly { type: string }[], index: number): number | undefined {
  const step = (i: number) => parts[i]?.type === "reasoning" || parts[i]?.type === "tool-call";
  let from = index;
  while (step(from - 1)) from--;
  let to = index;
  while (step(to + 1)) to++;
  if (parts.slice(from, index).some((part) => part.type === "reasoning")) return undefined;
  return to - from + 1;
}

export function ReasoningGroup({ children, group }: PropsWithChildren<{ group: ThreadGroupPart }>) {
  const running = group.status.type === "running";
  const person = useContext(WakeWordPersonContext);
  const [preferOpen, setPreferOpen] = useReasoningOpen(person);
  const [openedWhileRunning, setOpenedWhileRunning] = useState(false);
  const [startedAt, setStartedAt] = useState<number | null>(null);
  const [seconds, setSeconds] = useState<number | undefined>(undefined);
  const word = useThinkingWord(running);
  const first = group.indices?.[0] ?? 0;
  // A group drawn outside a message (no parts to read) simply has no count.
  const steps = useAuiState((s) => { try { return stepCount(s.message.parts, first); } catch { return undefined; } });
  const doneLabel = (s?: number) => thoughtProcessLabel(s, steps);
  useEffect(() => {
    if (running) {
      setStartedAt((t) => t ?? Date.now());
    } else if (startedAt !== null) {
      setSeconds(Math.max(1, Math.round((Date.now() - startedAt) / 1000)));
      setStartedAt(null);
    }
  }, [running, startedAt]);
  return (
    <ReasoningRoot
      streaming={running}
      open={running ? openedWhileRunning : (openedWhileRunning || preferOpen)}
      onOpenChange={(next) => {
        if (running || openedWhileRunning) setOpenedWhileRunning(next);
        else setPreferOpen(next);
      }}
      variant="line"
    >
      <ReasoningTrigger
        active={running}
        label={running ? word : doneLabel()}
        duration={running ? undefined : seconds}
        doneLabel={doneLabel}
        announce={running ? STATIC_THINKING_WORD : seconds !== undefined ? DONE_THINKING_ANNOUNCEMENT : undefined}
      />
      <ReasoningContent aria-busy={running}>
        {/* Live finding, 2026-09-22 (Jesse, in Firefox): the shipped
            ReasoningText carries `ps-6` (room under the trigger's own
            icon+label) but no `pe-*` at all - wrapped text can reach
            the exact right edge of the scrollable content, worse once
            `overflow-y-auto`'s own scrollbar claims some of that width.
            A small `pe-2` through the Element's own exposed className,
            never a fork of the file - just enough buffer that the last
            character on a wrapped line never touches the edge. */}
        <ReasoningText className="pe-2">{children}</ReasoningText>
      </ReasoningContent>
    </ReasoningRoot>
  );
}

// Read the current message's native source parts; no synthetic tool call
// or cached transform is needed.
export function toolCallPartFromMessage(message: ThreadMessage | undefined, toolName: string): Extract<ThreadAssistantMessagePart, { type: "tool-call" }> | undefined {
  return message?.content.find(
    (p): p is Extract<ThreadAssistantMessagePart, { type: "tool-call" }> => p.type === "tool-call" && p.toolName === toolName,
  );
}

// The hub's own favicon route for the tool timeline (never the upstream
// Element's default third-party favicon service).
export function faviconUrl(domain: string): string {
  return `/api/favicon?domain=${encodeURIComponent(domain)}`;
}

/** Failed-turn diagnostics are appended by the shipped action-bar slot, so
 * they stay in the same row as Copy, feedback and Refresh. CHAT-CALM-ERRORS-01c:
 * the one details control per failed reply, drawn only for an admin and only
 * when there is something to show: the detail the turn's error event carried,
 * a stored reply marked failed (a failed generation or tool call), or, for a
 * reply that errored with neither, a stored row the hub reports with facts
 * (read ahead, so an empty control is never drawn). */
export function FailedTurnErrorDetailsAction() {
  const isAdmin = useContext(AdminContext);
  // An errored live reply carries its id on the thrown ChatTurnError, not in metadata.
  const turnId = useAuiState((s) => {
    const fromMetadata = s.message.metadata?.custom?.turnId as string | undefined;
    if (fromMetadata) return fromMetadata;
    const status = s.message.status;
    const error = status?.type === "incomplete" && status.reason === "error" ? status.error : undefined;
    return error && typeof error === "object" && "turnId" in error && typeof error.turnId === "string" ? error.turnId : undefined;
  });
  const streamed = useAuiState((s) => s.message.metadata?.custom?.failureDetail as TurnErrorDetail | undefined);
  const failed = useAuiState((s) => s.message.metadata?.custom?.failedGeneration === true || s.message.metadata?.custom?.failedTool === true);
  const errored = useAuiState((s) => s.message.status?.type === "incomplete" && s.message.status.reason === "error");
  const live = streamed && hasErrorFacts(streamed) ? streamed : undefined;
  const lookAhead = isAdmin && !live && !failed && errored && Boolean(turnId);
  const stored = useQuery<TurnErrorDetail>({ queryKey: ["turn-error-detail", turnId], queryFn: () => api.turnErrorDetail(turnId!), enabled: lookAhead, retry: false });
  if (!isAdmin) return null;
  if (live) return <TurnErrorDetails turnId={turnId} streamed={live} />;
  if (failed && turnId) return <TurnErrorDetails turnId={turnId} />;
  if (lookAhead && stored.data && hasErrorFacts(stored.data)) return <TurnErrorDetails turnId={turnId} streamed={stored.data} />;
  return null;
}

const ReplyIcon = getIcon("message-square");

/** Compose both controls in the kit's single action-bar append point. */
/** COMPACT-01: the answer-style tag (Instant, Thinking, Max) sits at the end of the reply's action icons, not on a row of its own. */
export function FailedTurnActionBarExtras() {
  const reply = useReplyToMessage();
  const message = useAuiState((s) => s.message);
  const adult = useContext(ChatAgeBandContext) === "adult";
  const answerStyle = answerStyleOf(message.metadata?.custom?.stats as TurnStats | undefined);
  return (
    <>
      {reply ? (
        <TooltipIconButton tooltip={i18n._({ id: "Reply", message: "Reply" })} data-slot="message-reply" onClick={reply}>
          <ReplyIcon />
        </TooltipIconButton>
      ) : null}
      <FailedTurnErrorDetailsAction />
      {adult && message.role === "assistant" && answerStyle ? (
        <TooltipProvider>
          <Tooltip>
            <TooltipTrigger asChild>
              <Badge variant="outline" data-slot="answer-style-label" data-answer={answerStyle} aria-label={`Answered with ${ANSWER_STYLE_WORDS[answerStyle]}. ${ANSWER_STYLE_LINES[answerStyle]}`}>{ANSWER_STYLE_WORDS[answerStyle]}</Badge>
            </TooltipTrigger>
            <TooltipContent side="top">{ANSWER_STYLE_LINES[answerStyle]}</TooltipContent>
          </Tooltip>
        </TooltipProvider>
      ) : null}
    </>
  );
}

export function buildTimingStats(stats: TurnStats): TimingStat[] {
  const list: TimingStat[] = [];
  if (stats.time_to_first_token_ms !== null) list.push({ label: "First token", value: formatUnit(stats.time_to_first_token_ms / 1000, "second", { unitDisplay: "narrow", minimumFractionDigits: 1 }) });
  if (stats.total_time_ms !== null) list.push({ label: "Total", value: formatUnit(stats.total_time_ms / 1000, "second", { unitDisplay: "narrow", minimumFractionDigits: 1 }) });
  if (stats.tokens_per_second !== null) list.push({ label: "Speed", value: `${stats.tokens_per_second.toFixed(0)} tok/s` });
  if (stats.engine) list.push({ label: "Engine", value: stats.engine });
  if (stats.answer_style) list.push({ label: "Answered with", value: stats.answer_style === "max" ? "Max" : "Thinking" });
  return list;
}

export function buildContextSegmentStats(stats: TurnStats): TimingStat[] {
  const labels: Record<ContextSegmentKey, string> = { prefix: "Prefix", tools: "Tools", memory: "Memory", history: "History", message: "This message", reply: "Reply" };
  return Object.entries(stats.context_segments ?? {}).flatMap(([key, tokens]) => {
    if (!(CONTEXT_SEGMENT_KEYS as readonly string[]).includes(key) || typeof tokens !== "number" || !Number.isFinite(tokens) || tokens < 0) return [];
    return [{ label: labels[key as keyof typeof labels], value: i18n._({ id: "{tokens} tokens", message: "{tokens} tokens", values: { tokens: formatNumber(tokens) } }) }];
  });
}

/** THIN-3E: use the per-turn context captured by THIN-3A and the
 * engine's own prompt token count. The safe window fallback is never
 * presented as a measured engine size. */
export function MessageDetailsContextBar({ stats }: { stats: TurnStats }) {
  if (!stats.context_window_tokens || stats.context_tokens === null) return null;
  const outputTokens = stats.predicted_tokens ?? 0;
  return <ContextDisplay.Bar modelContextWindow={stats.context_window_tokens} usage={{ totalTokens: stats.context_tokens + outputTokens, inputTokens: stats.context_tokens, outputTokens }} />;
}

export function MessageDetailsReveal() {
  const turnId = useAuiState((s) => s.message.metadata?.custom?.turnId as string | undefined);
  const stats = useAuiState((s) => s.message.metadata?.custom?.stats as TurnStats | undefined);
  const streaming = useAuiState((s) => s.message.status?.type === "running");
  const { isOpen } = useContext(DetailsOpenContext);
  if (!turnId || !stats || !isOpen(turnId)) return null;
  const timingStats = buildTimingStats(stats);
  timingStats.push(...buildContextSegmentStats(stats));
  if (timingStats.length === 0) return null;
  return (
    <div className="ms-2 flex flex-col gap-1.5 pb-2">
      <MessageTiming stats={timingStats} streaming={streaming} />
      <MessageDetailsContextBar stats={stats} />
    </div>
  );
}

/** ADMIN-COMPARE-01 (b): "the conversation history's own 'bare model'
 * badge on the message" - reads straight off the turn's own metadata
 * (chatModelAdapter.ts's live done-event mapping and
 * chatHistoryAdapter.ts's reload-path row both carry `bare`, the same
 * `conversation_turns.bare` column either way), so the badge shows
 * whether a live turn or one scrolled back to. No admin gate needed: a
 * bare turn can only ever exist inside a conversation the admin who
 * triggered it owns (resolveOrCreateConversation()'s own per-actor
 * check), so no other household member's history can ever carry one. */
export function BareModelBadge() {
  const bare = useAuiState((s) => s.message.metadata?.custom?.bare === true);
  if (!bare) return null;
  return (
    <Badge variant="destructive" className="mb-1">
      {i18n._({ id: "Bare model", message: "Bare model" })}</Badge>
  );
}

// One `AssistantMessageFooterExtra` slot, five independent reveals
// (the bare-model badge, sources, Details, memory chips, the "What went
// wrong?" form) - each keyed by its own
// state and rendering (or not) on its own, so this wrapper is pure
// composition, no shared logic between them.
// CHAT-21: the kit QuickConfirm under the latest finished reply that asks a plain yes/no question. A tap
// sends the person's answer as an ordinary user message through the composer, the one send path.
function useQuickReply(): { message: string; onConfirm: () => void; onCancel: () => void } | null {
  const aui = useAui();
  const question = useAuiState((s) => {
    const m = s.message;
    if (m.role !== "assistant" || !m.isLast || s.thread.isRunning || m.status?.type !== "complete") return null;
    const custom = m.metadata?.custom;
    if (custom?.safetyFlagged || custom?.crisisSupport || custom?.failedGeneration || custom?.failedTool) return null;
    if (m.content.some((part) => part.type === "tool-call" && (part.toolName === "quick_confirm" || part.toolName === "confirm" || part.toolName === "ask"))) return null;
    return quickReplyQuestion(messageText(m));
  });
  if (question === null) return null;
  const answer = (text: string) => { const composer = aui.thread().composer(); composer.setText(text); void Promise.resolve(composer.send()); };
  return { message: question, onConfirm: () => answer(i18n._({ id: "Yes", message: "Yes" })), onCancel: () => answer(i18n._({ id: "No, cancel", message: "No, cancel" })) };
}

export function MessageFooterExtra() {
  const message = useAuiState((s) => s.message);
  const toolTimeline = message.content.find((part) => part.type === "tool-call" && part.toolName === "tool_timeline");
  const toolCalls = toolTimeline?.type === "tool-call" && Array.isArray(toolTimeline.result) ? toolTimeline.result as TimelineCall[] : [];
  const turnId = message.metadata?.custom?.turnId as string | undefined;
  const usedSkill = (message.metadata?.custom?.answered_by as import("@maipai/home-backend/src/wire").AnsweredBy | undefined)?.skill;
  const sources = sourcesFromMessage(message);
  const sourceOpen = useContext(SourcesOpenContext);
  const stoppedRun = useStoppedRun();
  // ELEMENTS-ADOPT-02: the kit feedback-dialog as it ships, fed by a hook.
  const feedbackForm = useReplyFeedbackForm();
  // ELEMENTS-ADOPT-02: the kit memory-chips as it ships, fed by a hook.
  const memoryChips = useReplyMemoryChips();
  // MEM-02: the memories this reply used, behind a small "Used memory" mark.
  const memoryUsed = useReplyMemoryUsed();
  const quickReply = useQuickReply();
  const [usedMemoryOpen, setUsedMemoryOpen] = useState(false);
  // SAFETY-NOTICE-01: crisis resources a finished reply carried, beside it
  // ("offer, never block"), as the kit GuardrailNotice in its support tone.
  const crisisSupport = useAuiState((s) => s.message.metadata?.custom?.crisisSupport as CrisisSupport | undefined);
  return (
    <>
      <ToolGroup variant="summary" tools={toolsUsedLineItems(toolCalls)} />
      <BareModelBadge />
      {usedSkill ? <Badge variant="outline" data-slot="used-skill">{i18n._({ id: "Skill: {name}", message: "Skill: {name}", values: { name: usedSkill.name } })}</Badge> : null}
      {turnId && sources.length ? (
        // SEARCH-ANSWER-04 (rule 9): the kit's own sources trigger as it ships
        // ("Sources", the count, a chevron), not a hand-made button that drew
        // a bare number.
        <SourcesCard sources={sources} open={sourceOpen.isOpen(turnId)} onOpenChange={(open) => {
          if (sourceOpen.isOpen(turnId) !== open) sourceOpen.toggle(turnId);
        }} layout="list" />
      ) : null}
      <MessageDetailsReveal />
      {memoryChips ? <MemoryChips {...memoryChips} /> : null}
      {memoryUsed.length > 0 ? (
        // MEM-02: the kit's own Sources as it ships, one row per memory this reply used.
        <SourcesCard sources={usedMemorySources(memoryUsed)} open={usedMemoryOpen} onOpenChange={setUsedMemoryOpen} layout="list" label={i18n._({ id: "Used memory", message: "Used memory" })} />
      ) : null}
      {stoppedRun ? <StoppedRun {...stoppedRun} /> : null}
      {crisisSupport ? <GuardrailNotice tone="support" title={crisisSupport.title} explanation={crisisSupport.text} actions={crisisSupport.actions} alternatives={[]} /> : null}
      {feedbackForm ? <FeedbackDialog {...feedbackForm} /> : null}
      {quickReply ? <QuickConfirm {...quickReply} hideMessage /> : null}
    </>
  );
}
