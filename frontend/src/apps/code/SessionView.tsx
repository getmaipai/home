// CODE-APP-01 and CODE-TIER-04: one session. The header (kit chat-header) carries the title, the state and the tier control; the transcript, the held
// request and queue cards, the composer and its one status line fill the middle; Changes, Files, Terminal and Plan are tabs of the kit right pane
// (pinned open on a wide screen, a sheet on a phone).
import { BackgroundTasks } from "@/apps/code/BackgroundTasks";
import { sendApproval } from "./approvalAnswer";
import { useSelfEditConfirm } from "./useSelfEditConfirm";
import { ComputerNotice } from "./ComputerNotice";
import { InThreadTop } from "./InThreadTop";
import { i18n } from "@lingui/core";
import { RouteFallback } from "@/shell/RouteFallback";
import { Suspense, useCallback, useEffect, useRef, useState } from "react";
import { lazyNamed } from "@/shell/lazyNamed";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "react-router-dom";
import { useBreakpoint } from "@maipai/ui/src/hooks/useBreakpoint";
import { ChatHeader } from "@maipai/ui/src/elements/chat-header";
import { ChatWorkspaceFooter } from "@/shell/ChatWorkspaceFooter";
import { setEmbeddedThread } from "@/shell/chatWorkspacePane";
import { RightPane } from "@maipai/ui/src/elements/right-pane";
import { TierChip, TierSegment, type TierId } from "@maipai/ui/src/elements/tier-segment";
import { EmptyState } from "@maipai/ui/src/primitives/EmptyState";
import { Button } from "@maipai/ui/src/ui/button";
import { getIcon } from "@maipai/ui/src/icons";
import { ApiError } from "@/lib/api";
import { unsettled, withPending, type PendingMessage } from "./threadWindow";
import { codeApi, type CodeMessage, type CodeSession, type CodeTier, type CodeAttachment } from "./codeApi";
import { getPick, pickChangeForSend } from "@/shell/composer/composerPick";
import { waitingWords } from "./codeWords";
import { mergeMessages, pollCursor, refreshWindow, type TranscriptWindow, TRANSCRIPT_PAGE } from "./transcriptWindow";
import { activityLine } from "./codeActivity";
import { freeSlotWords, stopWords, canResume, elapsedWords, isBusy, queuedWords, stageOf, stateWord, tierWord } from "./codeTranscript";
import { CODE_ENVIRONMENTS_KEY, CODE_SESSIONS_KEY, CODE_TIERS_KEY, tierOptions } from "./NewSession";
import { PermissionSheet } from "./PermissionSheet";
import { OPEN_SESSION_ALLOWANCES_EVENT } from "@/shell/workspacePaneSignal";
import { NewSessionChoices } from "./NewSessionChoices";
import { Dialog, DialogContent } from "@maipai/ui/src/ui/dialog";
// BUNDLE-SPLIT-01: the terminal library loads only when the Terminal switch opens.
const TerminalPane = lazyNamed(() => import("./TerminalPane"), "TerminalPane");
import { ToggleGroup, ToggleGroupItem } from "@maipai/ui/src/ui/toggle-group";
import { useCodingPanel } from "./useCodingPanel";
import { Stack } from "./layout";
import { codeErrorLine, pollDelay } from "./codeShared";
import { PLAN_GO_AHEAD } from "./PlanChoices";
import { CodeThread } from "./CodeThread";
import { OPEN_FILE_EVENT } from "./openFile";
import { requestOpenWorkspaceChanges } from "@/shell/workspacePaneSignal";
import { useCodeReadiness } from "./useCodeReadiness";
import { ChatComposerNoticeContext } from "@/apps/chat/chatThreadContexts";
import { useSessionStream } from "./useSessionStream";
import { ProgressIcon, useProgressButton } from "@/apps/progress/useProgressButton";
import { StatusIndicator } from "@maipai/ui/src/ui/status";
import { OPEN_PROGRESS_EVENT } from "@/apps/progress/progressEvents";

const TerminalIcon = getIcon("terminal");
const ChatIcon = getIcon("message-circle");
/** W2-E: how many messages the transcript opens on; earlier pages load in chunks of the same size. */

/** A plain chat's turns (the ones before the hand-off) as transcript messages, so one thread shows the whole conversation: the person's words, then the companion's answer marked as the companion's. */
export function leadingMessages(turns: readonly { id: string; userText: string; replyText: string; createdAt: string; code_session?: unknown }[], companionId: string): CodeMessage[] {
  // A turn id "coding:<session>:<seq>" is the session's own transcript mirrored into the chat; the thread already draws it from the session, so it never leads.
  return turns.filter((t) => !t.code_session && !t.id.startsWith("coding:")).flatMap((t, i): CodeMessage[] => [
    { id: `lead-${t.id}-u`, seq: -1000 + i * 2, role: "user", created_at: t.createdAt, parts: [{ type: "text", text: t.userText }] },
    ...(t.replyText ? [{ id: `lead-${t.id}-a`, seq: -999 + i * 2, role: "agent" as const, created_at: t.createdAt, parts: [{ type: "text" as const, text: t.replyText, author: { kind: "companion" as const, id: companionId } }] }] : []),
  ]);
}

/** `embedded`: the chat page already draws the header and the workspace pane, so only the thread and its composer are drawn, led by the chat turns `lead`. */
/** When the running line's timer starts: the latest message in the thread (time on this step), so a session left over from long ago never shows a clock of hours. A step older than 30 minutes shows no clock. */
export function stageStart(list: readonly { created_at: string }[], now: number): number | undefined {
  const last = list.at(-1);
  const at = last ? Date.parse(last.created_at) : now;
  return Number.isFinite(at) && now - at < 30 * 60_000 ? at : undefined;
}

export function SessionView({ id, onOpenSessions, embedded = false, lead = [] }: { id: string; onOpenSessions?: () => void; embedded?: boolean; lead?: readonly CodeMessage[] }) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const phone = useBreakpoint().tier === "phone";
  // P2-T5-F1: the shared session stream refreshes the view; only a stream that cannot connect falls back to polling.
  const [streamFallback, setStreamFallback] = useState(false);
  const view = useQuery({ queryKey: ["code-session", id], queryFn: () => codeApi.view(id), retry: false, refetchInterval: (q) => !streamFallback ? false : q.state.data && isBusy(q.state.data.session.state) ? 1000 : pollDelay({ hidden: typeof document !== "undefined" && document.hidden, failures: q.state.errorUpdateCount }, 6000), refetchIntervalInBackground: true });
  // W2-E: the transcript opens on its last TRANSCRIPT_PAGE messages. The window lives in this one cache entry: earlier pages prepend into it, polling appends, and a refetch keeps what was loaded.
  const messages = useQuery({ queryKey: ["code-messages", id], queryFn: async () => {
    const page = await codeApi.messagePage(id, undefined, TRANSCRIPT_PAGE);
    return refreshWindow(queryClient.getQueryData<TranscriptWindow>(["code-messages", id]), { messages: page.messages, hasEarlier: page.has_earlier });
  }, retry: false, refetchInterval: () => streamFallback ? 1000 : false });
  const onStreamMessage = useCallback((message: import("./codeApi").CodeMessage) => {
    queryClient.setQueryData<TranscriptWindow>(["code-messages", id], (old) => old ? { ...old, messages: mergeMessages(old.messages, [message]) } : old);
  }, [id, queryClient]);
  const reportStreamFallback = useCallback((enabled: boolean) => setStreamFallback(enabled), []);
  useSessionStream(id, messages.data?.messages.at(-1)?.seq ?? 0, onStreamMessage, reportStreamFallback, messages.data !== undefined);
  const [loadingEarlier, setLoadingEarlier] = useState(false);
  const [surface, setSurface] = useState<"chat" | "terminal">("chat");
  // A session opens on its chat, whatever the last one was left on.
  useEffect(() => { setSurface("chat"); }, [id]);
  useEffect(() => { if (!embedded) return; setEmbeddedThread(id); return () => setEmbeddedThread(null); }, [embedded, id]);
  // CODE-NOTIFY-01: the alert opens this screen, so the card that waits is brought to the middle once per opening. After that the scroll belongs to the person.
  const threadBox = useRef<HTMLDivElement | null>(null);
  const scrolledFor = useRef<string | null>(null);
  useEffect(() => {
    if (scrolledFor.current === id || !messages.data) return;
    const box = threadBox.current;
    if (!box) return;
    // A card folded inside a collapsed row only reaches the page once it is opened, so watch for it rather than guessing from the data.
    let watcher: MutationObserver | null = null;
    const settle = () => {
      const cards = box.querySelectorAll('[data-waiting="true"]');
      const newest = cards.length ? cards[cards.length - 1] : null;
      if (!newest) return; // nothing waits yet; the next paint tries again
      scrolledFor.current = id;
      // Only the transcript scrolls: scrollIntoView also moves the page shell and pushes the session header out of view.
      const viewport = newest.closest('[data-slot="aui_thread-viewport"]');
      if (viewport) {
        // CODE-UI-04: a card pinned above the box is always in view, so the transcript goes to its newest lines (the context of the ask).
        if (newest.closest('[data-slot="aui_composer-queue"]')) viewport.scrollTo?.({ top: viewport.scrollHeight });
        else {
          const card = newest.getBoundingClientRect(), view = viewport.getBoundingClientRect();
          viewport.scrollTo?.({ top: viewport.scrollTop + (card.top - view.top) - (view.height - card.height) / 2 });
        }
      }
      watcher?.disconnect(); // done for this opening
    };
    watcher = new MutationObserver(settle);
    watcher.observe(box, { childList: true, subtree: true });
    settle();
    return () => watcher?.disconnect();
  }, [id, messages.data]);
  // W2-E: walk back through a long transcript one page at a time; each click prepends the page before the oldest message now shown.
  const loadEarlier = useCallback(async () => {
    const current = queryClient.getQueryData<TranscriptWindow>(["code-messages", id]);
    setLoadingEarlier(true);
    try {
      const page = await codeApi.messagePage(id, current?.messages[0]?.seq, TRANSCRIPT_PAGE);
      queryClient.setQueryData<TranscriptWindow>(["code-messages", id], (old) => ({ messages: mergeMessages(old?.messages ?? [], page.messages), hasEarlier: page.has_earlier }));
    } finally { setLoadingEarlier(false); }
  }, [id, queryClient]);
  const progress = useProgressButton(embedded ? null : { kind: "coding", id });
  const tiers = useQuery({ queryKey: CODE_TIERS_KEY, queryFn: codeApi.tiers, retry: false });
  const [notices, setNotices] = useState<{ text: string }[]>([]);
  const [maxNext, setMaxNext] = useState(false);
  // CODE-UI-04: the chat fills the page; the changes panel opens beside it from Changes or a changed file, and Close puts it away.
  const [paneOpen, setPaneOpen] = useState(false);
  const [paneTab, setPaneTab] = useState("changes");
  /** W3-G: the "Runs in" sheet, open from the header. */
  const [permissionsOpen, setPermissionsOpen] = useState(false);
  useEffect(() => { if (!embedded) return; const open = () => setPermissionsOpen(true); window.addEventListener(OPEN_SESSION_ALLOWANCES_EVENT, open); return () => window.removeEventListener(OPEN_SESSION_ALLOWANCES_EVENT, open); }, [embedded]);
  const [newOpen, setNewOpen] = useState(false);
  // W1-E: the file a row of the transcript's files-changed strip pointed at, kept so the Changes tab opens there.

  const [pinned, setPinned] = useState(true);
  useEffect(() => { if (embedded) return; const open = (event: Event) => { if ((event as CustomEvent<{ sessionId: string }>).detail.sessionId === id) { setPaneTab("files"); setPaneOpen(true); } }; window.addEventListener(OPEN_FILE_EVENT, open); return () => window.removeEventListener(OPEN_FILE_EVENT, open); }, [embedded, id]);
  // PREP-51: the header button and /todo open the Progress tab; in an embedded thread the shell owns the pane.
  useEffect(() => { if (embedded) return; const open = () => { setPaneTab("progress"); setPaneOpen(true); }; window.addEventListener(OPEN_PROGRESS_EVENT, open); return () => window.removeEventListener(OPEN_PROGRESS_EVENT, open); }, [embedded]);
  const environments = useQuery({ queryKey: CODE_ENVIRONMENTS_KEY, queryFn: codeApi.environments, retry: false, enabled: view.data?.session.environment_id?.startsWith("cenv-pc") === true });
  const tree = useQuery({ queryKey: ["code-tree", id, view.data?.session.last_activity_at], queryFn: () => codeApi.tree(id), retry: false, enabled: view.data !== undefined });
  const [now, setNow] = useState(() => Date.now());
  const readiness = useCodeReadiness(true, view.data?.session.state);
  const ready = useQuery({ queryKey: ["code-ready"], queryFn: codeApi.ready, retry: false, enabled: false });
  const own = messages.data?.messages ?? [];
  // Where a chat became a coding chat: the session's own notice when it has one, else one line made here, right after the plain turns.
  const attached: CodeMessage[] = embedded && !own.some((m) => m.role === "system" && m.parts.some((p) => p.type === "notice")) ? [{ id: `attached-${id}`, seq: -1, role: "system", created_at: own[0]?.created_at ?? new Date(0).toISOString(), parts: [{ type: "notice", text: "" }] }] : [];
  // Only the turns from before the work started; the chat's own copy of what the session did is already in the session.
  const before = lead.filter((m) => own.length === 0 || Date.parse(m.created_at) < Date.parse(own[0]!.created_at));
  // P2-T5-F2: what the person just sent is drawn at once; the hub's copy replaces it when it arrives.
  const [pending, setPending] = useState<PendingMessage[]>([]);
  useEffect(() => { if (pending.length > 0) { const open = unsettled(messages.data?.messages ?? [], pending); if (open.length !== pending.length) setPending(open); } }, [messages.data, pending]);
  const list = [...before, ...attached, ...withPending(own, pending)].filter((m) => !m.parts.every((p) => p.type === "usage"));
  const panel = useCodingPanel(id, list);
  const { tabs, openChanges } = panel;
  const session = view.data?.session;
  const state = session?.state;
  const busyNow = state ? isBusy(state) : false;
  useEffect(() => { if (!busyNow) return; setNow(Date.now()); const timer = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(timer); }, [busyNow]);
  const lastPart = list[list.length - 1]?.parts[list[list.length - 1]!.parts.length - 1];
  const stoppedCode = lastPart?.type === "stopped" ? lastPart.code : undefined;
  const failed = state === "failed" || state === "blocked" || (!busyNow && lastPart?.type === "stopped" && lastPart.reason === "error");
  const { refetch: checkReady } = ready;
  // Warm the sandbox when the session opens: the first message then pays no sandbox start (best effort, nothing waits on it).
  useEffect(() => { void codeApi.warm(id); }, [id]);
  useEffect(() => { if (failed) void checkReady(); }, [failed, checkReady]);
  useEffect(() => { if (state && !isBusy(state)) setMaxNext(false); }, [state]);
  // W2-E: while the session works, only the tail from pollCursor() is fetched and merged.
  useEffect(() => {
    if (!busyNow || !streamFallback) return;
    const timer = setInterval(() => {
      const held = queryClient.getQueryData<TranscriptWindow>(["code-messages", id]);
      if (!held) return;
      void codeApi.messagesAfter(id, pollCursor(held.messages)).then((tail) => {
        queryClient.setQueryData<TranscriptWindow>(["code-messages", id], (old) => (old ? { ...old, messages: mergeMessages(old.messages, tail) } : old));
      }).catch(() => { /* the next tick tries again */ });
    }, 1000);
    return () => clearInterval(timer);
  }, [busyNow, id, queryClient, streamFallback]);
  // The last rows can land as the session stops working, so the newest page is read once more then.
  useEffect(() => { if (state && !isBusy(state)) void queryClient.invalidateQueries({ queryKey: ["code-messages", id] }); }, [state, id, queryClient]);

  const [screenBusy, setScreenBusy] = useState(false);
  const [problem, setProblem] = useState("");
  const refresh = async () => { await Promise.all([queryClient.invalidateQueries({ queryKey: ["code-session", id] }), queryClient.invalidateQueries({ queryKey: ["code-messages", id] }), queryClient.invalidateQueries({ queryKey: CODE_SESSIONS_KEY })]); };
  const applyMode = async (mode: CodeSession["mode"]): Promise<boolean> => { let done = false; await run(async () => { await codeApi.setMode(id, mode, mode === "auto_edit" || mode === "full_access"); done = true; }, i18n._({ id: "Could not change that. Try again.", message: "Could not change that. Try again." })); return done; };
  const confirmMode = useSelfEditConfirm(applyMode);
  const run = async (action: () => Promise<unknown>, fallback: string) => {
    setProblem(""); setScreenBusy(true);
    try { await action(); await refresh(); } catch (error) { setProblem(codeErrorLine(error, fallback)); await refresh(); } finally { setScreenBusy(false); }
  };
  const send = (message: string, attachments?: CodeAttachment[]) => { const mark: PendingMessage = { id: `pending-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`, text: message, after: own.at(-1)?.seq ?? 0, at: new Date().toISOString() }; setPending((held) => [...held, mark]);
              let went = true; // a caller puts a pasted card back when the send did not go
              return run(async () => { try { const picked = pickChangeForSend(getPick(), session!); if (picked) await codeApi.setWorkerChoice(picked.route, id, picked.change).catch(() => undefined); await codeApi.send(id, message, attachments); } catch (error) { went = false; setPending((held) => held.filter((p) => p.id !== mark.id)); throw error; } }, i18n._({ id: "Could not send that. Try again.", message: "Could not send that. Try again." })).then(() => went); };

  if (view.isError) {
    const gone = view.error instanceof ApiError && view.error.status === 404;
    return <EmptyState icon="terminal" text={gone ? i18n._({ id: "That session was not found. It may have been deleted.", message: "That session was not found. It may have been deleted." }) : codeErrorLine(view.error, i18n._({ id: "Could not open this session. Try again.", message: "Could not open this session. Try again." }))} actionLabel={i18n._({ id: "Back to sessions", message: "Back to sessions" })} onAction={() => navigate("/apps/code")} />;
  }
  if (!session || !view.data) return null;
  const tier: CodeTier = session.tier ?? "standard";
  const onComputer = session.environment_id?.startsWith("cenv-pc") === true;
  const working = isBusy(session.state);
  const waiting = view.data.waiting;
  const queued = view.data.queued_messages;

  async function changeTier(next: TierId) {
    const was = working;
    await run(async () => {
      await codeApi.setTier(id, next);
      setNotices((current) => [...current, { text: i18n._({ id: "Switched to {tier}", message: "Switched to {tier}", values: { tier: tierWord(next) } }) }]);
      setMaxNext(next === "max" && was);
      await queryClient.invalidateQueries({ queryKey: CODE_TIERS_KEY });
    }, i18n._({ id: "You cannot use that level for coding. Pick another level.", message: "You cannot use that level for coding. Pick another level." }));
  }

  const useStandard = waiting?.offers_standard ? [{ label: i18n._({ id: "Use Standard for this message", message: "Use Standard for this message" }), onSelect: () => void run(() => codeApi.useStandard(id, waiting.turn_id), i18n._({ id: "That message is not waiting for Max any more.", message: "That message is not waiting for Max any more." })) }] : [];
  // PREP-61: the chat view of a coding session says nothing when it is at rest: no "Ready" and no facts line (the Working clock stays).
  const statusLine = waiting?.line ?? (session.state === "needs_you" ? waitingWords() : embedded && session.state === "idle" ? "" : stateWord(session.state));
  // One readiness state, one notice (useCodeReadiness): starting, not ready and paused speak through the composer notice alone; the free-slot line shows only while Coding is ready.
  const waitReason = (waiting as { reason?: string } | null)?.reason ?? "";
  const freeSlot = readiness.state === "ready" && waiting !== null && (!waiting.line || /^coding\..*sessions$/.test(waitReason));
  const quietNotices = [...notices.map((n) => n.text), ...(freeSlot ? [freeSlotWords()] : [])];
  // S5: only the newest page of a long transcript is loaded, so its counts would be too small; the line then says only when the session was last active.
  const activity = embedded && !busyNow ? null : activityLine({ messages: own, running: busyNow, state: session.state, now: busyNow ? now : Date.now(), lastActivityAt: session.last_activity_at, partial: messages.data?.hasEarlier === true });
  const [first, ...rest] = tabs;
  const pane = <RightPane open={paneOpen} onOpenChange={setPaneOpen} pinned={phone ? false : pinned} onPinnedChange={setPinned} companionTab={first!} tabs={rest} activeTab={paneTab} onActiveTabChange={setPaneTab} avatar={null} pinLabel={i18n._({ id: "Keep open", message: "Keep open" })} closeLabel={i18n._({ id: "Close", message: "Close" })} label={i18n._({ id: "Session details", message: "Session details" })} />;

  return (
    <Stack row gap="none" data-slot="code-session" className="min-h-0 min-w-0 flex-1">
      <Stack gap="none" className="min-h-0 min-w-0 flex-1">
        {embedded ? null : <ChatHeader name={session.title} media={<TerminalIcon aria-hidden className="size-6" />} {...(phone && onOpenSessions ? { onMenu: onOpenSessions, menuControls: "code-sessions-sheet" } : {})}
          actions={<>
            {working ? <Button size="sm" variant="outline" onClick={() => void run(() => codeApi.stop(id), i18n._({ id: "Could not stop. Try again.", message: "Could not stop. Try again." }))}>{i18n._({ id: "Stop", message: "Stop" })}</Button> : null}
            {session.archived_at ? <Button size="sm" variant="outline" data-slot="code-unarchive" onClick={() => void run(() => codeApi.archive(id, false), i18n._({ id: "Could not unarchive this session. Try again.", message: "Could not unarchive this session. Try again." }))}>{i18n._({ id: "Unarchive", message: "Unarchive" })}</Button> : null}
            {progress ? <Button type="button" variant="ghost" size="icon" data-header-slot="progress" aria-label={progress.name} title={progress.name} onClick={progress.open}><ProgressIcon aria-hidden />{progress.waiting ? <StatusIndicator data-slot="progress-dot" status="degraded" ping={false} inline /> : null}</Button> : null}
            {!paneOpen || phone ? <Button size="sm" variant="ghost" onClick={() => setPaneOpen(true)}>{i18n._({ id: "Changes", message: "Changes" })}</Button> : null}
            {/* CODE-UI-04: the Chat and Terminal switch sits in the header, as in the references. */}
            {view.data.terminal_allowed ? <ToggleGroup type="single" variant="outline" size="sm" data-slot="code-surface" aria-label={i18n._({ id: "View", message: "View" })} value={surface} onValueChange={(next) => { if (next) setSurface(next as "chat" | "terminal"); }}>
              <ToggleGroupItem value="chat" aria-label={i18n._({ id: "Chat", message: "Chat" })}><ChatIcon aria-hidden /></ToggleGroupItem>
              <ToggleGroupItem value="terminal" aria-label={i18n._({ id: "Terminal", message: "Terminal" })}><TerminalIcon aria-hidden /></ToggleGroupItem>
            </ToggleGroup> : null}
          </>}
          end={<div className="flex flex-wrap items-center gap-2" data-slot="code-header-tier">
            {(tiers.data?.tiers.length ?? 0) > 1 ? <TierSegment value={tier} onValueChange={(next) => void changeTier(next)} tiers={tierOptions(tiers.data!.tiers)} presentation={phone ? "dropdown" : "segment"} density="compact" label={i18n._({ id: "Level", message: "Level" })} /> : <TierChip tier={tier} />}
            {maxNext ? <TierChip tier="max" label={i18n._({ id: "Max from the next message", message: "Max from the next message" })} /> : null}
          </div>} />}
        {surface === "terminal" && view.data.terminal_allowed ? <Suspense fallback={<RouteFallback variant="detail" />}><TerminalPane id={id} /></Suspense> : null}
        <Dialog open={newOpen} onOpenChange={setNewOpen}><DialogContent size="sm">{newOpen ? <NewSessionChoices session={session} computer={view.data.runs_on?.computer} speaker={view.data.speaker?.name} onClose={() => setNewOpen(false)} /> : null}</DialogContent></Dialog>
        {confirmMode.dialog}
        <PermissionSheet open={permissionsOpen} onOpenChange={setPermissionsOpen} session={session} isPhone={phone} />
        <div className={surface === "terminal" && view.data.terminal_allowed ? "hidden" : (embedded ? "flex min-h-0 flex-1 flex-col pb-(--phone-nav-offset)" : "flex min-h-0 flex-1 flex-col pb-[max(var(--phone-nav-offset),env(safe-area-inset-bottom,0px))]")} data-slot="code-thread" ref={threadBox}>
          {/* The command audit is written only for a paired computer (RULES 6a), so only there do admins see commands. */}
          {onComputer ? <InThreadTop box={threadBox}><ComputerNotice quiet={embedded} level={environments.data?.environments.find((e) => e.id === `computer:${session.environment_id!.slice("cenv-".length)}`)?.level} /></InThreadTop> : null}
          <BackgroundTasks sessionId={id} working={working} />
          <ChatComposerNoticeContext.Provider value={readiness.notice}>
          <CodeThread embedded={embedded} messages={list} tiers={tiers.data?.tiers ?? ["standard"]} tree={tree.data?.entries ?? []} onTier={(next) => void changeTier(next)}
            earlier={{ hasEarlier: messages.data?.hasEarlier ?? false, loading: loadingEarlier, onLoad: () => void loadEarlier() }}
            onSend={send}
            onStop={() => void run(() => codeApi.stop(id), i18n._({ id: "Could not stop. Try again.", message: "Could not stop. Try again." }))}
            state={{ session, context: panel.context, statusLine, busy: busyNow || screenBusy, problem, notices: quietNotices, activity, onCompact: async () => { const answer = await codeApi.compact(id); await refresh(); return answer.message; }, held: useStandard, speaker: view.data.speaker,
              stage: busyNow ? { label: stageOf(session.state, waiting?.line, list), elapsed: elapsedWords(now - Date.parse([...list].reverse().find((m) => m.role === "user")?.created_at ?? new Date(now).toISOString())), startedAt: stageStart(list, now) } : null,
              queued: (view.data.queued ?? queued.map((qid, index) => ({ id: qid, text: i18n._({ id: "Message {n} is waiting", message: "Message {n} is waiting", values: { n: index + 1 } }) }))).map((q) => ({ id: q.id, text: queuedWords(q.text) })),
              onWhere: () => setPermissionsOpen(true), onNewSession: () => setNewOpen(true), ...(view.data.runs_on ? { runsOn: view.data.runs_on } : {}),
              onRetry: () => void run(() => codeApi.retry(id), i18n._({ id: "Could not retry. Try again.", message: "Could not retry. Try again." })),
              failure: failed ? `${session.failure ?? stopWords("error", stoppedCode)}${ready.data && !ready.data.ready && ready.data.first_missing ? ` ${ready.data.first_missing.say} ${i18n._({ id: "Who can fix this: {who}.", message: "Who can fix this: {who}.", values: { who: ready.data.first_missing.who } })}` : ""}` : null,
              retryAllowed: session.state !== "blocked",
              onMode: confirmMode.pick,
              // The level first (accepting edits takes its second yes), then the answer the program waits for, or the go-ahead as the next message.
              onPlanChoice: async (choice, requestId) => {
                if (choice === "auto_edit" ? !(await confirmMode.ask(choice)) : session.mode !== "ask" && !(await applyMode("ask"))) return false;
                if (requestId) { let sent = false; await run(async () => { sent = (await sendApproval(id, requestId, "allow", "once")) === "sent"; }, i18n._({ id: "Could not send your answer. Try again.", message: "Could not send your answer. Try again." })); return sent; }
                await send(PLAN_GO_AHEAD);
                return true;
              },
              onAnswer: async (rid, answer, scope, instead) => {
                let outcome: "sent" | "lost" = "sent";
                await run(async () => { outcome = await sendApproval(id, rid, answer, scope ?? "once", instead); }, i18n._({ id: "Could not send your answer. Try again.", message: "Could not send your answer. Try again." }));
                return outcome;
              },
              onCancelQueued: (qid) => void run(() => codeApi.cancelQueued(id, qid), i18n._({ id: "That message is not waiting any more.", message: "That message is not waiting any more." })),
              onSendNow: (qid) => void run(() => codeApi.sendNow(id, qid), i18n._({ id: "Could not send that message now. Try again.", message: "Could not send that message now. Try again." })),
              canResume: canResume(session.state, list),
              restarted: stoppedCode === "restarted",
              onResume: () => void run(() => codeApi.resume(id), i18n._({ id: "Could not resume. Try again.", message: "Could not resume. Try again." })),
              onOpenChanges: (path) => { setPaneTab(openChanges(path)); setPaneOpen(true); if (embedded) requestOpenWorkspaceChanges(); }, ...(view.data.terminal_allowed ? { onShowScreen: () => setSurface("terminal") } : {}) }} />
          </ChatComposerNoticeContext.Provider>
          {/* The chat page draws its own status footer under the composer; in a coding chat that is this one (the chat thread is not drawn here). */}
          {embedded ? <ChatWorkspaceFooter activity={activity} /> : null}
        </div>
      </Stack>
      {embedded ? null : pane}
    </Stack>
  );
}
