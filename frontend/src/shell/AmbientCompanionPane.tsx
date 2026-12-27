import { useIsPhoneLayout } from "@maipai/ui/src/hooks/useIsPhoneLayout";
import { useDictationProblemCard } from "@/apps/chat/useDictationProblemCard";
import { CueMotion } from "@/shell/CueMotion";
import { i18n } from "@lingui/core";
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { AssistantRuntimeProvider, useAui, useAuiState } from "@assistant-ui/react";
import { TalkPill } from "@maipai/ui/src/elements/thread.aui";
import { TooltipIconButton } from "@maipai/ui/src/elements/tooltip-icon-button";
import { Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectTrigger, SelectValue } from "@maipai/ui/src/ui/select";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@maipai/ui/src/ui/dialog";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { getIcon } from "@maipai/ui/src/icons";
import { Link, useLocation, useNavigate } from "react-router-dom";
import { ActivityFeed } from "@maipai/ui/src/elements/activity-feed";
import { AsyncState } from "@maipai/ui/src/primitives/AsyncState";
import { Badge } from "@maipai/ui/src/elements/ui/badge";
import { Button } from "@maipai/ui/src/elements/ui/button";
import { formatRelative } from "@/lib/time";
import { notify } from "@/lib/notify";
import { StatusCard } from "@maipai/ui/src/elements/status-card";
import { CompanionStage, type CompanionStageHistoryItem, type StageMode } from "@maipai/ui/src/elements/companion-stage";
import { CompanionAvatar } from "@maipai/ui/src/elements/companion-avatar";
import { CompanionPackPlayer } from "@maipai/ui/src/elements/companion-pack";
import type { CompanionPackData } from "@maipai/ui/src/elements/companion-pack";
import { companionJobSignals } from "@/shell/companionJobSignals";
import { workStateWords } from "@/shell/workStateWords";
import { CompanionMadeFiles } from "@/shell/CompanionMadeFiles";
import { packStateFor, usePackSpeech, type AvatarPack } from "@/shell/companionPack";
import { RobotFace, ROBOT_FACE_COLORS, type RobotFaceColor, type RobotFaceExpression } from "@maipai/ui/src/elements/robot-face";
import { Avatar as SeededAvatar } from "@maipai/ui/src/primitives/Avatar";
import { MarkdownText } from "@maipai/ui/src/elements/markdown-text";
import { Citation } from "@maipai/ui/src/elements/inline-citation";
import { useChatAvailability, engineDownReason } from "@/apps/chat/useChatAvailability";
import { useCompanionSignals, assistantText, isThinking } from "@/apps/chat/useCompanionSignals";
import { sourcesFromMessage } from "@/apps/chat/chatSources";
import { markCitations, parseCitationHref } from "@/apps/chat/chatCitations";
import type { CompanionClips, StateId } from "@maipai/ui/src/elements/companion-avatar-machine";
import { ChatAgeBandContext, AdminContext, TemporaryChatContext } from "@/apps/chat/chatThreadContexts";
import type { useSideChat } from "@/shell/useSideChat";
import { AMBIENT_DONE_CLEARED_EVENT, type AmbientRing, type AmbientWakeIndicator } from "@/shell/ambientRing";
import { api, type Roster, type DeviceInfo } from "@/lib/api";
import { useLiveVoiceSession, WAKE_SESSION_IDLE_CLOSE_MS } from "@/apps/chat/liveVoiceSession";
import { useMicGate, micHelp } from "@/lib/media/micGate";
import { voiceFailureMessage } from "@maipai/home-backend/src/lib/failureCopy";
import { translateDescriptor } from "@/apps/chat/serverLines";
import { Suggestions } from "@maipai/ui/src/elements/suggestions";
import { useAmbientPageContext } from "@/shell/pageContext";
import { useSpokenReply } from "@/shell/spokenReply";
import { formatTime, formatUnit } from "@/lib/format";
import { useBreakpoint } from "@maipai/ui/src/hooks/useBreakpoint";
import { useActivityFeed, type FeedItem } from "@/shell/activityFeed";
import { groupByDay } from "@/shell/pages/ActivityPage";
import { useSheetCoordinator } from "@/shell/sheetCoordinator";
import { companionPaneLayout } from "@/shell/companionPaneLayout";
import { useChatCompanionSwitch } from "@/shell/chatCompanionSwitch";
import { ChatHeader } from "@maipai/ui/src/elements/chat-header";
import { DropdownMenuItem } from "@maipai/ui/src/ui/dropdown-menu";
import { useCompanionStills } from "@/apps/chat/useCompanionAvatar";
import { companionImageUrl } from "@/apps/chat/companionImage";
import { TypingIndicator } from "@maipai/ui/src/elements/typing-indicator";
import { pickThinkingIcon } from "@/apps/chat/thinkingTopic";

export const AMBIENT_QUICK_ACTIONS = ["Help with this page", "Find something", "Take an action"] as const;
const QUICK_ACTION_PROMPTS: Record<(typeof AMBIENT_QUICK_ACTIONS)[number], string> = {
  "Help with this page": "Help me with this page.",
  "Find something": "Help me find something in this app.",
  "Take an action": "Help me take an action in this app.",
};
const QUICK_ACTIONS_BY_APP: Record<string, readonly (typeof AMBIENT_QUICK_ACTIONS)[number][]> = {
  settings: ["Help with this page", "Take an action"],
};
export function ambientQuickActionsForApp(appId: string) { return QUICK_ACTIONS_BY_APP[appId] ?? AMBIENT_QUICK_ACTIONS; }
export function ambientQuickActionPrompt(suggestion: string): string | undefined { return QUICK_ACTION_PROMPTS[suggestion as (typeof AMBIENT_QUICK_ACTIONS)[number]]; }

const ContinueIcon = getIcon("arrow-up-right");
const PhoneIcon = getIcon("phone");
const SpeakerIcon = getIcon("volume-2");
const SpeakerOffIcon = getIcon("volume-x");
const MicIcon = getIcon("mic");
const PlusIcon = getIcon("plus");
const CloseIcon = getIcon("x");

export type AmbientPaneState = { open: boolean; pinned: boolean };

export { companionPaneLayout };

export function companionActivityItems(items: readonly FeedItem[], companionId: string): FeedItem[] {
  return items.filter((item) => item.sender?.companion_id === companionId || item.companion?.companion_id === companionId)
    .sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
}

export function readAmbientPaneState(): AmbientPaneState {
  try {
    const value = window.localStorage.getItem("maipai.ambient.pane");
    if (value) {
      const parsed = JSON.parse(value) as Partial<AmbientPaneState>;
      return { open: parsed.open === true, pinned: parsed.pinned === true };
    }
  } catch { /* local storage may be unavailable */ }
  return { open: false, pinned: false };
}

function ThreadSignal({ onRing }: { onRing: (ring: AmbientRing | undefined) => void }) {
  const messages = useAuiState((state) => state.thread.messages) as never[];
  const running = useAuiState((state) => state.thread.isRunning);
  const last = [...messages].reverse().find((message) => (message as { role?: string }).role === "assistant") as never;
  const thinking = isThinking(running, last);
  useEffect(() => {
    if (thinking) onRing("thinking"); else onRing(undefined);
    return () => onRing(undefined);
  }, [onRing, thinking]);
  return null;
}

export function isProtectedReply(message: Record<string, unknown> | undefined): boolean {
  if (!message) return false;
  const custom = (message.metadata as { custom?: Record<string, unknown> } | undefined)?.custom;
  if (custom && (custom.crisisSupport || custom.safetyNotice || custom.refusal || custom.failedTool || custom.askApproval || custom.approval)) return true;
  const content = message.content;
  return Array.isArray(content) && content.some((part) => {
    if (!part || typeof part !== "object") return false;
    const item = part as { type?: string; toolName?: string; tool_name?: string };
    const toolName = item.toolName ?? item.tool_name;
    return (item.type === "tool-call" || item.type === "tool_call") && (toolName === "confirm" || toolName === "ask");
  });
}

type Sources = ReturnType<typeof sourcesFromMessage>;
const StageSourcesContext = createContext<Sources>([]);

/** The thread as friendly bubbles, oldest first: the person's words and the companion's replies, with empty turns left out. */
export function ambientHistoryItems(messages: Array<Record<string, unknown>>, spoken?: Map<string, string>): CompanionStageHistoryItem[] {
  const items: CompanionStageHistoryItem[] = [];
  for (const message of messages) {
    const role = message.role === "user" ? "user" : message.role === "assistant" ? "companion" : null;
    if (!role) continue;
    const id = String(message.id ?? `${role}-${items.length}`);
    const text = (role === "companion" ? spoken?.get(id) : undefined) ?? assistantText(message as never).trim();
    if (!text) continue;
    const sources = role === "companion" ? sourcesFromMessage(message as never) : [];
    const created = message.createdAt ? new Date(message.createdAt as string | number | Date) : null;
    const time = created && !Number.isNaN(created.getTime()) ? formatTime(created) : undefined;
    items.push({
      id,
      role,
      time,
      content: role === "user"
        ? <p className="whitespace-pre-wrap break-words">{text}</p>
        : <StageSourcesContext.Provider value={sources}><MarkdownText text={markCitations(text, sources as never)} components={{ a: StageCitationLink }} /></StageSourcesContext.Provider>,
    });
  }
  return items;
}

export type AmbientPaneControl = {
  ask(text: string): void;
  newChat(): void;
  load(id: string): void;
  continueInChat(): void;
  startCall(): void;
};
export function createAmbientAskQueue() {
  let send: ((text: string) => void) | null = null;
  let call: (() => void) | null = null;
  let queuedCall = false;
  let queued: string | null = null;
  return {
    register(actions: Pick<AmbientPaneControl, "ask"> | null) {
      send = actions?.ask ?? null;
      if (send && queued) { const text = queued; queued = null; send(text); }
    },
    registerCall(start: (() => void) | null) { call = start; if (call && queuedCall) { queuedCall = false; call(); } },
    startCall() { if (call) call(); else queuedCall = true; },
    ask(text: string) {
      if (!text.trim()) return;
      if (send) send(text);
      else queued = text;
    },
  };
}

function CompanionSettings({ person, companionId, bot, onChoose }: { person: Roster; companionId: string; bot?: DeviceInfo; onChoose?: (value: string) => void }) {
  const queryClient = useQueryClient();
  const [problem, setProblem] = useState("");
  const companions = useQuery({ queryKey: ["companions"], queryFn: api.companions });
  const robots = useQuery({ queryKey: ["devices", "robots"], queryFn: api.robotDevices });
  const voices = useQuery({ queryKey: ["stack-voices"], queryFn: api.stackVoices, enabled: !!bot, retry: false });
  const selected = bot ? `bot:${bot.id}` : companionId;
  const scope = `person:${person.id}`;
  const write = async (value: string) => {
    setProblem("");
    try {
      if (value.startsWith("bot:")) await api.setSetting(scope, "companions.ambient_bot", value.slice(4));
      else {
        await api.setSetting(scope, "persona.active_id", value);
        await api.setSetting(scope, "companions.ambient_bot", "");
      }
      await Promise.all([queryClient.invalidateQueries({ queryKey: ["settings-values", scope] }), queryClient.invalidateQueries({ queryKey: ["companion-avatar"] }), queryClient.invalidateQueries({ queryKey: ["devices", "robots"] })]);
      onChoose?.(value);
    } catch { setProblem(i18n._({ id: "Could not change the companion. Check your connection and try again.", message: "Could not change the companion. Check your connection and try again." })); }
  };
  const spokenVoice = bot?.speaking ? voices.data?.voices.find((voice) => voice.id === bot.speaking?.voice_id)?.name : undefined;
  const botVoice = bot?.speaking?.source === "companion" && bot.speaking.companion_name ? `${bot.speaking.companion_name}'s voice` : spokenVoice ?? "its own voice";
  return <section aria-label={i18n._({ id: "Companion settings", message: "Companion settings" })} className="flex flex-col gap-4 p-4">
    {problem ? <StatusCard kind="problem" title={i18n._({ id: "That did not work", message: "That did not work" })} line={problem} /> : null}
    {bot ? <p>{i18n._({ id: "{name} speaks with {voice}", message: "{name} speaks with {voice}", values: { name: bot.name, voice: botVoice } })}</p> : null}
    <div className="flex flex-col gap-2 text-sm">{i18n._({ id: "Companion or bot", message: "Companion or bot" })}<Select value={selected} onValueChange={(value: string) => { void write(value); }}><SelectTrigger aria-label={i18n._({ id: "Choose companion", message: "Choose companion" })}><SelectValue /></SelectTrigger><SelectContent><SelectGroup><SelectLabel>{i18n._({ id: "Companions in the companion selector", message: "Companions" })}</SelectLabel>{(companions.data?.companions ?? []).map((entry) => <SelectItem key={entry.id} value={entry.id}>{entry.name}</SelectItem>)}</SelectGroup><SelectGroup><SelectLabel>{i18n._({ id: "Bots", message: "Bots" })}</SelectLabel>{(robots.data ?? []).filter((entry) => entry.companion_id).map((entry) => <SelectItem key={entry.id} value={`bot:${entry.id}`}><span className="inline-flex items-center gap-2"><span aria-hidden="true" className="size-2 rounded-full" style={{ backgroundColor: ROBOT_FACE_COLORS[(entry.face_color ?? "mint") as RobotFaceColor].background }} />{entry.area ? `${entry.name}, ${entry.area.toLowerCase()}` : entry.name}</span></SelectItem>)}</SelectGroup></SelectContent></Select></div>
    {!bot ? <nav aria-label={i18n._({ id: "Companion options", message: "Companion options" })} className="flex flex-col gap-3"><Link to={`/companions/${encodeURIComponent(companionId)}`}>{i18n._({ id: "Voice", message: "Voice" })}</Link><Link to={`/companions/${encodeURIComponent(companionId)}`}>{i18n._({ id: "Appearance", message: "Appearance" })}</Link><Link to="/settings/assistant/personality">{i18n._({ id: "Presence", message: "Presence" })}</Link></nav> : person.role === "owner" || person.role === "admin" ? <nav aria-label={i18n._({ id: "Bot options", message: "Bot options" })} className="flex flex-col gap-3"><Link to="/settings/devices/robots">{i18n._({ id: "Robot settings", message: "Robot settings" })}</Link></nav> : null}
  </section>;
}


function RuntimeControls({ register, registerCall, side }: { register: (actions: Pick<AmbientPaneControl, "ask"> | null) => void; registerCall: (start: (() => void) | null) => void; side: ReturnType<typeof useSideChat> }) {
  const aui = useAui();
  const { runtime, registerThreadActions } = side;
  useEffect(() => {
    const actions = { ask: (text: string) => { aui.composer().setText(text); void aui.composer().send(); } };
    register(actions);
    registerThreadActions({ reset: () => runtime.thread.reset(), import: (repository) => runtime.thread.import(repository) });
    return () => { register(null); registerCall(null); registerThreadActions(null); };
  }, [aui, register, registerCall, registerThreadActions, runtime]);
  return null;
}

export function SideChat({ person, companionId, companionName, clips, still, mouthStill, pack, bot, incognito, onRing, register, registerCall, side, ask, finding, findMe, onClose }: {
  onClose: () => void;
  person: Roster; companionId: string; companionName: string; clips?: CompanionClips; still?: string; pack?: AvatarPack | null; mouthStill?: string | null; bot?: DeviceInfo; incognito: boolean; finding: boolean; findMe: () => void;
  onRing: (ring: AmbientRing | undefined) => void;
  register: (actions: Pick<AmbientPaneControl, "ask"> | null) => void; registerCall: (start: (() => void) | null) => void;
  side: ReturnType<typeof useSideChat>;
  ask(text: string): void;
}) {
  return <AssistantRuntimeProvider runtime={side.runtime}>
    <ChatAgeBandContext.Provider value={person.age_band ?? "adult"}>
        <AdminContext.Provider value={person.role === "owner" || person.role === "admin"}>
          <TemporaryChatContext.Provider value={{ on: incognito }}>
            <RuntimeControls register={register} registerCall={registerCall} side={side} />
            <ThreadSignal onRing={onRing} />
            <StageBody person={person} personId={person.id} companionId={companionId} companionName={companionName} clips={clips} still={still} mouthStill={mouthStill} pack={pack} bot={bot} registerCall={registerCall} side={side} ask={ask} finding={finding} findMe={findMe} onClose={onClose} />
          </TemporaryChatContext.Provider>
        </AdminContext.Provider>
      </ChatAgeBandContext.Provider>
  </AssistantRuntimeProvider>;
}

function StageBody({ person, personId, companionId, companionName, clips, still, mouthStill, pack, bot, registerCall, side, ask, finding, findMe, onClose }: { onClose: () => void; person: Roster; personId: string; companionId: string; companionName: string; clips?: CompanionClips; still?: string; pack?: AvatarPack | null; mouthStill?: string | null; bot?: DeviceInfo; registerCall: (start: (() => void) | null) => void; side: ReturnType<typeof useSideChat>; ask(text: string): void; finding: boolean; findMe: () => void }) {
  const aui = useAui();
  const phone = useBreakpoint().tier === "phone";
  const messages = useAuiState((state) => state.thread.messages) as unknown as Array<Record<string, unknown>>;
  const running = useAuiState((state) => state.thread.isRunning);
  const dictating = useAuiState((state) => state.composer.dictation != null);
  const last = [...messages].reverse().find((message) => message.role === "assistant");
  const status = useChatAvailability();
  const [voiceOpen, setVoiceOpen] = useState(false);
  const [voiceProblem, setVoiceProblem] = useState("");
  const dictationProblem = useDictationProblemCard();
  const [wakeOpened, setWakeOpened] = useState(false);
  const micGate = useMicGate(() => { setVoiceProblem(""); setVoiceOpen(true); side.setCallActive(true); });
  const requestMic = micGate.request;
  const session = useLiveVoiceSession({ composer: aui.composer(), open: voiceOpen, onOpenChange: (open) => { if (!open) { setWakeOpened(false); side.setCallActive(false); } setVoiceOpen(open); }, onProblem: (kind) => {
    const showFailure = (failureKind: typeof kind) => setVoiceProblem(translateDescriptor(voiceFailureMessage(failureKind, { minor: person.age_band !== "adult", canOpenRepairs: false })));
    if (kind !== "microphone_blocked") { showFailure(kind); return; }
    void micGate.diagnose().then((allowed) => { if (allowed) showFailure("microphone_setup"); });
  }, idleCloseMs: wakeOpened ? WAKE_SESSION_IDLE_CLOSE_MS : null, turnSchedulerRef: side.turnSchedulerRef, liveVoiceActiveRef: side.liveVoiceActiveRef, pendingSpeechRef: side.pendingSpeechRef, activeTurnRef: side.activeTurnRef, cancelRun: aui.thread.cancelRun, voiceBargeIn: true, isSpeaking: side.isSpeaking, speakingEndedAt: side.speakingEndedAt, speechFailed: side.speechFailed });
  const statusReady = useChatAvailability() === "ready";
  const sttInstalled = side.sttInstalled;
  const prepareCall = side.prepareCall;
  // Issue 275: a call after 30 idle minutes starts a fresh chat; if that check fails the call still opens on the current one.
  const openCall = useCallback(() => { if (!statusReady || !sttInstalled) return; void prepareCall().catch(() => undefined).then(() => { setWakeOpened(true); void requestMic(); }); }, [prepareCall, requestMic, statusReady, sttInstalled]);
  useEffect(() => { registerCall(openCall); return () => registerCall(null); }, [openCall, registerCall]);
  // COMP-05: work running in the background for this companion shows on the avatar.
  const work = useQuery({ queryKey: ["companion-job-signals", companionId], queryFn: () => api.companionActivity(companionId), enabled: !!companionId, refetchInterval: 15_000 });
  const jobs = useMemo(() => companionJobSignals(work.data?.activity ?? []), [work.data]);
  const signals = useCompanionSignals({ personId, messages: messages as never, running, ...jobs, isSpeaking: side.isSpeaking || (voiceOpen && session.mode === "speaking"), listening: voiceOpen && session.mode === "listening" || dictating });
  const mode: StageMode = voiceOpen ? (session.mode === "listening" ? "listening" : session.mode === "speaking" ? "speaking" : "thinking") : signals.wanted.listening ? "listening" : signals.wanted.speaking ? "speaking" : signals.wanted.working ? "working" : signals.wanted.thinking ? "thinking" : "idle";
  const stateWord = status === "ready" ? (voiceOpen ? "On a call" : signals.wanted.needs_you ? "Needs you" : mode === "idle" ? "Ready" : mode[0]!.toUpperCase() + mode.slice(1)) : engineDownReason(status);
  const runningTool = (last?.content as Array<{ type?: string; status?: string | { type?: string }; name?: string; toolName?: string }> | undefined)?.find((part) => (part.type === "tool-call" || part.type === "tool_call") && (typeof part.status === "string" ? part.status : part.status?.type) === "running");
  const workingLine = runningTool ? runningTool.name ?? runningTool.toolName ?? "Working" : undefined;
  const spoken = useSpokenReply(messages, side.turnSchedulerRef.current, voiceOpen || (side.ttsAvailable && side.readAloud));
  const history = ambientHistoryItems(messages, spoken);
  const pendingAssistant = [...messages].reverse().find((message) => message.role === "assistant" && (message as { status?: { type?: string } }).status?.type === "running");
  const pendingParts = (pendingAssistant?.content ?? []) as Array<{ type?: string; text?: string; toolName?: string; result?: unknown }>;
  const lastTextIndex = pendingParts.reduce((index, part, current) => part.type === "text" && part.text?.trim() ? current : index, -1);
  const pending = Boolean(pendingAssistant) && (lastTextIndex < 0 || pendingParts.slice(lastTextIndex + 1).some((part) => part.type === "tool-call" && part.result === undefined));
  const latestUserTexts = messages.filter((message) => message.role === "user").slice(-4).map((message) => assistantText(message as never) || String(message.content ?? ""));
  const pendingTool = [...pendingParts].reverse().find((part) => part.type === "tool-call" && part.result === undefined);
  const pendingTurnId = pendingAssistant?.metadata && typeof pendingAssistant.metadata === "object" ? (pendingAssistant.metadata as { custom?: { turnId?: string } }).custom?.turnId : undefined;
  const safetyMessage = pendingTurnId ? messages.find((message) => message.role === "assistant" && (message.metadata as { custom?: { turnId?: string } } | undefined)?.custom?.turnId === pendingTurnId) : undefined;
  const safetyFlagged = Boolean((safetyMessage?.metadata as { custom?: { safetyFlagged?: boolean } } | undefined)?.custom?.safetyFlagged);
  const thinkingIcon = pickThinkingIcon({ tool: pendingTool?.toolName, turns: latestUserTexts, safetyFlagged, band: person.age_band ?? "adult", viewerIsOwner: true }) ?? undefined;
  if (pending) history.push({ id: "pending-reply", role: "companion", content: <TypingIndicator icon={thinkingIcon} label={i18n._({ id: "Assistant is typing", message: "Assistant is typing" })} /> });
  const clipKey = mode === "idle" ? "idle" : mode;
  const characterState: StateId = clips?.[clipKey] ? clipKey : "idle";
  const mouth = useMemo(() => mouthStill ? { still: mouthStill, level: () => side.turnSchedulerRef.current?.readLevel() ?? 0 } : null, [mouthStill, side.turnSchedulerRef]);
  const packSpeech = usePackSpeech(!!pack);
  const faceOf = bot
    ? <RobotFace size="stage" color={(bot.face_color ?? "mint") as RobotFaceColor} night={bot.night ?? false} expression={(bot.online ? bot.state?.presence ?? bot.state?.activity ?? "idle" : "offline") as RobotFaceExpression} name={bot.name} />
    : pack
    ? <CompanionPackPlayer pack={pack.manifest as unknown as CompanionPackData} baseUrl={pack.url} state={packStateFor(mode)} tier="auto" speech={mode === "speaking" ? packSpeech : undefined} />
    : clips
    ? <CompanionAvatar name={companionName} clips={clips} size="fill" state={mouthStill && mode === "speaking" ? "speaking" : characterState} animated mouth={mouth} once={signals.once} />
    : still ? <img src={still} alt={companionName} className="h-full w-full object-contain" /> : <SeededAvatar name={companionName} seed={companionName} />;
  const character = <CueMotion>{faceOf}</CueMotion>;
  const callDisabled = status !== "ready" || !side.sttInstalled;
  const callReason = status !== "ready" ? engineDownReason(status) : !side.sttInstalled ? "Voice input is not installed. Install it in Settings to start a call." : undefined;
  const pageContext = useAmbientPageContext() ?? { app_id: "home", route: "/" };
  const quickActions = ambientQuickActionsForApp(pageContext.app_id);
  const voiceCard = voiceProblem ? <StatusCard kind="problem" title={i18n._({ id: "That did not work", message: "That did not work" })} line={voiceProblem} /> : null;
  const talk = voiceOpen
    ? <div className="flex flex-col gap-2">{voiceCard}{dictationProblem ? <StatusCard {...dictationProblem} /> : null}<p role="status" className="flex items-center justify-center gap-2 rounded-full bg-destructive/10 px-4 py-2 text-sm font-medium text-destructive"><span aria-hidden="true" className="size-2.5 rounded-full bg-destructive motion-safe:animate-pulse" />{i18n._({ id: "On a call with {name}", message: "On a call with {name}", values: { name: companionName } })}</p><div className="flex items-center justify-center gap-2"><TooltipIconButton tooltip={i18n._({ id: "Mute microphone", message: "Mute microphone" })} aria-label={i18n._({ id: "Mute microphone", message: "Mute microphone" })} aria-pressed={session.muted} onClick={session.onToggleMute}><MicIcon aria-hidden="true" /></TooltipIconButton><Button type="button" variant="destructive" aria-label={i18n._({ id: "End the call", message: "End the call" })} onClick={session.onEnd}><PhoneIcon aria-hidden="true" />{i18n._({ id: "End call", message: "End call" })}</Button></div></div>
    : <div className="flex flex-col gap-3">{voiceCard}{dictationProblem ? <StatusCard {...dictationProblem} /> : null}{phone ? <div className="flex justify-end"><Button type="button" variant="outline" size="sm" aria-label={i18n._({ id: "Close {name}", message: "Close {name}", values: { name: companionName } })} onClick={onClose}><CloseIcon aria-hidden="true" />{i18n._({ id: "Close", message: "Close" })}</Button></div> : null}{history.length ? null : <Suggestions suggestions={quickActions} selectedSuggestion={null} cycle={0} variant="list" onSuggestion={(suggestion) => { const prompt = ambientQuickActionPrompt(suggestion); if (prompt) ask(prompt); }} />}<div className="flex items-center gap-2"><div className="min-w-0 flex-1" title={i18n._({ id: "The microphone writes a transcript in the talk box. Use Call for a live voice conversation.", message: "The microphone writes a transcript in the talk box. Use Call for a live voice conversation." })}><TalkPill placeholder={i18n._({ id: "Talk to {name}...", message: "Talk to {name}...", values: { name: companionName } })} /></div><Button type="button" aria-label={callDisabled ? `Call ${companionName}, unavailable: ${callReason}` : `Call ${companionName}`} title={callReason} disabled={callDisabled} onClick={openCall}><PhoneIcon aria-hidden="true" /></Button></div></div>;
  const help = micGate.problem ? micHelp(micGate.problem) : null;
  return <><CompanionStage name={companionName} stateWord={stateWord} mode={mode} character={character} history={history.length ? history : undefined} historyLabel={i18n._({ id: "Conversation with {name}", message: "Conversation with {name}", values: { name: companionName } })} workingLine={workingLine} actions={bot ? [{ id: "find-me", label: i18n._({ id: "Find me", message: "Find me" }), onSelect: findMe, disabled: finding }] : undefined} talk={talk} showHeader={false} /><Dialog open={micGate.problem !== null} onOpenChange={(open) => { if (!open) micGate.dismiss(); }}><DialogContent aria-label={i18n._({ id: "Microphone help", message: "Microphone help" })}>{help ? <><DialogHeader><DialogTitle>{help.title}</DialogTitle><DialogDescription>{help.cause}</DialogDescription></DialogHeader>{help.steps.length ? <ol className="list-decimal space-y-1 pl-5 text-sm">{help.steps.map((step) => <li key={step}>{step}</li>)}</ol> : null}<DialogFooter><Button variant="outline" onClick={micGate.dismiss}>{i18n._({ id: "Close", message: "Close" })}</Button><Button onClick={() => void micGate.request()}>{micGate.problem === "safari_ask" ? i18n._({ id: "Continue", message: "Continue" }) : i18n._({ id: "Try again", message: "Try again" })}</Button></DialogFooter></> : null}</DialogContent></Dialog></>;
}

function StageCitationLink({ href, children, ...props }: React.ComponentProps<"a">) {
  const [open, setOpen] = useState(false);
  const sources = useContext(StageSourcesContext);
  const index = parseCitationHref(href);
  const source = index ? sources[index - 1] : undefined;
  if (source) return <><Citation index={index! - 1} source={{ domain: source.domain, title: source.title, href: source.url, detail: source.detail }} open={open} onOpenChange={setOpen} /></>;
  return <a href={href} {...props}>{children}</a>;
}

export function useAmbientCompanionPane({ person, companionName, companionId, avatar, clips, still, mouthStill, pack, bot, action, incognito, state, onStateChange, onContinue, side, onRing, wake }: {
  wake?: AmbientWakeIndicator;
  person: Roster; companionName: string; companionId: string; avatar: ReactNode; clips?: CompanionClips; still?: string; pack?: AvatarPack | null; mouthStill?: string | null; bot?: DeviceInfo; action?: { label: string; onClick: () => void }; incognito: boolean;
  state: AmbientPaneState; onStateChange: (state: AmbientPaneState) => void;
  onContinue: (id: string) => void; onRing: (ring: AmbientRing | undefined) => void;
  side: ReturnType<typeof useSideChat>;
}) {
  const coordinatedSheets = useSheetCoordinator();
  const navigate = useNavigate();
  const location = useLocation();
  const params = new URLSearchParams(location.search);
  const [tab, setTab] = useState(() => params.get("tab") === "tasks" ? "tasks" : "activity");
  const chatSwitch = useChatCompanionSwitch();
  const switchStills = useCompanionStills(chatSwitch?.choices.map(({ id }) => id) ?? []);
  useEffect(() => { if (params.get("tab") === "tasks" && (params.get("companion") === companionId || location.pathname === `/companions/${encodeURIComponent(companionId)}`)) { setTab("tasks"); if (!state.open) onStateChange({ ...state, open: true }); } }, [location.pathname, location.search, companionId, state, onStateChange]);
  // Rule 12 step 11: an old Code link to the Terminal or Notes tab lands here as ?tab=code-terminal; open the pane on that workspace tab.
  const codeTab = /^code-[a-z]+$/.test(params.get("tab") ?? "") ? params.get("tab")! : null;
  const phoneForCode = useIsPhoneLayout(); // on a phone the tab opens in the chat header's drawer instead (useCodeLinkTab)
  useEffect(() => { if (codeTab && !phoneForCode) { setTab(codeTab); if (!state.open) onStateChange({ ...state, open: true }); } }, [codeTab]); // eslint-disable-line react-hooks/exhaustive-deps -- opens once per link
  const [openError, setOpenError] = useState(false);
  const [paneProblem, setPaneProblem] = useState("");
  const [finding, setFinding] = useState(false);
  const askQueueRef = useRef<ReturnType<typeof createAmbientAskQueue> | null>(null);
  if (!askQueueRef.current) askQueueRef.current = createAmbientAskQueue();
  const register = useCallback((actions: Pick<AmbientPaneControl, "ask"> | null) => askQueueRef.current?.register(actions), []);
  const openCompanionPane = useCallback(() => {
    coordinatedSheets.show("companion");
    setTab("companion");
    onStateChange({ ...state, open: true });
  }, [coordinatedSheets, onStateChange, state]);
  const ask = useCallback((text: string) => {
    if (!text.trim()) return;
    openCompanionPane();
    askQueueRef.current?.ask(text);
  }, [openCompanionPane]);
  const newChat = useCallback(() => { openCompanionPane(); setOpenError(false); side.newSideChat(); }, [openCompanionPane, side]);
  const load = useCallback((id: string) => { openCompanionPane(); setOpenError(false); void side.openConversation(id).then((loaded) => { if (!loaded) setOpenError(true); }); }, [openCompanionPane, side]);
  const continueInChat = useCallback(() => { openCompanionPane(); setPaneProblem(""); void side.handOff().then((id) => { if (id) onContinue(id); }).catch(() => setPaneProblem(i18n._({ id: "Could not continue this side chat. Try again.", message: "Could not continue this side chat. Try again." }))); }, [onContinue, openCompanionPane, side]);
  const findMe = useCallback(async () => {
    if (!bot || finding) return;
    setFinding(true);
    setPaneProblem("");
    try { await api.findRobot(bot.id); notify.success(bot.online ? `${bot.name} is chirping` : `Queued for when ${bot.name} is back`); }
    catch { setPaneProblem(i18n._({ id: "Could not reach {name}. Try again.", message: "Could not reach {name}. Try again.", values: { name: bot.name } })); }
    finally { setFinding(false); }
  }, [bot, finding]);
  const conversations = useQuery({
    queryKey: ["ambient-side-conversations", person.id, companionId, bot?.id ?? null],
    queryFn: () => api.conversationList(undefined, undefined, "include", "all"),
    enabled: state.open && tab === "history",
  });
  const feed = useActivityFeed(state.open && tab === "activity");
  const companionItems = useMemo(() => companionActivityItems(feed.items, companionId), [feed.items, companionId]);
  const companionGroups = useMemo(() => groupByDay(companionItems), [companionItems]);
  const files = useQuery({ queryKey: ["ambient-companion-files", person.id], queryFn: () => api.library({ owner: "me", sort: "newest", limit: 20 }), enabled: state.open && tab === "files" });
  const errands = useQuery({ queryKey: ["errands"], queryFn: api.errands, enabled: state.open && tab === "tasks", refetchInterval: 30_000 });
  const schedules = useQuery({ queryKey: ["turn-schedules"], queryFn: api.turnSchedules, enabled: state.open && tab === "tasks", refetchInterval: 30_000 });
  const watches = useQuery({ queryKey: ["price-watches"], queryFn: api.priceWatches, enabled: state.open && tab === "tasks", refetchInterval: 30_000 });
  const taskRows = [
    ...(errands.data ?? []).filter((row) => row.companion_id === companionId && ["working", "waiting"].includes(row.status)).map((row) => ({ id: `errand:${row.id}`, at: row.created_at, title: row.goal, state: row.status, detail: row.question, answer: row.status === "waiting" && row.question ? row : null })),
    ...(schedules.data?.tasks ?? []).filter((row) => row.companion_id === companionId && row.state !== "cancelled").map((row) => ({ id: `schedule:${row.id}`, at: row.next_run ?? row.once_at ?? "", title: row.text, state: row.state, detail: row.next_run ? i18n._({ id: "Next run: {time}", message: "Next run: {time}", values: { time: row.next_run } }) : null, answer: null })),
    ...(watches.data ?? []).filter((row) => row.companion_id === companionId && ["watching", "confirming"].includes(row.status)).map((row) => ({ id: `watch:${row.id}`, at: row.checked_at ?? "", title: row.label ?? row.url, state: row.status, detail: row.price == null ? i18n._({ id: "Waiting for a price check", message: "Waiting for a price check" }) : i18n._({ id: "Current price: {currency} {price}", message: "Current price: {currency} {price}", values: { currency: row.currency ?? "", price: row.price } }), answer: null })),
  ].sort((a, b) => b.at.localeCompare(a.at));
  const [answering, setAnswering] = useState<string | null>(null);
  const [answerChoice, setAnswerChoice] = useState<Record<string, number>>({});
  const tasksTab = { id: "tasks", label: i18n._({ id: "Tasks", message: "Tasks" }), content: <section aria-label={i18n._({ id: "Companion tasks", message: "Companion tasks" })} className="flex flex-col gap-3 p-4">{taskRows.length ? taskRows.map((row) => <article key={row.id}><h3>{row.title}</h3><p>{workStateWords(row.state)}</p>{row.detail ? <p>{row.detail}</p> : null}{row.answer ? <><select aria-label={i18n._({ id: "Choose an answer", message: "Choose an answer" })} value={answerChoice[row.answer.id] ?? ""} onChange={(event) => setAnswerChoice({ ...answerChoice, [row.answer!.id]: Number(event.target.value) })}><option value="">{i18n._({ id: "Choose an answer", message: "Choose an answer" })}</option>{row.answer.choices.map((choice, index) => <option key={choice.url} value={index}>{choice.title}</option>)}</select><Button type="button" disabled={answering === row.answer.id || answerChoice[row.answer.id] === undefined} onClick={() => { const errand = row.answer!; setAnswering(errand.id); void api.answerErrand(errand.id, answerChoice[errand.id] ?? 0).then(() => errands.refetch()).finally(() => setAnswering(null)); }}>{i18n._({ id: "Answer", message: "Answer" })}</Button></> : null}</article>) : <p>{i18n._({ id: "No running or waiting tasks.", message: "No running or waiting tasks." })}</p>}</section> };
  const rows = useMemo(() => (conversations.data ?? []).filter((row) => {
    return row.companion_id === companionId && (bot ? row.device_id === bot.id : !row.device_id);
  }).sort((a, b) => (b.last_turn_at ?? b.created_at).localeCompare(a.last_turn_at ?? a.created_at)), [bot, companionId, conversations.data]);
  const activityGroups = [{ id: "conversations", label: i18n._({ id: "Conversations", message: "Conversations" }), items: rows.map((row) => {
    return { id: row.id, title: row.title || "New conversation", line: <span className="flex items-center gap-2"><Badge variant="secondary">{row.placement === "side" ? i18n._({ id: "Side chat", message: "Side chat" }) : i18n._({ id: "Chat", message: "Chat" })}</Badge><span>{formatRelative(row.last_turn_at ?? row.created_at)}</span></span>, action: <Button type="button" variant="ghost" size="sm" onClick={() => {
      if (row.placement === "side") load(row.id);
      else navigate(`/chat?conversation=${encodeURIComponent(row.id)}`);
    }}>{i18n._({ id: "Open", message: "Open" })}</Button> };
  }) }];
  const historyTab = { id: "history", label: i18n._({ id: "History", message: "History" }), content: conversations.isLoading || conversations.isError ? <AsyncState data={conversations.data} error={conversations.isError} isFetching={conversations.isFetching} onRetry={() => void conversations.refetch()} errorMessage={i18n._({ id: "Could not load conversations. Check your connection and try again.", message: "Could not load conversations. Check your connection and try again." })} loadingLabel={i18n._({ id: "Loading conversations", message: "Loading conversations" })}>{() => null}</AsyncState> : <ActivityFeed label={i18n._({ id: "{name} conversations", message: "{name} conversations", values: { name: companionName } })} groups={activityGroups} empty={<p>{i18n._({ id: "No conversations with {name} yet.", message: "No conversations with {name} yet.", values: { name: companionName } })}</p>} /> };
  const toggleReadAloud = () => { const next = !side.readAloud; side.setReadAloud(next); setPaneProblem(next && !side.ttsAvailable ? i18n._({ id: "Read aloud is unavailable because voice output is not ready. Check Voice settings and try again.", message: "Read aloud is unavailable because voice output is not ready. Check Voice settings and try again." }) : ""); };
  const paneCard = paneProblem ? <StatusCard kind="problem" title={i18n._({ id: "That did not work", message: "That did not work" })} line={paneProblem} /> : null;
  const ReadIcon = side.readAloud ? SpeakerIcon : SpeakerOffIcon;
  const settingsTab = { id: "settings", label: i18n._({ id: "Customize", message: "Customize" }), content: <>{paneCard}<div className="flex items-center justify-between gap-3 px-4 py-3"><span>{i18n._({ id: "Read replies aloud", message: "Read replies aloud" })}</span><TooltipIconButton tooltip={side.readAloud ? "Turn off read replies aloud" : "Read replies aloud"} aria-label={i18n._({ id: "Read replies aloud", message: "Read replies aloud" })} aria-pressed={side.readAloud} onClick={toggleReadAloud}><ReadIcon aria-hidden="true" /></TooltipIconButton></div><CompanionSettings person={person} companionId={companionId} bot={bot} /></> };
  const activityTab = { id: "activity", label: i18n._({ id: "Activity", message: "Activity" }), content: <ActivityFeed label={i18n._({ id: "Companion activity", message: "Companion activity" })} density="compact" groupByDay groups={companionGroups.map((group) => ({ id: group.key, label: group.heading, items: group.items.map((item) => ({ id: item.id, title: item.title, kind: item.source === "notice" && item.typeId === "memory.updated" ? "memory" : item.kind, tone: item.state === "attention" ? "needs_you" as const : item.state === "making" ? "working" as const : item.state === "done" ? "done" as const : "plain" as const, time: formatRelative(item.at) })) }))} collapseKinds={[{ kind: "memory", label: (n) => i18n._({ id: "Remembered {n} things", message: "Remembered {n} things", values: { n } }) }]} maxPerDay={8} empty={feed.activity.isLoading ? i18n._({ id: "Loading activity", message: "Loading activity" }) : <p>{i18n._({ id: "No activity from this companion yet.", message: "No activity from this companion yet." })}</p>} /> };
  const filesTab = { id: "files", label: i18n._({ id: "Files", message: "Files" }), content: <section aria-label={i18n._({ id: "Recent files", message: "Recent files" })} className="flex flex-col gap-3 p-4">{companionId ? <CompanionMadeFiles companionId={companionId} companionName={companionName} /> : null}<h3 className="text-section font-semibold">{i18n._({ id: "Your recent files", message: "Your recent files" })}</h3>{files.isLoading ? <p>{i18n._({ id: "Loading files", message: "Loading files" })}</p> : (files.data?.items ?? []).filter((item) => item.owner.id === person.id).map((item) => <Link key={item.id} to={`/files?file=${encodeURIComponent(item.id)}`}>{item.name}</Link>)}</section> };
  const roomLine = bot ? (bot.online ? bot.area ? `In the ${bot.area.toLowerCase()}${bot.state?.battery_level != null ? `, on battery ${formatUnit(bot.state.battery_level, "percent")}` : bot.state?.on_battery === false ? ", plugged in" : ""}` : "Online" : `Offline since ${formatTime(bot.lastSeenAt ?? bot.createdAt, { hour: "numeric", minute: "2-digit" })}`) : undefined;
  const paneTitle = companionName;
  const selectedChoice = chatSwitch?.choices.find(({ id }) => id === chatSwitch.activeId);
  const pickerChoices = chatSwitch && !chatSwitch.temporary ? [
    ...(chatSwitch.choices.some(({ id }) => id === "default") ? [] : [{ id: "default", name: "MaiPai", tagline: "No character", portrait: null }]),
    ...chatSwitch.choices,
  ].map((choice) => ({ value: choice.id, label: choice.id === "default" ? "MaiPai" : choice.name, imageUrl: companionImageUrl(choice.portrait, switchStills[choice.id]), seed: choice.id, description: choice.tagline, ...(choice.id === "default" ? { hint: "Standard assistant" } : {}) })) : undefined;
  const companionPickerHeader = pickerChoices && chatSwitch ? <ChatHeader name={selectedChoice?.name ?? (chatSwitch.activeId === "default" ? "MaiPai" : companionName)} media={<SeededAvatar name={selectedChoice?.name ?? companionName} seed={chatSwitch.activeId ?? "default"} />} identityChoices={pickerChoices} identityValue={chatSwitch.activeId ?? undefined} onIdentityChange={(value) => { void chatSwitch.onChange(value === "default" ? null : value); }} identityLabel={i18n._({ id: "Change companion", message: "Change companion" })} identityIntro={i18n._({ id: "Earlier messages keep their original speaker.", message: "Earlier messages keep their original speaker." })} identitySearchLabel={i18n._({ id: "Search companions", message: "Search companions" })} identitySearchPlaceholder={i18n._({ id: "Search companions", message: "Search companions" })} pinPickerFooter identityOpensPicker identityNotice={chatSwitch.notice} identityFooter={<><DropdownMenuItem asChild><Link to={`/companions/${encodeURIComponent(chatSwitch.activeId ?? "default")}`}>{i18n._({ id: "View profile", message: "View profile" })}</Link></DropdownMenuItem><DropdownMenuItem asChild><Link to="/companions">{i18n._({ id: "Manage companions", message: "Manage companions" })}</Link></DropdownMenuItem><DropdownMenuItem asChild><Link to="/companions/create">{i18n._({ id: "Add companion", message: "Add companion" })}</Link></DropdownMenuItem></>} /> : null;
  const companionTab = { id: "companion", label: i18n._({ id: "Talk", message: "Talk" }), content: companionId ? <>{companionPickerHeader}{paneCard}{openError ? <p role="alert">{i18n._({ id: "Could not open that conversation. Check your connection and try again.", message: "Could not open that conversation. Check your connection and try again." })}</p> : null}{roomLine ? <p className="px-4 py-2 text-sm text-muted-foreground">{roomLine}</p> : null}<SideChat companionId={companionId} person={person} companionName={companionName} clips={clips} still={still} mouthStill={mouthStill} pack={pack} bot={bot} incognito={incognito} onRing={onRing} register={register} registerCall={(start) => askQueueRef.current?.registerCall(start)} side={side} ask={ask} finding={finding} findMe={findMe} onClose={() => onStateChange({ ...state, open: false })} /></> : null };
  return { open: state.open, onOpenChange: (open: boolean) => { if (open) coordinatedSheets.show("companion"); else coordinatedSheets.close("companion"); onStateChange({ ...state, open }); }, pinned: state.pinned, onPinnedChange: (pinned: boolean) => onStateChange({ ...state, pinned }), openCompanionPane, companionTab, tabs: [activityTab, filesTab, settingsTab, tasksTab, historyTab], overflowTabs: ["tasks", "history"], activeTab: tab, onActiveTabChange: (next: string) => { if (next === "tasks") window.dispatchEvent(new Event(AMBIENT_DONE_CLEARED_EVENT)); setTab(next); }, title: paneTitle, control: { ask, newChat, load, continueInChat, startCall: () => { openCompanionPane(); askQueueRef.current?.startCall(); } } satisfies AmbientPaneControl, headerActions: <>{wake ? <Button type="button" variant="ghost" size="icon-sm" aria-label={`${wake.listening}. Turn off`} title={`${wake.listening}. Turn off`} onClick={wake.onTurnOff}><MicIcon aria-hidden="true" /></Button> : null}{action ? <Button type="button" variant="ghost" size="icon-sm" onClick={action.onClick}>{action.label}</Button> : null}<Button type="button" variant="ghost" size="icon-sm" aria-label={i18n._({ id: "New conversation", message: "New conversation" })} title={i18n._({ id: "New conversation", message: "New conversation" })} onClick={newChat}><PlusIcon aria-hidden="true" /></Button><Button type="button" variant="ghost" size="icon-sm" aria-label={i18n._({ id: "Continue in Chat", message: "Continue in Chat" })} title={i18n._({ id: "Continue in Chat", message: "Continue in Chat" })} onClick={continueInChat}><ContinueIcon aria-hidden="true" /></Button></>, avatar, pinLabel: "Pin pane", closeLabel: "Close pane", label: i18n._({ id: "{name} companion pane", message: "{name} companion pane", values: { name: companionName } }) };
}
