// Track F (decisions 19 and 22): the pieces that let one thread hold agent work and companion turns. Each is a kit Element or a plain line:
// ToolGroup (burst), RunningLine, InlineDiff, CompanionAvatar, Button. Home only passes data; nothing here restyles an Element.
import { i18n } from "@lingui/core";
import { codeErrorLine } from "./codeShared";
import { useState, type ReactNode } from "react";
import { useAuiState } from "@assistant-ui/react";
import { ToolGroup, type ToolGroupItem } from "@maipai/ui/src/elements/tool-group";
import { RunningLine } from "@maipai/ui/src/elements/running-line";
import { InlineDiff } from "@maipai/ui/src/elements/inline-diff";
import { CompanionAvatar } from "@maipai/ui/src/elements/companion-avatar";
import { Button } from "@maipai/ui/src/ui/button";
import { TaskCard, type TaskCardState } from "@maipai/ui/src/elements/task-card";
import { ErrorState } from "@maipai/ui/src/elements/error-state";
import { ToolFallback } from "@maipai/ui/src/elements/tool-fallback.aui";
import { EmptyState, EmptyStateGreeting } from "@maipai/ui/src/elements/empty-state";
import { starterGreeting } from "@/apps/chat/starterGreeting";
import { useCompanionAvatar } from "@/apps/chat/useCompanionAvatar";
import { getIcon } from "@maipai/ui/src/icons";
import { workerIconOfKind } from "@/shell/composer/workerIcons";
import { showHiddenChars } from "@maipai/home-backend/src/lib/hiddenChars";

/** "agent" or "companion:<id>". The author rides on each assistant message the thread draws. */
export function authorOf(message: { metadata?: unknown; role?: string; content?: unknown }): string {
  const custom = (message.metadata as { custom?: { author?: unknown } } | undefined)?.custom;
  return typeof custom?.author === "string" ? custom.author : "agent";
}

/** A change's patch for the kit diff; undefined when the text is not a patch (no hunk header). */
export function diffOf(output: unknown): string | undefined {
  return typeof output === "string" && /^@@ /m.test(output) ? output : undefined;
}
export const fileDiffNode = (path: string, output: unknown): ReactNode => {
  const patch = diffOf(output);
  return patch ? <InlineDiff wrap path={path} patch={patch} maxLines={24} /> : <p className="truncate text-supporting text-muted-foreground">{i18n._({ id: "Changed {path}", message: "Changed {path}", values: { path } })}</p>;
};

const KIND: Record<string, ToolGroupItem["kind"]> = { read: "read", command: "command", file_write: "edit", search: "search" };
/** One run of tool use as the kit's burst: "Read 2 files, ran 2 commands", open for the list. */
export function toolBurstNode(tools: readonly { name: string; summary: string; failed?: boolean; running?: boolean }[]): ReactNode {
  const items: ToolGroupItem[] = tools.map((t, i) => ({ id: String(i), kind: KIND[t.name] ?? "other", label: t.summary, state: t.failed ? "failed" : t.running ? "running" : "done" }));
  const burst = <ToolGroup variant="burst" items={items} />;
  const failed = items.filter((i) => i.state === "failed");
  if (failed.length === 0) return burst;
  // I11, something-happened level: a failed step is said in the kit's one error line, as chat says it; the burst stays under it for the list and the output.
  const commands = failed.every((i) => i.kind === "command");
  const title = commands
    ? failed.length === 1 ? i18n._({ id: "A command failed", message: "A command failed" }) : i18n._({ id: "{n} commands failed", message: "{n} commands failed", values: { n: failed.length } })
    : failed.length === 1 ? i18n._({ id: "A step failed", message: "A step failed" }) : i18n._({ id: "{n} steps failed", message: "{n} steps failed", values: { n: failed.length } });
  return <div data-slot="code-tool-failed" className="flex flex-col gap-1">
    <ErrorState layout="inline" retrying={false} title={title} detail={failed.map((i) => i.label).join(", ")} />
    {burst}
  </div>;
}

/** "The agent stopped", in the kit's error line with the same action (Resume or Retry). */
export function agentStoppedNode(line: string, action: { label: string; onSelect: () => void } | undefined): ReactNode {
  return <ErrorState layout="inline" retrying={false} title={i18n._({ id: "The agent stopped", message: "The agent stopped" })} detail={line} {...(action ? { onRetry: action.onSelect, retryLabel: action.label } : {})} />;
}

/** One step as chat's quiet tool row: the kit's glyph for its kind and the step's own words. With more to read it opens. */
export function codeStepRow(kind: string, label: string, body?: ReactNode, failed?: boolean): ReactNode {
  const status = failed ? { type: "incomplete" as const, reason: "error" as const } : undefined;
  if (body === undefined) return <ToolFallback.Trigger variant="row" toolName={kind} label={label} expandable={false} {...(status ? { status } : {})} />;
  return <ToolFallback.Root data-testid={`code-step-${kind}`}>
    <ToolFallback.Trigger variant="row" toolName={kind} label={label} {...(status ? { status } : {})} />
    <ToolFallback.Content>{body}</ToolFallback.Content>
  </ToolFallback.Root>;
}

/** An empty coding thread greets as an empty chat does (the lines are English only, so other languages keep the plain ask). */
export function CodeWelcome({ name, hour, pick }: { name?: string | undefined; hour: number; pick: number }) {
  const ask = i18n._({ id: "Tell the agent what to do.", message: "Tell the agent what to do." });
  const greeting = name !== undefined && i18n.locale.startsWith("en") ? starterGreeting(name, hour, pick) : undefined;
  // The same shape as chat's welcome slot: the greeting, then room before the composer.
  return <>
    <EmptyState>
      <EmptyStateGreeting size="lg" className="text-title text-foreground">{greeting ?? ask}</EmptyStateGreeting>
      {greeting === undefined ? null : <p className="text-center text-supporting text-muted-foreground">{ask}</p>}
    </EmptyState>
    <div aria-hidden className="h-8" />
  </>;
}

/** The ToolGroup slot of the thread: reads its own calls from the message and draws the burst; the full output stays one fold away. */
export function CodeToolGroup({ group, children }: { group: { indices: readonly number[] }; children?: ReactNode }) {
  const parts = useAuiState((s) => s.message.parts);
  const calls = group.indices.map((i) => parts[i]).filter((p): p is Extract<typeof p, { type: "tool-call" }> => p?.type === "tool-call");
  const tools = calls.map((p) => ({ name: p.toolName, summary: String((p.args as { summary?: unknown } | undefined)?.summary ?? (p.args as { pattern?: unknown } | undefined)?.pattern ?? p.toolName), running: p.result === undefined, failed: typeof (p.result as { exit_code?: unknown } | undefined)?.exit_code === "number" && (p.result as { exit_code: number }).exit_code !== 0 }));
  const hasOutput = tools.some((t) => t.name === "command");
  // One row per step: the output sits inside the burst's own disclosure (shown only while its "Ran 1 command" row is open), never a second "Show output" row.
  return <div data-slot="code-tool-group" className="group/tools">
    {toolBurstNode(tools)}
    {hasOutput ? <div data-slot="code-tool-output" className="ms-2 hidden text-body text-muted-foreground group-has-[[aria-expanded=true]]/tools:block">{children}</div> : null}
  </div>;
}

/** The running line under the thread while the agent works, drawn as chat draws its own: the ring, the stage word and a ticking timer. */
export function runningNode(label: string, startedAt?: number, action?: string): ReactNode {
  return <RunningLine tone="accent" glyph="ring" announce={i18n._({ id: "Working…", message: "Working…" })} word={label} {...(action ? { action } : {})} {...(startedAt !== undefined ? { startedAt } : {})} />;
}

/** The session's one quiet activity fact (Working 1:53, or turns, tokens and when it was last active). It lives in a status row, never as a line in the footer's middle and never floating. */
export function ActivityFact({ text }: { text?: string | null | undefined }) {
  return text ? <span data-slot="code-activity" data-fact="activity" className="whitespace-nowrap tabular-nums text-supporting text-muted-foreground">{text}</span> : null;
}

/** The mark above a turn: the companion's face and name for the companion's, the agent's name for the agent's.
 * It shares the reply's left edge (the kit's px-2 message inset) and sits 8px above it (the 24px turn gap less 16px). */
export function AuthorMark({ author, companionName, agentName, avatar, agentKind }: { author: string; companionName: string; agentName: string; avatar?: ReactNode; agentKind?: string }) {
  const companion = author.startsWith("companion:");
  const WorkerIcon = getIcon(workerIconOfKind(agentKind));
  return <div data-slot="code-author" data-author={companion ? "companion" : "agent"} className="-mb-4 flex items-center gap-2 px-2 text-supporting text-muted-foreground">
    {companion ? (avatar ?? <span aria-hidden className="grid size-6 place-items-center rounded-full bg-muted text-supporting">{companionName.slice(0, 1)}</span>) : <span data-slot="code-author-icon" aria-hidden className="grid size-6 place-items-center rounded-full bg-muted text-supporting"><WorkerIcon className="size-4" /></span>}
    <span>{companion ? companionName : agentName}</span>
  </div>;
}

/** The MessageBefore slot: reads the turn's author and draws its mark. */
export function CodeAuthorMark({ companionName, agentName, agentKind }: { companionName: string; agentName: string; agentKind?: string }) {
  const author = useAuiState((s) => (s.message.role === "assistant" ? authorOf(s.message) : null));
  const id = author?.startsWith("companion:") ? author.slice("companion:".length) : null;
  const { clips } = useCompanionAvatar(id === "companion" ? null : id);
  if (author === null || author === "system") return null;
  return <AuthorMark author={author} companionName={companionName} agentName={agentName} {...(agentKind ? { agentKind } : {})} avatar={clips ? <CompanionAvatar name={companionName} clips={clips} size="xs" animated={false} /> : undefined} />;
}

/** The level dot beside the status word above the composer: attention (needs you), trouble (failed or blocked), calm (everything else). Kit status tokens only. */
export function StatusLevelDot({ state }: { state: string }) {
  const tone = state === "needs_you" ? "bg-status-warning" : state === "failed" || state === "blocked" ? "bg-destructive" : "bg-status-ok";
  return <span data-slot="status-dot" aria-hidden className={`${tone} mr-1.5 inline-block size-2 rounded-full align-middle`} />;
}

export const PrivacyLine = () => <p data-slot="code-privacy" className="text-supporting text-muted-foreground">{i18n._({ id: "Only what you send to the agent leaves this chat. Everything else stays on this hub.", message: "Only what you send to the agent leaves this chat. Everything else stays on this hub." })}</p>;

/** A button that says it happened only after it did: a refusal leaves it ready to press again, with the reason. */
function OnceButton({ act, label, done, failed }: { act: () => unknown; label: string; done: string; failed: string }) {
  const [state, setState] = useState<"ready" | "busy" | "done">("ready");
  const [problem, setProblem] = useState("");
  const press = () => {
    setState("busy"); setProblem("");
    void new Promise((resolve) => resolve(act())).then(() => setState("done"), (error: unknown) => { setState("ready"); setProblem(codeErrorLine(error, failed)); });
  };
  return <>
    <Button variant="outline" size="sm" disabled={state !== "ready"} onClick={press}>{state === "done" ? done : label}</Button>
    {problem ? <p role="alert" className="text-supporting text-muted-foreground basis-full">{problem}</p> : null}
  </>;
}

/** A picture the companion made: kept on the hub until the person adds it to the project or sends it on. */
export function CompanionPicture({ src, alt, onAdd, onSend }: { src: string; alt: string; onAdd?: () => unknown; onSend?: () => unknown }) {
  return <figure data-slot="code-companion-picture" className="m-0 flex max-w-sm flex-col gap-2">
    <img src={src} alt={alt} className="rounded-lg border border-border" />
    {onAdd || onSend ? <div className="flex flex-wrap gap-2">
      {onAdd ? <OnceButton act={onAdd} label={i18n._({ id: "Add to project", message: "Add to project" })} done={i18n._({ id: "Added to project", message: "Added to project" })} failed={i18n._({ id: "That did not go through. Try again.", message: "That did not go through. Try again." })} /> : null}
      {onSend ? <OnceButton act={onSend} label={i18n._({ id: "Send to agent", message: "Send to agent" })} done={i18n._({ id: "Sent to agent", message: "Sent to agent" })} failed={i18n._({ id: "That did not go through. Try again.", message: "That did not go through. Try again." })} /> : null}
    </div> : null}
    <p data-slot="code-companion-note" className="bg-card border-border text-supporting text-muted-foreground rounded-lg border px-3 py-2">{i18n._({ id: "Made by your companion; it stays on this hub until you add or send it.", message: "Made by your companion; it stays on this hub until you add or send it." })}</p>
    <PrivacyLine />
  </figure>;
}

/** The thread's attach turn: after a companion's reply it is that companion handing the job over (I15). */
export function AttachedTurn(props: Omit<Parameters<typeof ProjectAttached>[0], "handoff">) {
  const handoff = useAuiState((s) => authorOf(s.thread.messages[s.message.index - 1] ?? {}).startsWith("companion:"));
  return <ProjectAttached {...props} handoff={handoff} />;
}

/** The "Project attached" turn the thread draws where a plain chat became a coding chat. */
export function isHandoffNotice(message: { content?: unknown } | undefined): boolean {
  return Array.isArray(message?.content) && message.content.some((p: { type?: string; toolName?: string }) => p.type === "tool-call" && p.toolName === "attached");
}

/** The AssistantMessageFooterExtra slot: under a companion's text answer, the one control that puts that text in the agent's context, and the privacy line. */
export function CompanionFooter({ onSend }: { onSend?: (messageId: string) => unknown }) {
  const mine = useAuiState((s) => s.message.role === "assistant" && authorOf(s.message).startsWith("companion:") && !s.message.content.some((p) => p.type === "tool-call"));
  const handedOff = useAuiState((s) => isHandoffNotice(s.thread.messages[s.message.index + 1]));
  // A message the thread split into turns keeps its id before the "~".
  const messageId = useAuiState((s) => s.message.id.split("~")[0]!);
  // I15: the reply that ran into a handoff belongs to the handoff card below it; there is nothing left to send.
  if (!mine || handedOff || !onSend) return null;
  return <div data-slot="code-companion-footer" className="mt-1 flex flex-col items-start gap-1"><OnceButton act={() => onSend(messageId)} label={i18n._({ id: "Send to agent", message: "Send to agent" })} done={i18n._({ id: "Sent to agent", message: "Sent to agent" })} failed={i18n._({ id: "That did not go through. Try again.", message: "That did not go through. Try again." })} /><PrivacyLine /></div>;
}

/** Decision 26: "Project attached", the line where a plain chat became a coding chat. The pane and footer appear beside it (their owner reads the same session). */
const AttachedFolderIcon = getIcon("folder");
const HandoffIcon = getIcon("send");
const AttachedComputerIcon = getIcon("monitor");
export function ProjectAttached({ project, where, agent, handoff = false, children }: { project: string; where?: string | undefined; agent?: string | undefined; handoff?: boolean; children?: ReactNode }) {
  const [computer, ...rest] = where ? where.split(", ") : [];
  const dot = <span aria-hidden>{" \u00b7 "}</span>;
  const line = <p data-slot="code-attached-line" className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-supporting text-muted-foreground">
      {handoff ? null : <><span>{i18n._({ id: "Project attached", message: "Project attached" })}</span>{dot}</>}
      <span className="inline-flex min-w-0 items-center gap-1"><AttachedFolderIcon aria-hidden className="size-3.5 shrink-0" /><span className="truncate">{project}</span></span>
      {computer ? <>{dot}<span className="inline-flex min-w-0 items-center gap-1"><AttachedComputerIcon aria-hidden className="size-3.5 shrink-0" /><span className="truncate">{computer}</span></span></> : null}
      {rest.map((part) => <span key={part} className="contents">{dot}<span className="truncate">{part}</span></span>)}
    </p>;
  if (!handoff) return <div data-slot="code-project-attached" role="status" className="flex flex-col gap-1">{line}{children}</div>;
  return <div data-slot="code-project-attached" role="status" className="flex flex-col gap-2">
    <div data-slot="code-handoff-card" className="flex flex-col gap-1 rounded-lg border border-border bg-card p-3">
      <p data-slot="code-handoff-title" className="flex items-center gap-2 text-body font-medium text-foreground"><HandoffIcon aria-hidden className="size-4 shrink-0" />{i18n._({ id: "Handed to {agent}", message: "Handed to {agent}", values: { agent: agent ?? i18n._({ id: "the agent", message: "the agent" }) } })}</p>
      {line}
      <PrivacyLine />
    </div>
    {children}
  </div>;
}

export interface HelperFacts { id: string; title: string; state: string; worker?: string | null | undefined; model?: string | null | undefined; effort?: string | null | undefined; branch?: string | null | undefined; /** What its first turn answered, shown on the card. */ result?: string | null | undefined }
const helperState = (state: HelperFacts["state"]): TaskCardState => (state === "failed" ? "failed" : state === "needs_you" || state === "paused" || state === "queued" ? "waiting" : state === "working" || state === "starting" ? "working" : "done");
const STATE_WORD: Record<string, string> = { queued: "waiting to start", starting: "starting", working: "working", needs_you: "needs you", paused: "paused", idle: "idle", done: "done", failed: "failed" };

/** One helper session, a card in its parent's thread: state, worker, model, effort, branch and Open; a request it holds is answered on the card (`request`). */
export function subSessionCard(helper: HelperFacts, onOpen: () => void, request?: ReactNode, onStop?: () => void): ReactNode {
  // The state is the card's own small word; worker, model, effort and branch read in full on their own line (a long name must never end in an ellipsis).
  const meta = STATE_WORD[helper.state] ?? helper.state;
  const facts = [helper.worker, helper.model, helper.effort, helper.branch].filter((x): x is string => typeof x === "string" && x !== "").join(" \u00b7 ");
  // The card is always open: its facts line and any request it holds show without a click.
  return <TaskCard open width="fill" key={helper.id} label={helper.title} state={helperState(helper.state)} meta={meta} actions={<div className="flex gap-2">{onStop ? <Button variant="outline" size="sm" aria-label={i18n._({ id: "Stop {title}", message: "Stop {title}", values: { title: helper.title } })} onClick={onStop}>{i18n._({ id: "Stop", message: "Stop" })}</Button> : null}<Button variant="ghost" size="sm" onClick={onOpen}>{i18n._({ id: "Open", message: "Open" })}</Button></div>}>{facts ? <p data-slot="helper-facts" className="text-supporting text-muted-foreground">{facts}</p> : null}{helper.result ? <p data-slot="helper-result" className="line-clamp-6 whitespace-pre-wrap break-words text-supporting">{showHiddenChars(helper.result)}</p> : null}{request}</TaskCard>;
}

/** The worker's name as a person says it. Absent on a session from before workers were recorded. */
export function workerWords(kind: string | undefined): string | undefined {
  switch (kind) {
    case "local": return i18n._({ id: "Local coder", message: "Local coder" });
    case "codex": return i18n._({ id: "Codex", message: "Codex" });
    case "claude_code": return i18n._({ id: "Claude Code", message: "Claude Code" });
    case "claude_api": return i18n._({ id: "Claude API", message: "Claude API" });
    case "claude_helper": return i18n._({ id: "Claude Code helper", message: "Claude Code helper" });
    default: return undefined;
  }
}

/** The helper cards of one session, stacked; nothing when it started none. */
export function HelpersList({ cards }: { cards: readonly { helper: HelperFacts; onOpen: () => void; onStop?: () => void; request?: ReactNode }[] }) {
  if (cards.length === 0) return null;
  return <div data-slot="code-helpers" className="flex flex-col gap-2">{cards.map((c) => subSessionCard(c.helper, c.onOpen, c.request, c.onStop))}</div>;
}
