// CODE-COMPOSER: the session's transcript and composer are the kit's shared Thread (the one chat, Create and projects mount), on an external-store runtime fed by
// the hub's transcript. The kit draws the composer, the + files menu, drag and drop, attachment chips and the Quality chip (the level control); this file only
// passes data and fills the kit's own slots: ComposerQueue (held request cards, the waiting line, failures), ComposerNotice (the status line), ComposerFooterEnd
// (the context ring) and ToolFallback (commands, file changes, approvals). Nothing is wrapped or restyled.
import { useDictationProblemCard } from "@/apps/chat/useDictationProblemCard";
import { useJumpBand, useJumpOffset } from "@/apps/chat/threadJumpBand";
import { i18n } from "@lingui/core";
import { useIsPhoneLayout } from "@maipai/ui/src/hooks/useIsPhoneLayout";
import { Fragment, createContext, type ComponentType, useCallback, useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "@/lib/api";
import { createSttDictationAdapter } from "@/lib/voice/sttDictationAdapter";
import { createSttSocket } from "@/lib/voice/sttSocket";
import { AssistantRuntimeProvider, ComposerPrimitive, useAui, unstable_defaultDirectiveFormatter, useExternalStoreRuntime, type AppendMessage, type AttachmentAdapter, type ThreadMessageLike, type ToolCallMessagePartComponent, useAuiState } from "@assistant-ui/react";
import { ComposerInputField, Thread, type ThreadComposerModes, type ThreadEarlierOptions, type ThreadGroupPart, type ThreadSlashCommand } from "@maipai/ui/src/elements/thread.aui";
import { ComposerMentions } from "@maipai/ui/src/elements/composer-mentions.aui";
import { ComposerMentionSink } from "./composerMention";
import { useFileSearch } from "./useFileSearch";
import { openProgress } from "@/apps/progress/progressEvents";
import { StatusCard } from "@maipai/ui/src/elements/status-card";
import { WaitingLine } from "./WaitingLine";
import { PlanChoices, readyPlanId, type PlanChoice } from "./PlanChoices";
import { ApprovalCard, type ApprovalChange } from "@maipai/ui/src/elements/approval-card";
import { ApprovalGroup, type ApprovalGroupItem } from "@maipai/ui/src/elements/approval-group";
import { APPROVAL_ARM_MS } from "./approvalAnswer";
import { hiddenAsk, safeQuestion } from "./hiddenAsk";
import { showHiddenChars } from "@maipai/home-backend/src/lib/hiddenChars";
import { approvalSocketQuery, useSpokenTurn } from "./spokenTurn";
import { QuestionFlow } from "@maipai/ui/src/elements/question-flow";
import { Input } from "@maipai/ui/src/ui/input";
import { ChangedFiles } from "@maipai/ui/src/elements/changed-files";
import { Button } from "@maipai/ui/src/ui/button";
import { QueuedChips } from "@/shell/QueuedChips";
import { PendingActions, type PendingAction } from "@maipai/ui/src/elements/pending-actions";
import { DraftRestore } from "@maipai/ui/src/elements/draft-restore";
import { ErrorState } from "@maipai/ui/src/elements/error-state";
import { useComposerDraftRestore } from "@/apps/chat/composerDraftRestore";
import { TerminalBlock } from "@maipai/ui/src/elements/terminal-block";
import type { ComposerModeData, ComposerQualityData } from "@maipai/ui/src/elements/composer-parts";
import { getIcon } from "@maipai/ui/src/icons";
import { ComposerQuotePreview, SelectionToolbar } from "@maipai/ui/src/elements/quote.aui";
import { splitQuote, withQuote } from "@/apps/chat/quoteText";
import { codeAttachmentAdapter, uploadedPath } from "./codeAttachments";
import { rememberSentFiles, sentFor, storedAttachments, subscribeSentFiles, withSentFiles } from "./codeSentFiles";
import { codeApi, type CodeAttachment, type CodeContext, type CodeState, type CodeMessage, type CodePart, type CodeSession, type CodeTier, type TreeEntry } from "./codeApi";
import { whereWords } from "./SessionRow";
import { CODE_UNGROUPED, timedOutWords, approvalWords, computerWords, groupWords, modeHelp, outputLines, questionChoices, repoLine, stateWord, stopWords, tierWord, contextFraction, activityOf, fileTreeOf } from "./codeTranscript";
import { useFittingPlaceholder } from "@/lib/fittingPlaceholder";
import { messageWords, modeName, waitingWords } from "./codeWords";
import { codeCommandDescriptions, codeStatusLine, compactFailureLine } from "./codeCommands";
import { THREAD_SLOTS } from "@/apps/chat/elementBindings";
import { isPaste, restoreToComposer, splitPastes, withPastes } from "@/apps/chat/longPaste";
import { createChatSpeechAdapter } from "@/apps/chat/chatSpeechAdapter";
import { ReadAloudBar } from "@/apps/chat/ReadAloudBar";
import { ChatComposerNotice, ComposerEngage } from "@/apps/chat/chatThreadSlots";
import { ChatComposerNoticeContext } from "@/apps/chat/chatThreadContexts";
import { heldAgentOf, OutHoldContext, OutHoldLine, useOutHold } from "@/shell/composer/useOutHold";
import { ContextRing } from "./ContextRing";
import { ComposerExtraControls } from "@/apps/chat/chatThreadSlots";
import { ComposerRowPicker, ComposerSlot } from "@/shell/composer/ComposerSlot";
import { setPick } from "@/shell/composer/composerPick";
import { choiceForSession } from "@/shell/composer/sessionPick";
import { CodeHelpersRender } from "@/apps/chat/chatCodeCards";
import { THREAD_ROW_BUDGET, windowThreadMessages } from "./threadWindow";
import { ChecksFact } from "./ChecksFact";
import { ActivityFact, StatusLevelDot, agentStoppedNode, CodeAuthorMark, CodeToolGroup, CompanionFooter, CompanionPicture, AttachedTurn, fileDiffNode, runningNode, workerWords, codeStepRow, CodeWelcome } from "./codeThreadParts";
import { CODE_SESSIONS_KEY } from "./NewSession";
import { openNewSessionLike } from "@/lib/newSessionLike";
import { fileRefOf, requestOpenFile } from "./openFile";
import { leavesFolder } from "./filesView";
import { CodeComposerContexts } from "./codeShared";
import { Badge } from "@maipai/ui/src/ui/badge";
import { CodeRewindItems, RewindHost, RewindMarker, markRewound, useIsRewound, pushRewindRow } from "./CodeRewind";
import { ChatShortcutReference, ChatShortcutRegistration } from "@/shell/pages/ChatShortcutReference";
import { registerModeCycleShortcut } from "@/shell/pages/chatShortcuts";

const ShieldIcon = getIcon("shield-check");
const FolderIcon = getIcon("folder");
const ComputerIcon = getIcon("monitor");
const BranchIcon = getIcon("git-branch");

/** What the Thread's slots read: the session's live bits the host owns. */
export interface CodeThreadState {
  /** CODE-UI-04: Command N opens the small New session card instead of leaving the session. */
  onNewSession?: () => void;
  session: CodeSession;
  context: CodeContext | undefined;
  statusLine: string;
  busy: boolean;
  /** W2-B: who the session speaks as (the person's own companion), so the composer can name them. */
  speaker?: { name: string; voice_id: string | null };
  /** The admin-visibility note: drawn inline at the top of the thread (it scrolls away), never as a bar over it. */
  notice?: ReactNode;
  stage: { label: string; elapsed: string; startedAt?: number } | null;
  held: readonly PendingAction[];
  queued: readonly { id: string; text: string }[];
  failure: string | null;
  /** CODE-FIX-01: run the last message again (the failure card's Retry). */
  onRetry: () => void;
  retryAllowed?: boolean;
  problem: string;
  notices: readonly string[];
  /** TIER-LEASE-04: the composer was used (the shared lease hook renews the lease; throttled there). */
  onEngage?: () => void;
  /** CODE-UI-04: the folder chip in the line under the composer opens "Runs in" (where the session runs and what the agent may do). */
  onWhere?: () => void;
  /** CODE-UI-04: the computer the session runs on and its workspace branch, for the row under the box. */
  runsOn?: { computer: string; branch: string | null };
  onAnswer: (requestId: string, answer: "allow" | "deny", scope?: "once" | "session", instead?: string) => Promise<"sent" | "lost"> | void;
  /** The person approved a plan: set the level, then carry on (`requestId` when the program is waiting for the answer). False when nothing happened. */
  onPlanChoice?: ((choice: "ask" | "auto_edit", requestId?: string) => Promise<boolean>) | undefined;
  onCancelQueued: (id: string) => void;
  /** W2-F: send a waiting message now: it moves to the front of the queue and runs after the current tool step. */
  onSendNow?: (id: string) => void;
  onMode: (mode: CodeSession["mode"]) => void;
  /** W1-F: the session settled on a stop, so carrying on is offered under the newest stop line. */
  canResume: boolean;
  onResume: () => void;
  /** The newest stop is the one a restart left, so the failure card offers Resume (carry on) in place of Retry (run the last message again). */
  restarted: boolean;
  /** W1-E: a row of the files-changed strip was pressed, or its "All N files" button with a null path. */
  onOpenChanges: (path: string | null) => void;
  /** "Show the agent's screen" on a permission card; unset when this person has no terminal view. */
  onShowScreen?: (() => void) | undefined;
  /** S7: compact the conversation; resolves to the hub's one-line answer, which is drawn as a quiet line. */
  onCompact?: () => Promise<string | void>;
  /** S5: the one quiet activity line (Working 2:40, or turns, tokens, time and when it was last active). */
  activity?: string | null;
  /** S7: the output of /compact and /status, or the line for a compact that failed. */
  commandNotice?: string | null;
  /** S12-THUMBS: the server's sentence when a picked file was refused; cleared by the next accepted file. */
  attachNotice?: string;
}
const StateContext = createContext<CodeThreadState | null>(null);
const WaitingContext = createContext<ReturnType<typeof pendingCards>>([]);
/** A finished plan that waits on the person; `keep` puts the card away until a newer reply. */
const PlanContext = createContext<{ id: string; keep: () => void } | undefined>(undefined);
const useState_ = (): CodeThreadState => { const s = useContext(StateContext); if (!s) throw new Error("CodeThread slots render inside CodeThread"); return s; };

/** The hub's transcript as assistant-ui messages: the agent's text as text, each command, file change, search, plan, request and stop as a tool-call part the fallback draws. */
/** CODE-UI-04: an approval, question or look that still waits on the person. */
export const isPendingCard = (p: CodePart): boolean => (p.type === "approval" && p.status === "pending") || (p.type === "question" && p.answered === undefined) || (p.type === "review" && p.done !== true);
/** CODE-UI-04: the waiting cards, oldest first, as the tool parts the transcript would have drawn. */
type WaitingCard = { id: string; name: string; args: Record<string, unknown>; result: Record<string, unknown> | undefined };
export function pendingCards(messages: readonly CodeMessage[]): WaitingCard[] {
  return messages.flatMap((m): WaitingCard[] => m.role === "system" ? [] : m.parts.flatMap((p, i): WaitingCard[] => {
    if (!isPendingCard(p)) return [];
    const id = `${m.id}:${i}`;
    if (p.type === "approval") return [{ id, name: "approval", args: { request_id: p.request_id, effect: p.effect, ...(p.detail ? { detail: p.detail } : {}), ...(p.change ? { change: p.change } : {}), ...(p.where ? { where: p.where } : {}), ...(p.start_helper ? { start_helper: p.start_helper } : {}), ...(p.plan_approval ? { plan: true } : {}), sessionScope: p.session_scope === true }, result: { status: p.status } }];
    if (p.type === "question") return [{ id, name: "question", args: { request_id: p.request_id, question: p.question, options: p.options, ...(p.suggested !== undefined ? { suggested: p.suggested } : {}) }, result: { answered: null } }];
    if (p.type === "review") return [{ id, name: "review", args: { request_id: p.request_id, summary: p.summary }, result: { done: false } }];
    return [];
  }));
}
const KNOWN_PARTS: ReadonlySet<string> = new Set(["text", "reasoning", "image", "plan", "compaction", "search", "subagent", "tool", "approval", "question", "review", "stopped", "usage", "notice", "changes"]);
export function toThreadMessages(messages: readonly CodeMessage[], _running: boolean, hideErrorStop = false, helpersOf?: string): ThreadMessageLike[] {
  const out: ThreadMessageLike[] = [];
  const lastReal = messages.reduce((at, m, i) => (m.role === "system" ? at : i), -1);
  // The newest stop that is drawn carries the Resume button, so a long transcript shows it once.
  let lastStop = { mi: -1, i: -1 };
  messages.forEach((m, mi) => {
    if (m.role === "system" || m.parts.every((p) => p.type === "usage")) return;
    m.parts.forEach((p, i) => { if (p.type === "stopped" && !(hideErrorStop && p.reason === "error" && mi === lastReal)) lastStop = { mi, i }; });
  });
  messages.forEach((m, mi) => {
    // Decision 26: the system's own notice is where a plain chat turned into code, drawn as the "Project attached" line.
    if (m.role === "system") { if (pushRewindRow(out, m, messages)) return; if (m.parts.some((p) => p.type === "notice")) out.push({ id: m.id, role: "assistant", createdAt: new Date(m.created_at), content: [{ type: "tool-call", toolCallId: `${m.id}:attached`, toolName: "attached", args: {}, result: {} }], metadata: { custom: { author: "system" } }, status: { type: "complete", reason: "stop" } }); return; }
    if (m.parts.every((p) => p.type === "usage")) return;
    const createdAt = new Date(m.created_at);
    if (m.role === "user") { const quoted = splitQuote(m.parts.map((p) => (p.type === "text" ? p.text : "")).join("")); const words = splitPastes(quoted.text, m.id); const attachments = [...storedAttachments(m.id, m.parts), ...words.attachments]; out.push({ id: m.id, role: "user", createdAt, content: [{ type: "text", text: words.text }], ...(quoted.quote ? { metadata: { custom: { quote: quoted.quote } } } : {}), ...(attachments.length ? { attachments } : {}) }); return; }
    type Content = Exclude<ThreadMessageLike["content"], string> extends readonly (infer P)[] ? P[] : never;
    let content: Content = [];
    // Decision 22: a companion's side answer or picture is its own turn in the thread; the agent's parts around it stay the agent's.
    let author = "agent"; let turn = 0;
    const flush = (_last: boolean) => {
      if (content.length === 0) return;
      out.push({ id: turn === 0 ? m.id : `${m.id}~${turn}`, role: "assistant", createdAt, content, metadata: { custom: { author } }, status: { type: "complete", reason: "stop" } });
      turn += 1; content = [];
    };
    m.parts.forEach((p, i) => {
      const id = `${m.id}:${i}`;
      // S8: a part kind this screen does not know is kept as a collapsed Details row, never dropped and never a crash.
      if (!KNOWN_PARTS.has(p.type)) { const { type, ...rest } = p as unknown as Record<string, unknown>; content.push({ type: "tool-call", toolCallId: id, toolName: "details", args: { kind: String(type), body: JSON.stringify(rest, null, 2) }, result: {} }); return; }
      if (p.type === "usage") return;
      const by = (p.type === "text" || p.type === "image") && p.author?.kind === "companion" ? `companion:${p.author.id}` : "agent";
      if (by !== author && (p.type === "text" || p.type === "image")) { flush(false); author = by; }
      else if (by === "agent" && author !== "agent" && p.type !== "text" && p.type !== "image") { flush(false); author = "agent"; }
      if (p.type === "reasoning") content.push({ type: "reasoning", text: p.text });
      else if (p.type === "text") content.push({ type: "text", text: p.text });
      else if (p.type === "image") content.push({ type: "tool-call", toolCallId: id, toolName: "image", args: { src: p.src, alt: p.alt, action: p.action ?? "", message_id: m.id, part_index: i }, result: {} });
      else if (p.type === "tool") content.push({ type: "tool-call", toolCallId: id, toolName: p.tool, args: { summary: p.summary }, ...(p.status === "running" ? {} : { result: { exit_code: p.exit_code ?? (p.status === "failed" ? 1 : 0), output: p.output ?? "" } }) });
      else if (p.type === "search") content.push({ type: "tool-call", toolCallId: id, toolName: "search", args: { pattern: p.pattern, matches: p.matches }, result: {} });
      else if (p.type === "subagent") content.push({ type: "tool-call", toolCallId: id, toolName: "subagent", args: { task: p.task, steps: p.steps, ok: p.ok }, result: {} });
      else if (p.type === "plan") content.push({ type: "tool-call", toolCallId: id, toolName: "plan", args: {}, result: {} });
      else if (p.type === "compaction") content.push({ type: "tool-call", toolCallId: id, toolName: "compaction", args: { label: p.label, text: p.text }, result: {} });
      // CODE-UI-04: a card still waiting on the person sits above the composer (pendingCards), not in the transcript.
      else if (isPendingCard(p)) return;
      else if (p.type === "approval") content.push({ type: "tool-call", toolCallId: id, toolName: "approval", args: { answer: (p as { answer?: string }).answer ?? "", ...(p.instead ? { instead: p.instead } : {}), request_id: p.request_id, effect: p.effect, ...(p.detail ? { detail: p.detail } : {}), ...(p.where ? { where: p.where } : {}), ...(p.start_helper ? { start_helper: p.start_helper } : {}), sessionScope: p.session_scope === true }, result: { status: p.status } });
      else if (p.type === "question") content.push({ type: "tool-call", toolCallId: id, toolName: "question", args: { request_id: p.request_id, question: p.question, options: p.options, ...(p.suggested !== undefined ? { suggested: p.suggested } : {}) }, result: { answered: p.answered ?? null } });
      else if (p.type === "review") content.push({ type: "tool-call", toolCallId: id, toolName: "review", args: { request_id: p.request_id, summary: p.summary }, result: { done: p.done === true } });
      else if (p.type === "stopped") { if (!(hideErrorStop && p.reason === "error" && mi === lastReal)) content.push({ type: "tool-call", toolCallId: id, toolName: "stopped", args: { reason: p.reason, code: p.code ?? "", last: mi === lastStop.mi && i === lastStop.i }, result: {} }); }
      else if (p.type === "notice") content.push({ type: "tool-call", toolCallId: id, toolName: "notice", args: { text: p.text }, result: {} });
      else if (p.type === "changes") content.push({ type: "tool-call", toolCallId: id, toolName: "changes", args: { files: p.files, total: p.total }, result: {} });
    });
    flush(true);
  });
  // Decision 26: the sessions this one started, as cards at the end of its thread.
  if (helpersOf) out.push({ id: `helpers-${helpersOf}`, role: "assistant", createdAt: new Date(), content: [{ type: "tool-call", toolCallId: `helpers-${helpersOf}`, toolName: "helpers", args: { session_id: helpersOf }, result: {} }], metadata: { custom: { author: "system" } }, status: { type: "complete", reason: "stop" } });
  return markRewound(out, messages);
}

/** M5-PHONEQ: a question that waits sits in the kit's capped queue above the box; it scrolls itself into view and keeps a little room under its last answer so the answer clears the composer. */
function WaitingQuestion({ children, lead }: { children: ReactNode; lead: boolean }) {
  const s = useState_();
  const ref = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    const node = ref.current;
    if (!node) return;
    const bring = () => node.scrollIntoView?.({ block: "nearest" });
    bring();
    if (typeof ResizeObserver === "undefined") return;
    // The card opens from its one-line form after it is seen; follow the growth so the last answer stays in view.
    const watch = new ResizeObserver(bring);
    watch.observe(node);
    return () => watch.disconnect();
  }, []);
  return <div ref={ref} data-waiting="true" className="pb-2">{lead ? <WaitingLine since={s.session.last_activity_at} /> : null}{children}</div>;
}
/** W2-A: one numbered question from the agent. Keys 1-9 pick an option (the kit list reads the keys); typing in the composer answers in the person's own words. Out of view the card collapses to one line with an Answer button; once answered it is a receipt. */
function NumberedQuestion({ requestId, question, options, suggested, answered, fill = false }: { requestId: string; question: string; options: readonly string[]; suggested?: number; answered?: string; fill?: boolean }) {
  const s = useState_();
  // M5: on a phone the answers stack one per row; side by side they wrap to three lines each.
  const phone = useIsPhoneLayout();
  const queryClient = useQueryClient();
  const nodeRef = useRef<HTMLDivElement | null>(null);
  const [seen, setSeen] = useState(false);
  const [forced, setForced] = useState(false);
  useEffect(() => {
    const node = nodeRef.current;
    if (!node || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver((entries) => { for (const entry of entries) setSeen(entry.isIntersecting); }, { threshold: 0.6 });
    observer.observe(node);
    return () => observer.disconnect();
  }, []);
  // AV3: the option the agent suggested wears the kit's tag; every other option stays plain.
  const safe = safeQuestion(question, options);
  const choices = questionChoices(safe.options, suggested);
  const shownAnswer = answered === undefined ? undefined : showHiddenChars(answered);
  if (shownAnswer !== undefined && !choices.some((choice) => choice.label === shownAnswer)) choices.push({ id: "own", label: shownAnswer });
  const receipt = shownAnswer === undefined ? undefined : { [requestId]: [choices.find((choice) => choice.label === shownAnswer)?.id ?? "own"] };
  return <>
    <QuestionFlow
      ref={nodeRef}
      {...(answered === undefined ? { tone: "attention" as const } : {})}
      steps={[{ id: requestId, question: safe.question, description: safe.hidden ?? i18n._({ id: "Pick a number or type your own answer below.", message: "Pick a number or type your own answer below." }), options: choices }]}
      numbered
      {...(fill ? { width: "fill" as const, ...(phone || safe.hidden ? {} : { layout: "inline" as const }) } : {})}
      {...((workerWords(s.session.agent_kind) ?? s.speaker?.name) ? { askedBy: (workerWords(s.session.agent_kind) ?? s.speaker?.name)! } : {})}
      collapsed={!seen && !forced && answered === undefined}
      onExpand={() => setForced(true)}
      choice={receipt}
      onComplete={async (answers) => {
        const picked = answers[requestId]?.[0];
        const label = choices[Number(picked)]?.label ?? choices[0]?.label ?? question;
        await codeApi.answerQuestion(s.session.id, requestId, label);
        await Promise.all([queryClient.invalidateQueries({ queryKey: ["code-session", s.session.id] }), queryClient.invalidateQueries({ queryKey: ["code-messages", s.session.id] })]);
      }}
    />
  </>;
}

/** W2-I: a look the agent asked for while it kept working. Reviewed marks it seen; Reply sends the person's words on as their next message. */
function ReviewRequest({ requestId, summary, done }: { requestId: string; summary: string; done: boolean }) {
  const s = useState_();
  const queryClient = useQueryClient();
  const [replying, setReplying] = useState(false);
  const [draft, setDraft] = useState("");
  const refresh = async () => { await Promise.all([queryClient.invalidateQueries({ queryKey: ["code-session", s.session.id] }), queryClient.invalidateQueries({ queryKey: ["code-messages", s.session.id] }), queryClient.invalidateQueries({ queryKey: CODE_SESSIONS_KEY })]); };
  const send = async (reply?: string) => { await codeApi.answerReview(s.session.id, requestId, reply); await refresh(); };
  return <>
    <ApprovalCard state={done ? "done" : "request"} {...(done ? {} : { tone: "attention" as const })} icon={<ShieldIcon aria-hidden />} title={i18n._({ id: "A look, when you can", message: "A look, when you can" })} subtitle={summary}
      statusLabels={{ done: i18n._({ id: "You reviewed it", message: "You reviewed it" }) }} />
    {done ? null : <div data-slot="code-review-actions">
      {replying ? <form onSubmit={(event) => { event.preventDefault(); const text = draft.trim(); if (!text) return; setDraft(""); setReplying(false); void send(text); }}>
        <Input value={draft} onChange={(event) => setDraft(event.target.value)} placeholder={i18n._({ id: "Say what to change, then send.", message: "Say what to change, then send." })} aria-label={i18n._({ id: "Your reply", message: "Your reply" })} />
        <Button variant="outline" size="sm" type="submit">{i18n._({ id: "Send reply", message: "Send reply" })}</Button>
      </form> : <Button variant="outline" size="sm" onClick={() => setReplying(true)}>{i18n._({ id: "Reply", message: "Reply" })}</Button>}
      <Button variant="ghost" size="sm" onClick={() => void send()}>{i18n._({ id: "Reviewed", message: "Reviewed" })}</Button>
    </div>}
  </>;
}

const toolNode = (name: string, args: Record<string, unknown>, result: Record<string, unknown> | undefined, s: CodeThreadState, fill = false, lead = true): ReactNode => {
  switch (name) {
    case "command": {
      const lines = outputLines(typeof result?.output === "string" ? result.output : undefined);
      return <TerminalBlock command={String(args.summary ?? "")} lines={lines.lines} truncated={lines.truncated} done={result !== undefined} streaming={result === undefined} exitCode={typeof result?.exit_code === "number" ? result.exit_code : 0} width="fill" />;
    }
    case "file_write": return fileDiffNode(String(args.summary ?? ""), result?.output);
    case "attached": return <AttachedTurn agent={workerWords(s.session.agent_kind)} project={whereWords(s.session.repo) || repoLine(s.session.repo)} where={s.runsOn ? `${s.runsOn.computer}${s.runsOn.branch ? `, ${s.runsOn.branch}` : ""}` : undefined}>{s.notice}</AttachedTurn>;
    case "helpers": return <CodeHelpersRender type="data" name="code-helpers" data={{ session_id: String(args.session_id) }} status={{ type: "complete" }} />;
    case "image": return <CompanionPicture src={String(args.src ?? "")} alt={String(args.alt ?? "")} {...(args.action === "add_to_project" ? { onAdd: () => codeApi.addToProject(s.session.id, { message_id: String(args.message_id), part_index: Number(args.part_index) }) } : {})} />;
    case "read": case "fetch": return codeStepRow(name, String(args.summary ?? ""));
    case "search": return codeStepRow(name, i18n._({ id: "Searched {pattern}: {matches} matches", message: "Searched {pattern}: {matches} matches", values: { pattern: String(args.pattern ?? ""), matches: Number(args.matches ?? 0) } }));
    case "subagent": {
      const steps = Number(args.steps ?? 0);
      return codeStepRow("agent", String(args.task ?? ""), <div className="text-supporting text-muted-foreground"><p>{steps === 1 ? i18n._({ id: "1 step", message: "1 step" }) : i18n._({ id: "{steps} steps", message: "{steps} steps", values: { steps } })}</p>{args.ok === false ? <p>{i18n._({ id: "The helper could not finish.", message: "The helper could not finish." })}</p> : null}</div>, args.ok === false);
    }
    case "plan": return codeStepRow("plan", i18n._({ id: "Plan updated.", message: "Plan updated." }));
    // S9: its own quiet line (never folded into a tool burst); the summary the agent kept opens on a click.
    case "compaction": return codeStepRow("compaction", i18n._({ id: "Conversation compacted", message: "Conversation compacted" }), <p className="whitespace-pre-wrap text-supporting text-muted-foreground">{String(args.text ?? "") || String(args.label ?? "")}</p>);
    // S8: a part kind this screen has no card for.
    case "details": return codeStepRow("details", i18n._({ id: "Details: {kind}", message: "Details: {kind}", values: { kind: String(args.kind ?? "").replace(/_/g, " ") } }), <pre className="whitespace-pre-wrap break-words text-supporting text-muted-foreground">{String(args.body ?? "")}</pre>);
    case "approval": {
      // Claude Code asking to leave its plan mode: three choices, not Allow and Deny.
      if (args.plan === true && String(result?.status ?? "pending") === "pending" && s.onPlanChoice) {
        const requestId = String(args.request_id);
        const onPlan = s.onPlanChoice;
        return <PlanChoices key={requestId} id={requestId} onPick={async (choice: PlanChoice) => (choice === "keep" ? (await s.onAnswer(requestId, "deny")) !== "lost" : onPlan(choice, requestId))} />;
      }
      const helperKind = typeof args.start_helper === "string" ? args.start_helper : undefined;
      const words = approvalWords(String(args.effect ?? ""), helperKind);
      const status = String(result?.status ?? "pending");
      const detail = typeof args.detail === "string" && args.detail.length > 0 ? args.detail : undefined;
      // W2-G: the hub says when "for this session" would actually hold (a command or file write, nothing from outside the house); otherwise it is not offered.
      const scopes: readonly ("once" | "session")[] = args.sessionScope === true ? ["once", "session"] : ["once"];
      const where = args.where as { computer: string; level: string; folder: string } | undefined;
      const hidden = hiddenAsk({ detail, ...(args.change ? { change: args.change as ApprovalChange } : {}) });
      const card = <ApprovalCard key={String(args.request_id)} {...(args.change ? { change: args.change as ApprovalChange } : {})} width="fill" state={status === "pending" ? "request" : status === "allowed" ? "done" : "denied"} {...(status === "pending" ? { tone: "attention" as const } : {})} icon={<ShieldIcon aria-hidden />} title={words.title} subtitle={where ? computerWords(where) : words.subtitle}
        {...(detail ? { detail } : {})} {...(helperKind ? { detailOpen: true } : {})} numbered markLookalikes
        statusLabels={{ done: i18n._({ id: "You said yes", message: "You said yes" }), denied: typeof args.instead === "string" ? i18n._({ id: "You asked for something else: {words}", message: "You asked for something else: {words}", values: { words: args.instead } }) : status === "timed_out" || args.answer === "timed_out" ? timedOutWords() : status === "dismissed" ? i18n._({ id: "Not answered", message: "Not answered" }) : i18n._({ id: "You said no", message: "You said no" }) }}
        {...(status === "pending" ? { scopes, armMs: APPROVAL_ARM_MS, onDecide: (decision: "allow" | "deny", scope: "once" | "session") => s.onAnswer(String(args.request_id), decision, scope), onInstead: (words: string) => s.onAnswer(String(args.request_id), "deny", "once", words), ...(where ? { reason: words.subtitle } : {}), ...(s.onShowScreen ? { onShowScreen: s.onShowScreen } : {}) } : {})}
        {...hidden}
        // A settled card keeps the codes and drops the line about allowing; a waiting one answers with no onDecide.
        {...(!hidden ? {} : status === "pending" ? { onDecide: undefined, onDeny: () => void s.onAnswer(String(args.request_id), "deny", "once") } : { reason: undefined })} />;
      // CODE-NOTIFY-01: a held request is a waiting card, so the screen that opens from the alert can bring it to the middle.
      return status === "pending" ? <div data-waiting="true">{lead ? <WaitingLine since={s.session.last_activity_at} /> : null}{card}</div> : card;
    }
    case "stopped": return <>
      <p role="status" className="text-supporting text-muted-foreground">{stopWords(args.reason as "user" | "wall_clock" | "error" | "denied", String(args.code ?? "") || undefined)}</p>
      {args.last === true && s.canResume ? <Button variant="outline" size="sm" data-slot="code-resume" onClick={() => s.onResume()}>{i18n._({ id: "Resume", message: "Resume" })}</Button> : null}
    </>;
    case "changes": return <ChangedFiles width="fill" files={args.files as { path: string; additions: number; deletions: number }[]} onOpen={s.onOpenChanges} />;
    case "question": {
      const answered = typeof result?.answered === "string" ? result.answered : undefined;
      const card = <NumberedQuestion fill={fill} requestId={String(args.request_id)} question={String(args.question ?? "")} options={Array.isArray(args.options) ? (args.options as string[]) : []} {...(typeof args.suggested === "number" ? { suggested: args.suggested } : {})} answered={answered} />;
      return answered === undefined ? <WaitingQuestion lead={lead}>{card}</WaitingQuestion> : card;
    }
    case "review": {
      const done = result?.done === true;
      const card = <ReviewRequest requestId={String(args.request_id)} summary={String(args.summary ?? "")} done={done} />;
      return done ? card : <div data-waiting="true">{lead ? <WaitingLine since={s.session.last_activity_at} /> : null}{card}</div>;
    }
    case "rewind": return <RewindMarker sessionId={s.session.id} markerId={String(args.markerId)} undoOf={typeof args.undoOf === "string" ? args.undoOf : null} canUndo={args.canUndo === true} />;
    case "notice": return <p className="text-supporting text-muted-foreground">{String(args.text ?? "")}</p>;
    default: return null;
  }
};

const CodeToolFallback: ToolCallMessagePartComponent = ({ toolName, args, result }) => { const s = useState_(); return <>{toolNode(toolName, args as Record<string, unknown>, result as Record<string, unknown> | undefined, s)}</>; };
const AuthorMarkSlot = () => { const s = useState_(); const rewound = useIsRewound(); return <>{rewound ? <Badge variant="outline">{i18n._({ id: "Rewound", message: "Rewound" })}</Badge> : null}<CodeAuthorMark companionName={s.speaker?.name ?? i18n._({ id: "Companion", message: "Companion" })} agentName={workerWords(s.session.agent_kind) ?? i18n._({ id: "Local coder", message: "Local coder" })} {...(s.session.agent_kind ? { agentKind: s.session.agent_kind } : {})} /></>; };
const RewindItemsSlot = () => { const s = useState_(); return <CodeRewindItems sessionId={s.session.id} />; };
const Welcome = () => {
  const me = useQuery({ queryKey: ["me"], queryFn: () => api.me(), staleTime: 60_000 });
  const [pick] = useState(() => Math.random());
  return <CodeWelcome name={me.data?.display_name} hour={new Date().getHours()} pick={pick} />;
};

/** What the agent is doing right now: the newest tool call with no result yet. Both the queue and the newest reply's footer read it, so the line never drifts. */
const useRunningAction = (): string => useAuiState((state) => {
  let summary = "";
  for (const part of state.thread.messages.at(-1)?.content ?? []) if (part.type === "tool-call" && part.result === undefined) summary = String((part.args as { summary?: unknown }).summary ?? "");
  return summary;
});
/** R6: the AssistantMessageFooterExtra slot. Under a companion's text answer its one control; on the newest message of the thread it also carries the live line, so the stage sits under the latest reply instead of across an empty gap above the composer. */
const MessageFooter = () => {
  const s = useState_();
  const waiting = useContext(WaitingContext);
  const action = useRunningAction();
  const last = useAuiState((state) => state.message.index === state.thread.messages.length - 1);
  return <>
    <CompanionFooter onSend={(messageId) => codeApi.sendToAgent(s.session.id, { message_id: messageId })} />
    {last && s.stage && waiting.length === 0 ? runningNode(s.stage.label, s.stage.startedAt, action) : null}
  </>;
};

/** One waiting request as a row of the grouped card: the same words as its own card would carry. */
function groupItem(w: WaitingCard): ApprovalGroupItem {
  const words = approvalWords(String(w.args.effect ?? ""));
  const where = w.args.where as { computer: string; level: string; folder: string } | undefined;
  const detail = typeof w.args.detail === "string" && w.args.detail.length > 0 ? w.args.detail : undefined;
  const change = w.args.change as ApprovalChange | undefined;
  // The hub's rule for hidden characters, as a single card applies it: codes instead of the characters, and no Allow.
  const hidden = hiddenAsk({ detail, ...(change ? { change } : {}) });
  return { id: String(w.args.request_id), title: words.title, subtitle: where ? computerWords(where) : words.subtitle, icon: <ShieldIcon aria-hidden />,
    scopes: w.args.sessionScope === true ? ["once", "session"] : ["once"], ...(detail ? { detail } : {}), ...(change ? { change } : {}), ...(where ? { reason: words.subtitle } : {}),
    ...(hidden ? { ...hidden, blocked: true } : {}) };
}
/** Several requests waiting at once are one card: yes or no each, and Allow all for those that can be read in full. A leave-plan request keeps its own choices. */
const grouped = (waiting: readonly WaitingCard[]): WaitingCard[] => { const asks = waiting.filter((w) => w.name === "approval" && w.args.plan !== true); return asks.length > 1 ? asks : []; };

/** Above the composer: what the agent is doing, held requests, the waiting messages, a failure, a problem. */
const Queue = () => {
  const s = useState_();
  const draft = useComposerDraftRestore();
  const waiting = useContext(WaitingContext);
  // A phone has room for one waiting card above the composer (the kit caps the area): the oldest shows whole, the rest are counted.
  const phone = useIsPhoneLayout();
  const asks = grouped(waiting);
  const others = asks.length ? waiting.filter((w) => !asks.includes(w)) : waiting;
  const shownWaiting = phone ? others.slice(0, 1) : others;
  // One at a time, so a request the hub refuses never stops the ones after it.
  const allowAll = async (ids: string[]) => { for (const id of ids) await s.onAnswer(id, "allow", "once"); };
  const jumpBand = useJumpBand();
  const aui = useAui();
  const action = useRunningAction();
  const plan = useContext(PlanContext);
  // R6: once the agent has answered, the live line belongs to that reply; here it only stands in before the first one.
  const lastIsReply = useAuiState((state) => state.thread.messages.at(-1)?.role === "assistant");
  return <>
    {jumpBand}
    {s.notices.map((n, i) => <p key={i} role="status" className="text-center text-body text-muted-foreground">{n}</p>)}
    {s.attachNotice ? <p role="alert" data-slot="attachment-chip-error" className="text-center text-body text-muted-foreground">{s.attachNotice}</p> : null}
    {s.commandNotice ? <p role="status" data-slot="code-command-notice" className="text-center text-body text-muted-foreground">{s.commandNotice}</p> : null}
    {/* CODE-UI-04: what waits on the person sits right above the box, newest last, as in the references. */}
    {asks.length ? <><WaitingLine since={s.session.last_activity_at} /><ApprovalGroup data-waiting="true" items={asks.map(groupItem)} armMs={APPROVAL_ARM_MS} markLookalikes onDecide={(id, decision, scope) => s.onAnswer(id, decision, scope)} onAllowAll={allowAll} onInstead={(id, words) => s.onAnswer(id, "deny", "once", words)} /></> : null}
    {/* One "Waiting for you" for everything held: above the first card, or above the grouped card. */}
    {shownWaiting.map((w, i) => <Fragment key={w.id}>{toolNode(w.name, w.args, w.result, s, true, i === 0 && asks.length === 0)}</Fragment>)}
    {others.length > shownWaiting.length ? <p data-slot="waiting-more" className="px-3 text-supporting text-muted-foreground">{i18n._({ id: "+{count} more", message: "+{count} more", values: { count: others.length - shownWaiting.length } })}</p> : null}
    {plan && s.onPlanChoice ? <PlanChoices key={plan.id} id={plan.id} onPick={async (choice) => { if (choice !== "keep") return s.onPlanChoice!(choice); plan.keep(); return true; }} /> : null}
    {s.stage && waiting.length === 0 && !lastIsReply ? runningNode(s.stage.label, s.stage.startedAt, action) : null}
    {s.held.length > 0 ? <PendingActions actions={[...s.held]} /> : null}
    {s.queued.length > 0 ? <QueuedChips queued={s.queued} onCancel={s.onCancelQueued} onSendNow={s.onSendNow} onEdit={(item) => { s.onCancelQueued(item.id); restoreToComposer(aui.composer(), item.text); }} /> : null}
    {s.failure ? agentStoppedNode(s.failure, s.restarted && s.canResume ? { label: i18n._({ id: "Resume", message: "Resume" }), onSelect: s.onResume } : s.retryAllowed === false ? undefined : { label: i18n._({ id: "Retry", message: "Retry" }), onSelect: s.onRetry }) : null}
    {s.problem ? <ErrorState title={s.problem} retrying={false} layout="inline" /> : null}
    {draft ? <DraftRestore {...draft} /> : null}
  </>;
};
/** The composer line: Chat's notice while Code cannot run a message (CODE-FIX-02), else the session's own status line. */
/** One status line: what the stage line above the box already says (the plain state word, or a queued turn's place in line) is not repeated beside it. */
export function noticeLine(statusLine: string, state: string, stage: unknown): string {
  return stage && (statusLine === waitingWords() || statusLine === stateWord(state as CodeState) || statusLine === (stage as { label?: string }).label) ? "" : statusLine;
}
const Notice = () => { const s = useState_(); const readiness = useContext(ChatComposerNoticeContext); const phone = useIsPhoneLayout(); const held = useContext(WaitingContext).length > 0; if (readiness) return <ChatComposerNotice />; const line = held && s.statusLine === waitingWords() ? "" : noticeLine(s.statusLine, s.session.state, s.stage); const activity = phone ? null : s.activity; if (!activity && !line) return s.onEngage ? <ComposerEngage onEngage={s.onEngage} /> : null; return <span data-slot="code-status"><ActivityFact text={activity} />{line ? <StatusLevelDot state={s.session.state} /> : null}{line}{s.onEngage ? <ComposerEngage onEngage={s.onEngage} /> : null}</span>; };
/** CODE-UI-04: the computer and the branch in the row under the box, each with its icon; the branch is left out when the workspace has none. */
export function RunsOnFacts({ computer, branch }: { computer?: string | undefined; branch?: string | null | undefined }) {
  return <>
    {computer ? <span data-slot="code-computer" title={i18n._({ id: "Runs on {computer}", message: "Runs on {computer}", values: { computer } })} className="inline-flex min-w-0 items-center gap-1"><ComputerIcon aria-hidden className="size-3.5 shrink-0" /><span className="max-w-40 truncate">{computer}</span></span> : null}
    {branch ? <span data-slot="code-branch" title={i18n._({ id: "Branch {branch}", message: "Branch {branch}", values: { branch } })} className="inline-flex min-w-0 items-center gap-1"><BranchIcon aria-hidden className="size-3.5 shrink-0" /><span className="max-w-48 truncate">{branch}</span></span> : null}
  </>;
}
/** CODE-UI-04: the Stack's own words for the running coding model (rule E1), first on the right of the row; nothing when it names none. */
export function ModelWords({ name }: { name?: string | null | undefined }) {
  return name ? <span data-slot="code-model" className="max-w-40 truncate px-1.5">{name}</span> : null;
}
/** CODE-UI-04: the left of the row under the box: the folder (opens Runs in), the computer and the branch. */
const WhereStart = () => {
  const s = useState_();
  return <span data-slot="code-where" className="inline-flex min-w-0 flex-wrap items-center gap-x-3"><Button type="button" variant="ghost" size="xs" data-slot="code-runs-in" aria-label={i18n._({ id: "Runs in {where}", message: "Runs in {where}", values: { where: repoLine(s.session.repo) } })} onClick={() => s.onWhere?.()}>
    <FolderIcon aria-hidden /><span data-slot="code-subtitle">{whereWords(s.session.repo) || repoLine(s.session.repo)}</span>
  </Button><RunsOnFacts computer={s.runsOn?.computer} branch={s.runsOn?.branch} /></span>;
};
// CODE-UI-04: the model's name as the Stack words it, then how full the context is.
const ModelLead = () => { const s = useState_(); return <ModelWords name={s.context?.model_name} />; };
const ExtraEnd = () => { const s = useState_(); return <span data-slot="code-statusbar" className="flex shrink-0 items-center gap-2 text-muted-foreground"><ActivityFact text={s.activity} /><ChecksFact session={s.session} /><ContextRing context={s.context} /></span>; };

// The density is Chat's, read from its one definition (THREAD_SLOTS), so a change there moves both. The mode, level and context ring sit in the quiet footer row below the composer (owner reversal, 2026-11-22).
// CODE-UI-04: the @ file list lives inside the composer (its own trigger root around the kit's field), so it opens just above the box
// as in the friend's design: the file name first, its folder under it.
const FileIcon = getIcon("file-text");
type MentionItem = { id: string; type: string; label: string; description?: string };
const MentionsContext = createContext<readonly MentionItem[]>([]);
/** The kit lets the picked mode's placeholder win over the field's own, so the field reports the line that fits and the thread puts it in the mode. */
const FitLineContext = createContext<(line: string) => void>(() => undefined);
/** The composer's opening line as the field shows it: the whole phrase when it fits, else the short word, never a cut phrase (a phone always shows the short word). */
export function codeFieldCandidates(long: string, phone: boolean): string[] {
  const short = i18n._({ id: "Message", message: "Message" });
  return phone ? [short, ""] : [long, short, ""];
}
/** The words after the last @ the person is still typing, or nothing. */
export const typedMention = (text: string): string => /(?:^|\s)@([^\s@]*)$/.exec(text)?.[1] ?? "";
function CodeInput() {
  const listed = useContext(MentionsContext);
  const state = useContext(StateContext);
  // The tree stops at a cap, so what is typed after @ is also searched in the whole folder; those lead the list.
  const typed = useAuiState((s) => typedMention(s.composer.text));
  const found = useFileSearch(state?.session.id ?? "", typed, Boolean(state));
  const mentions = useMemo(() => {
    if (found.entries.length === 0) return listed;
    const first = mentionItems(found.entries);
    const seen = new Set(first.map((item) => item.id));
    return [...first, ...listed.filter((item) => !seen.has(item.id))];
  }, [found.entries, listed]);
  const waiting = useContext(WaitingContext);
  const phone = useIsPhoneLayout();
  const dictationProblem = useDictationProblemCard();
  const long = waiting.some((w) => w.name === "question") ? i18n._({ id: "Or type your own answer", message: "Or type your own answer" }) : state?.speaker ? messageWords(state.speaker.name) : i18n._({ id: "Message the agent. Type @ to point at a file.", message: "Message the agent. Type @ to point at a file." });
  const { ref, placeholder } = useFittingPlaceholder(codeFieldCandidates(long, phone));
  const report = useContext(FitLineContext);
  useEffect(() => report(placeholder), [report, placeholder]);
  const folder = state ? whereWords(state.session.repo) : "";
  return <ComposerPrimitive.Unstable_TriggerPopoverRoot>
    {dictationProblem ? <StatusCard {...dictationProblem} /> : null}
    <ComposerInputField ref={ref} placeholder={placeholder} />
    {mentions.length > 0 ? <ComposerMentions items={mentions} formatter={unstable_defaultDirectiveFormatter} fallbackIcon={FileIcon} width="fill" heading={folder ? i18n._({ id: "Files in {folder}", message: "Files in {folder}", values: { folder } }) : i18n._({ id: "Files", message: "Files" })} /> : null}
  </ComposerPrimitive.Unstable_TriggerPopoverRoot>;
}
export function mentionItems(tree: readonly TreeEntry[]): MentionItem[] {
  return tree.filter((e) => e.kind === "file").slice(0, 400).map((e) => {
    const slash = e.path.lastIndexOf("/");
    return slash < 0 ? { id: e.path, type: "file", label: e.path } : { id: e.path, type: "file", label: e.path.slice(slash + 1), description: e.path.slice(0, slash) };
  });
}

const THREAD_COMPONENTS_ALL = { ComposerInputOverride: CodeInput, composerDensity: THREAD_SLOTS.composerDensity, composerControls: THREAD_SLOTS.composerControls, composerPasteCard: THREAD_SLOTS.composerPasteCard, userBubble: THREAD_SLOTS.userBubble, ToolFallback: CodeToolFallback, ungroupedTools: [...CODE_UNGROUPED, "rewind"], ToolGroup: CodeToolGroup, MessageBefore: AuthorMarkSlot, UserMoreItems: RewindItemsSlot, AssistantMessageFooterExtra: MessageFooter, toolGroupLabel: (_group: ThreadGroupPart, parts: readonly { type: string; toolName?: string }[]) => groupWords(parts), ReasoningGroup: THREAD_SLOTS.ReasoningGroup, Welcome, ComposerQueue: Queue, ComposerNotice: Notice, composerNoticeLayout: "wrap" as const, composerSuggestion: "only" as const, SelectionToolbar, ComposerQuotePreview, ComposerFooterStart: WhereStart, ComposerFooterLead: ModelLead, ComposerFooterEnd: ExtraEnd, viewport: { turnAnchor: "bottom" as const, followLimit: "reply-start" as const, footerSpace: "none" as const, autoScroll: true, scrollToBottomOnRunStart: true, scrollToBottomOnInitialize: true } };
/** Embedded in the chat page, the status footer below the composer is the one place for the model's name and the context figure, so the composer row keeps only what a person acts on (the mode and the level). */
/** The phone's composer keeps the placeholder of the current mode but no mode pill, level chip or facts: the meta row below owns them. */
export function phoneComposerModes<T extends { modes: readonly { id: string; label?: string }[] }>(data: T, mode: string): T {
  const rest: Record<string, unknown> = { ...data };
  delete rest.quality;
  delete rest.facts;
  // The one remaining mode only carries the placeholder; its label stays out of the footer row so the meta row's chooser is the one mode label.
  return { ...rest, modes: data.modes.filter((m) => m.id === mode).map((m) => ({ ...m, label: "" })) } as unknown as T;
}

export function threadComponents(embedded: boolean, phone = false): typeof THREAD_COMPONENTS_ALL & { composerUnderRow?: boolean; ComposerFooterLead?: ComponentType; ComposerFooterEnd?: ComponentType; ComposerFooterStart?: typeof WhereStart } {
  const rest: Record<string, unknown> = { ...THREAD_COMPONENTS_ALL };
  if (!phone) {
    // PREP-21: the box holds Add, the text, mic, voice and Send; everything else is the row under it.
    rest.composerUnderRow = true;
    // The kit draws the context bar at the right end of the row from the figures the thread passes; the activity words go above the box.
    delete rest.ComposerFooterEnd;
    if (embedded) {
      // The chat page's coding chat uses Chat's one picker (worker, model, effort), the worker locked once the session has started.
      rest.ComposerFooterLead = ComposerRowPicker;
      rest.ComposerExtraEnd = ComposerExtraControls;
    }
  } else if (embedded) {
    // On a phone the one quiet meta row under the composer carries the folder, the mode chooser, the files and the context, so the composer draws no row of its own.
    delete rest.ComposerFooterStart;
    delete rest.ComposerFooterLead;
    delete rest.ComposerFooterEnd;
    rest.ComposerExtraEnd = ComposerSlot;
  }
  return rest as typeof THREAD_COMPONENTS_ALL;
}

/** The composer's mode pill and level chip, one definition for the session view and the New session page so they cannot drift. */
export function codeComposerModes({ mode, onMode, tier, tiers, onTier, facts, speaker, answering = false, line, fullAccess = false, unattended = false }: { fullAccess?: boolean; unattended?: boolean; answering?: boolean; line?: string; mode: CodeSession["mode"]; onMode: (mode: CodeSession["mode"]) => void; tier: CodeTier; tiers: readonly CodeTier[]; onTier: (tier: CodeTier) => void; facts?: readonly string[]; speaker?: { name: string; voice_id: string | null } }): ThreadComposerModes {
  const placeholder = i18n._({ id: "Message the agent. Type @ to point at a file.", message: "Message the agent. Type @ to point at a file." });
  // W2-B: with a speaker the placeholder names the companion; without one the plain line stands.
  // CODE-UI-04: while a question waits above the box, the box is where the person types an answer of their own.
  const opening = line !== undefined ? line : answering ? i18n._({ id: "Or type your own answer", message: "Or type your own answer" }) : speaker ? messageWords(speaker.name) : placeholder;
  const modes: ComposerModeData[] = [
    { id: "ask", label: modeName("ask"), icon: "shield-check", placeholder: opening, description: modeHelp("ask") },
    // CODE-UI-04: acting without asking is the risky mode, so the row draws its name in the attention colour.
    { id: "auto_edit", label: modeName("auto_edit"), icon: "pencil", placeholder: opening, description: modeHelp("auto_edit"), tone: "risky" },
    { id: "plan", label: modeName("plan"), icon: "square-pen", placeholder: opening, description: modeHelp("plan") },
    { id: "measure_first", label: modeName("measure_first"), icon: "gauge", placeholder: opening, description: modeHelp("measure_first") },
    // Offered only where a new run can start it (the switch route does not take it); a session already in it shows its name.
    ...(unattended || mode === "unattended" ? [{ id: "unattended", label: modeName("unattended"), icon: "refresh-cw" as const, placeholder: opening, description: modeHelp("unattended"), tone: "risky" as const }] : []),
    // Offered only when the hub lists it for this person; a session already on it still shows its name.
    ...(fullAccess || mode === "full_access" ? [{ id: "full_access", label: modeName("full_access"), icon: "pencil" as const, placeholder: opening, description: modeHelp("full_access"), tone: "risky" as const }] : []),
  ];
  const quality: ComposerQualityData = { value: tier, onValueChange: (v) => onTier(v as CodeTier), options: tiers.map((t) => ({ value: t, label: tierWord(t) })), band: "adult", label: i18n._({ id: "Level", message: "Level" }) };
  // CODE-UI-04: the row spans the box; one tier on offer shows as plain words (the kit draws it), never hidden.
  return { modes, mode, placement: "footer" as const, footerAlign: "split" as const, onModeChange: (id) => onMode(id as CodeSession["mode"]), quality, ...(facts ? { facts } : {}) };
}

/** The picker beside the mode already holds the level, so the row draws no second level control. */
function pickerComposerModes(data: ThreadComposerModes): ThreadComposerModes {
  const rest = { ...data };
  delete rest.quality;
  return rest;
}

/** S12: what one composer send carries: the typed text, and the uploaded files as attachments (never appended as text). A files-only message gets a plain line, since the hub needs some text. */
export function sendPayload(text: string, files: readonly { id: string; name: string }[]): { text: string; attachments?: CodeAttachment[] } | null {
  if (!text && files.length === 0) return null;
  if (files.length === 0) return { text };
  return { text: text || i18n._({ id: "Please look at the files I added.", message: "Please look at the files I added." }), attachments: files.map((f) => ({ kind: "file" as const, name: f.name, path: f.id })) };
}

export function CodeThread({ state, messages, tiers, onTier, onSend, onStop, tree, earlier, embedded = false }: {
  embedded?: boolean;
  state: CodeThreadState; messages: readonly CodeMessage[]; tiers: readonly CodeTier[]; onTier: (tier: CodeTier) => void;
  onSend: (text: string, attachments?: CodeAttachment[]) => Promise<unknown>; onStop: () => void; tree: readonly TreeEntry[]; earlier?: ThreadEarlierOptions;
}) {
  const jumpOffset = useJumpOffset();
  const { session } = state;
  const phone = useIsPhoneLayout();
  const sessionId = session.id;
  const queryClient = useQueryClient();
  const [attachNotice, setAttachNotice] = useState("");
  const attachments = useMemo<AttachmentAdapter>(() => codeAttachmentAdapter({ upload: (file) => codeApi.upload(sessionId, file), onRefused: setAttachNotice }), [sessionId]);
  // W2-C: the same Speak button and sentence bar as Chat.
  const voiceId = state.speaker?.voice_id;
  const speech = useMemo(() => createChatSpeechAdapter(voiceId), [voiceId]);
  // CODE-UI-04: the same mic as Chat, shown only once the hub's own speech-to-text is installed (nothing leaves the home; never a dead button).
  const sttStatus = useQuery({ queryKey: ["stt-status"], queryFn: api.sttStatus, retry: false });
  const sttInstalled = sttStatus.data?.installed === true;
  // Voice: the microphone may answer the one approval card on screen, and a dictated turn's end is spoken from the hub's checked facts.
  const messagesRef = useRef(messages);
  messagesRef.current = messages;
  const { heard, sent: sentTurn } = useSpokenTurn({ running: state.busy && session.state !== "needs_you", fetchLine: () => codeApi.spokenLine(sessionId).then((r) => r.line), speak: (line) => { speech.speak(line); } });
  const dictation = useMemo(() => sttInstalled ? createSttDictationAdapter({
    createSocket: (handlers) => createSttSocket({ ...handlers, onMessage: (m) => { if (m.t === "final" && !("approval" in m) && m.v.trim()) heard(); handlers.onMessage(m); } }, approvalSocketQuery(sessionId, messagesRef.current)),
    turnSchedulerRef: { current: null },
    sttInstalled: () => true,
    onNotInstalled: () => undefined,
    onFinalReady: () => undefined,
  }) : undefined, [sttInstalled, sessionId, heard]);
  // CODE-UI-04: a session that waits on the person is not thinking, so no "Thinking" line and no stop button in the box (the header keeps Stop).
  const running = state.busy && session.state !== "needs_you";
  const waiting = useMemo(() => pendingCards(messages), [messages]);
  const [keptPlan, setKeptPlan] = useState<string | undefined>(undefined);
  const planId = waiting.length === 0 ? readyPlanId(session, messages, state.busy) : undefined;
  const plan = useMemo(() => (planId && planId !== keptPlan ? { id: planId, keep: () => setKeptPlan(planId) } : undefined), [planId, keptPlan]);
  // R6: the helpers row exists only when this session started helpers; an empty one left a blank message (and its action footer) above the composer. Same query the cards read, so one fetch.
  const helperList = useQuery({ queryKey: ["code-sessions-list"], queryFn: () => codeApi.list(), retry: false, refetchInterval: 5000 });
  const hasHelpers = (Array.isArray(helperList.data) ? helperList.data : []).some((h) => h.parent_session_id === sessionId);
  // P2-T5-F3: only the newest rows are drawn; "earlier" first widens this window, then asks the hub for an older page.
  const [rowBudget, setRowBudget] = useState(THREAD_ROW_BUDGET);
  useEffect(() => { setRowBudget(THREAD_ROW_BUDGET); }, [sessionId]);
  // Embedded in a chat, the composer picker shows this session's own worker, model and effort (the worker is locked once it has started).
  const { agent_kind: pickKind, model: pickModel, effort: pickEffort, tier: pickTier } = session;
  useEffect(() => { if (!embedded) return; const choice = choiceForSession({ agent_kind: pickKind, model: pickModel, effort: pickEffort, tier: pickTier }); if (choice) setPick({ choice }); }, [embedded, pickKind, pickModel, pickEffort, pickTier]);
  // S12: a picture sent with a message comes back on that message (the hub keeps only the text).
  const sentFiles = useSyncExternalStore(subscribeSentFiles, () => sentFor(sessionId));
  const allRows = useMemo(() => withSentFiles(sentFiles, toThreadMessages(messages, running, state.failure !== null, hasHelpers ? sessionId : undefined)), [messages, running, state.failure, sessionId, hasHelpers, sentFiles]);
  const windowed = useMemo(() => windowThreadMessages(allRows, rowBudget), [allRows, rowBudget]);
  const shownRows = windowed.rows;
  const earlierOptions = useMemo<ThreadEarlierOptions | undefined>(() => earlier || windowed.hidden > 0 ? {
    hasEarlier: windowed.hidden > 0 || (earlier?.hasEarlier ?? false), loading: earlier?.loading ?? false,
    onLoad: () => { if (windowed.hidden > 0) setRowBudget((n) => n + THREAD_ROW_BUDGET); else earlier?.onLoad(); },
  } : undefined, [earlier, windowed.hidden]);
  // The greyed next message: asked once per finished reply, and never while the agent is working.
  const lastRow = shownRows.at(-1);
  const next = useQuery({ queryKey: ["code-next-suggestion", sessionId, lastRow?.id], queryFn: () => codeApi.nextSuggestion(sessionId).catch(() => ({ suggestion: null })), enabled: !running && lastRow?.role === "assistant" && Boolean(lastRow.id), retry: false, staleTime: Infinity });
  const suggestion = running ? null : next.data?.suggestion;
  const send = async (message: AppendMessage) => {
    const text = message.content.map((p) => (p.type === "text" ? p.text : "")).join("").replace(/:file\[[^\]]*\]\{name=([^}]*)\}/g, "@$1").trim();
    // A pasted card goes in the words; only real files are attached by path.
    const words = withPastes(text, message.attachments);
    const sent = sendPayload(words && withQuote(message.metadata?.custom?.quote, words), (message.attachments ?? []).filter((a) => !isPaste(a)).map((a) => ({ id: uploadedPath(a), name: a.name })));
    if (!sent) return;
    // The picture is kept before the send so the new row finds it the moment the hub lists the message.
    rememberSentFiles(sessionId, splitPastes(splitQuote(sent.text).text, "").text, (message.attachments ?? []).filter((a) => a.file && a.contentType?.startsWith("image/")).map((a) => ({ name: a.name, contentType: a.contentType ?? "", src: URL.createObjectURL(a.file!) })));
    sentTurn();
    const went = await (sent.attachments ? onSend(sent.text, sent.attachments) : onSend(sent.text));
    // A send that did not go keeps its pasted cards.
    if (went === false && words !== text && !runtime.thread.composer.getState().text) restoreToComposer(runtime.thread.composer, words);
  };
  const runtime = useExternalStoreRuntime<ThreadMessageLike>({
    suggestions: suggestion ? [{ prompt: suggestion }] : [],
    messages: shownRows,
    isRunning: running,
    convertMessage: (m) => m,
    onNew: send,
    // While the agent works the box still sends: the hub holds the words and the chips show them, so this queue keeps no items of its own.
    ...(running ? { queue: { items: [], steerItems: [], enqueue: (message: AppendMessage) => { void send(message); }, steer: (message: AppendMessage) => { void send(message); }, move: () => {}, edit: () => {}, remove: () => {} } } : {}),
    onCancel: async () => onStop(),
    adapters: { attachments, speech, ...(dictation ? { dictation } : {}) },
  });
  // PREP-49: this session's own worker is out of usage: Send is held and a line says why.
  const outHold = useOutHold(true, heldAgentOf(session.agent_kind));
  const [fitLine, setFitLine] = useState<string | undefined>(undefined);
  const hubModes = useQuery({ queryKey: ["code-modes"], queryFn: codeApi.modes, retry: false, refetchInterval: false });
  const fullAccess = hubModes.data?.modes?.some((entry) => entry.id === "full_access") === true;
  const composerModes = codeComposerModes({ fullAccess, ...(fitLine !== undefined ? { line: fitLine } : {}), mode: session.mode, onMode: state.onMode, tier: session.tier ?? "standard", tiers, onTier, speaker: state.speaker, answering: waiting.some((w) => w.name === "question") });
  // A folder this hub cannot list (a paired computer's) still offers what the agent wrote there, as the file panel does.
  const mentions = useMemo(() => mentionItems(tree.length > 0 ? tree : fileTreeOf(activityOf(messages).files.filter((path) => !leavesFolder(path)))), [tree, messages]);
  // A file named in a reply (`path` or `path:12`) opens in the file panel; only a name the folder really lists is pressable.
  const markdown = useMemo(() => {
    const files = tree.filter((entry) => entry.kind === "file").map((entry) => entry.path);
    return { fileRef: (text: string) => { const ref = fileRefOf(text, files); return ref ? () => requestOpenFile(sessionId, ref.path, ref.line) : undefined; } };
  }, [tree, sessionId]);
  // A changed-files row opens that file in the file panel; a file the folder no longer lists (deleted, or on another computer) and "All files" open Changes.
  const openRow = (path: string | null) => { if (path && tree.some((entry) => entry.kind === "file" && entry.path === path)) requestOpenFile(sessionId, path); else state.onOpenChanges(path); };
  const modeKeys = useRef({ modes: composerModes.modes, mode: session.mode, onMode: state.onMode });
  modeKeys.current = { modes: composerModes.modes, mode: session.mode, onMode: state.onMode };
  useEffect(() => registerModeCycleShortcut({ modes: () => modeKeys.current.modes.map((m) => m.id), current: () => modeKeys.current.mode, pick: (mode) => modeKeys.current.onMode(mode as CodeSession["mode"]) }), []);
  // W2-D: Command F (Ctrl F off a Mac) opens the kit's find box over the transcript; Escape closes it and
  // leaves the turn running, since stopping takes its own double Escape here.
  const [findOpen, setFindOpen] = useState(false);
  const [findQuery, setFindQuery] = useState("");
  const [commandNotice, setCommandNotice] = useState<string | null>(null);
  // S7: Compact from the slash command or the thread's overflow menu runs here; the hub's one-line answer (or its failure line) is drawn quietly above the box.
  const compact = useCallback(async () => {
    try {
      const line = await (state.onCompact ? state.onCompact() : codeApi.compact(sessionId).then((r) => r.message));
      setCommandNotice(line || i18n._({ id: "Compacting this conversation.", message: "Compacting this conversation." }));
      void queryClient.invalidateQueries({ queryKey: ["code-messages", sessionId] });
    } catch { setCommandNotice(compactFailureLine()); }
  }, [state.onCompact, sessionId, queryClient]);
  useEffect(() => {
    const onEvent = (event: Event) => { if ((event as CustomEvent<{ sessionId?: string }>).detail?.sessionId === sessionId) void compact(); };
    window.addEventListener("maipai:compact-session", onEvent);
    return () => window.removeEventListener("maipai:compact-session", onEvent);
  }, [compact, sessionId]);
  const bodyRef = useRef<HTMLDivElement | null>(null);
  // The outside agent lists its commands on a turn, so the list is asked again after each finished one. Home's own names stay Home's.
  const agentCommands = useQuery({ queryKey: ["code-commands", sessionId, running, lastRow?.id], queryFn: () => codeApi.commands(sessionId), retry: false, refetchInterval: false });
  const slashCommands = useMemo<ThreadSlashCommand[]>(() => [
    { id: "compact", label: "/compact", description: codeCommandDescriptions.compact(), execute: () => compact() },
    { id: "todo", label: "/todo", description: codeCommandDescriptions.todo(), execute: () => openProgress({ kind: "coding", id: sessionId }) },
    { id: "status", label: "/status", description: codeCommandDescriptions.status(), execute: () => setCommandNotice(codeStatusLine(session, state.context?.model_name)) },
    ...(agentCommands.data?.commands ?? []).filter((c) => !c.home_owns_name).map((c) => ({
      id: `agent:${c.name}`, label: `/${c.name}`, description: [c.description, c.hint].filter(Boolean).join(" · "),
      // The menu clears the typed "/" as it runs the pick, so the command goes into the box just after.
      execute: () => { setTimeout(() => runtime.thread.composer.setText(`/${c.name} `), 0); setCommandNotice(c.hint ? `/${c.name}: ${c.hint}` : null); },
    })),
  ], [compact, session, sessionId, state.context?.model_name, agentCommands.data, runtime]);
  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      const key = event.key.toLowerCase();
      if ((event.metaKey || event.ctrlKey) && key === "f") {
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
  }, [findOpen]);
  useEffect(() => {
    if (!findOpen) return;
    document.querySelector<HTMLInputElement>('[data-slot="aui_thread-find"] input')?.focus();
  }, [findOpen]);
  return <AssistantRuntimeProvider runtime={runtime}>
    <StateContext.Provider value={{ ...state, onOpenChanges: openRow, ...(commandNotice ? { commandNotice } : {}), ...(attachNotice ? { attachNotice } : {}) }}><WaitingContext.Provider value={waiting}><PlanContext.Provider value={plan}>
      <CodeComposerContexts draftId={`code-${sessionId}`} onRetry={() => { void queryClient.invalidateQueries({ queryKey: ["code-session", sessionId] }); void queryClient.invalidateQueries({ queryKey: ["code-messages", sessionId] }); }}>
      <ChatShortcutRegistration onNew={() => (state.onNewSession ? state.onNewSession() : openNewSessionLike({ sessionId: state.session.id, mode: state.session.mode }))} doubleEscape /><ChatShortcutReference scope="page" newLabel={i18n._({ id: "New session", message: "New session" })} stopLabel="Esc Esc" />
      <FitLineContext.Provider value={setFitLine}><MentionsContext.Provider value={mentions}>
        <ReadAloudBar />
        <ComposerMentionSink sessionId={sessionId} />

        <div className="flex min-h-0 flex-1 flex-col [&_[data-slot=aui_thread-viewport]]:scroll-pt-16" data-slot="code-thread-body" ref={bodyRef}>
        <OutHoldContext.Provider value={outHold}><Thread scrollToBottomOffset={jumpOffset} tourId="code.thread" composerTourId="code.composer" slashCommands={slashCommands} components={{ ...threadComponents(embedded, phone), markdown, sendHeld: Boolean(outHold), ComposerHoldLine: OutHoldLine, ...(!phone && state.context && (contextFraction(state.context.used_tokens, state.context.window_tokens) ?? 1) >= 0.01 ? { composerContext: { used: state.context.used_tokens, window: state.context.window_tokens } } : {}), composerModes: embedded ? (phone ? phoneComposerModes(composerModes, session.mode) : pickerComposerModes(composerModes)) : composerModes, ...(findOpen ? { find: { query: findQuery, onQueryChange: setFindQuery, onClose: () => setFindOpen(false) } } : {}), ...(earlierOptions ? { earlier: earlierOptions } : {}) }} /></OutHoldContext.Provider>
        </div>
        <RewindHost sessionId={sessionId} />
      </MentionsContext.Provider></FitLineContext.Provider>
      </CodeComposerContexts>
    </PlanContext.Provider></WaitingContext.Provider></StateContext.Provider>
  </AssistantRuntimeProvider>;
}
